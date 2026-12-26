// Run on the development Mac only. Expose a single signed callback, never the API.
import "dotenv/config";
import http from "node:http";
import { randomBytes, createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";

const phone = process.env.WHATSAPP_PHONE_NUMBER_ID;
const token = process.env.WHATSAPP_ACCESS_TOKEN;
const secret =
  process.env.WHATSAPP_APP_SECRET ||
  process.env.META_APP_SECRET ||
  process.env.APP_SECRET;
const version = process.env.WHATSAPP_API_VERSION || "v21.0";
const endpoint = "https://graph.facebook.com/" + version + "/" + phone;
const path = "/webhooks/whatsapp-chat";
const local = "http://127.0.0.1:" + (process.env.PORT || 3000) + path;
const original = "https://aws-api.reparv.in" + path;
const verification = randomBytes(32).toString("hex");
const state = ".whatsapp-tunnel.pid";
if (!token || !secret || !/^\d+$/.test(phone))
  throw Error("Check WhatsApp credentials");
async function graph(config) {
  const res = await fetch(
    endpoint + (config ? "" : "?fields=webhook_configuration"),
    {
      method: config ? "POST" : "GET",
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: config
        ? JSON.stringify({ webhook_configuration: config })
        : undefined,
    }
  );
  const json = await res.json();
  if (!res.ok || json.error)
    throw Error(
      "Meta error " + json.error?.code + " / " + json.error?.error_subcode
    );
  return config ? json.success : json.webhook_configuration;
}
async function restore(url) {
  const config = await graph();
  if (Object.values(config).includes(url)) {
    await graph({ override_callback_uri: "" });
    const after = await graph();
    if (Object.values(after).includes(url))
      throw Error("Override still active");
    console.log("Restored original WhatsApp callback");
  }
  if (fs.existsSync(state) && fs.readFileSync(state, "utf8") === url)
    fs.unlinkSync(state);
}

let reportedAccount = false;
const relay = http.createServer(async (req, res) => {
  const end = (code, body = "") => {
    res.writeHead(code, { "Content-Type": "text/plain" });
    res.end(body);
  };
  try {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname !== path) return end(404);
    if (req.method === "GET") {
      const q = u.searchParams;
      if (
        q.get("hub.mode") !== "subscribe" ||
        q.get("hub.verify_token") !== verification
      )
        return end(403);
      return end(200, q.get("hub.challenge") || "");
    }
    if (req.method !== "POST") return end(405);
    const signature = req.headers["x-hub-signature-256"] || "";
    if (!/^sha256=[0-9a-f]{64}$/i.test(signature)) return end(401);
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) return end(413);
      chunks.push(chunk);
    }
    const upstream = await fetch(local, {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signature,
      },
      body: Buffer.concat(chunks),
    });
    if (upstream.status !== 200)
      console.warn("Local webhook returned", upstream.status);
    if (upstream.status === 200 && !reportedAccount) {
      const { entry } = JSON.parse(Buffer.concat(chunks).toString());
      const account = entry?.find(
        (e) =>
          /^\d+$/.test(e.id) &&
          e.changes?.some((c) => c.value?.metadata?.phone_number_id === phone)
      );
      if (account) {
        console.log("Verified WhatsApp Business Account ID", account.id);
        reportedAccount = true;
      }
    }
    end(upstream.status);
  } catch {
    end(503);
  }
});
async function probe(url) {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [],
  });
  const signature =
    "sha256=" + createHmac("sha256", secret.trim()).update(body).digest("hex");
  const r = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": signature,
    },
    body,
    signal: AbortSignal.timeout(9000),
  });
  if (r.status !== 200) throw Error("Signed probe returned " + r.status);
}
let child,
  callback,
  stopping = false,
  active = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  if (active) {
    for (;;) {
      try {
        await restore(callback);
        break;
      } catch (e) {
        console.error("Restore retry", e.message);
        await sleep(15000);
      }
    }
  }
  child?.kill("SIGTERM");
  relay.close();
  process.exit(process.exitCode || 0);
}
async function start() {
  if (process.argv.includes("--restore")) {
    if (fs.existsSync(state)) await restore(fs.readFileSync(state, "utf8"));
    return;
  }
  if (fs.existsSync(state))
    throw Error("Existing session. Stop it or use --restore before starting.");
  const config = await graph();
  if (
    config.application !== original ||
    Object.values(config).some((v) => v && v !== original)
  )
    throw Error("Existing custom callback. Leaving unchanged.");
  await probe(local);
  await new Promise((resolve, reject) =>
    relay.once("error", reject).listen(0, "127.0.0.1", resolve)
  );
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(Error("Tunnel startup timed out")),
      20000
    );
    child = spawn(
      "ngrok",
      [
        "http",
        "http://127.0.0.1:" + relay.address().port,
        "--inspect=false",
        "--log=stdout",
        "--log-format=json",
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
      }
    );
    child.on("error", reject);
    child.on("exit", () => {
      reject(Error("Tunnel stopped"));
      if (active) void shutdown();
    });
    for (const stream of [child.stdout, child.stderr])
      createInterface({ input: stream }).on("line", (line) => {
        const code = line.match(/ERR_NGROK_\d+/)?.[0];
        if (code) console.error(code);
        try {
          const { url } = JSON.parse(line);
          if (url?.startsWith("https://")) {
            clearTimeout(timeout);
            resolve(url);
          }
        } catch {}
      });
  });
  callback = url + path;
  await probe(callback);
  const invalid = await fetch(callback, {
    method: "POST",
    body: "{}",
    signal: AbortSignal.timeout(9000),
  });
  if (invalid.status !== 401) throw Error("Unsigned webhook was not rejected");
  console.log("Webhook-only tunnel verified");
  fs.writeFileSync(state, callback, { flag: "wx", mode: 0o600 });
  active = true;
  await graph({ override_callback_uri: callback, verify_token: verification });
  if (!Object.values(await graph()).includes(callback))
    throw Error("Meta did not confirm the override");
  const duration = 60 * 60 * 1000;
  console.log(
    "Local phone override verified. Restore at",
    new Date(Date.now() + duration).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
    }),
    "IST"
  );
  setTimeout(shutdown, duration);
  let failures = 0;
  setInterval(async () => {
    try {
      await probe(callback);
      failures = 0;
    } catch {
      if (++failures >= 2) void shutdown();
    }
  }, 30000);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
start().catch((e) => {
  console.error(e.message, e.cause?.code || "");
  process.exitCode = 1;
  void shutdown();
});
