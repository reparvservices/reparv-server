// Local inbox development only. No cloud transport, customer messages or live DB.
import dotenv from "dotenv";
import fs from "node:fs";
import { createHmac, randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { setTimeout as sleep } from "node:timers/promises";

const env = process.env;
const local = dotenv.parse(
  fs
    .readFileSync(".env", "utf8")
    .split("\n")
    .filter((line) => /^#\s*DB_/.test(line))
    .map((line) => line.replace(/^#\s*/, ""))
    .join("\n")
);
if (
  local.DB_HOST !== "127.0.0.1" ||
  local.DB_PORT !== "3307" ||
  local.DB_NAME !== "reparv_local" ||
  !local.DB_USER
)
  throw Error("Expected local Reparv MySQL settings");
dotenv.config();
const phone = "12025550147"; // fictional NANP number
const sender = "local-inbox";
const key = env.WHATSAPP_APP_SECRET || env.META_APP_SECRET || env.APP_SECRET;
if (!key?.trim()) throw Error("Missing webhook signing key");
const secret = createHmac("sha256", key.trim())
  .update("reparv-local-inbox")
  .digest("hex");
Object.assign(env, local, {
  DB_PASSWORD: local.DB_PASSWORD || "",
  TZ: "Asia/Kolkata",
  PORT: "3000",
  DISABLE_CRON: "true",
  SKIP_SCHEMA_MIGRATIONS: "true",
  DISABLE_OUTBOUND: "true",
  ALLOW_WHATSAPP_CLOUD: "false",
  ALLOW_WHATSAPP_PARTNER_EMAIL: "false",
  ALLOW_OTP_SMS: "false",
  ALLOW_RAZORPAY_LIVE: "false",
  ALLOW_RAZORPAY_TEST: "false",
  READ_ONLY_DB: "false",
  WHATSAPP_PHONE_NUMBER_ID: sender,
  WHATSAPP_APP_SECRET: secret,
  WHATSAPP_ACCESS_TOKEN: "offline",
  WHATSAPP_LISTING_FLOW_ID: "",
  WHATSAPP_LISTING_DRAFT_ID: "",
  AI_AGENT_ENABLED: "0",
});
const conn = await mysql.createConnection({
  host: local.DB_HOST,
  port: 3307,
  database: local.DB_NAME,
  user: local.DB_USER,
  password: env.DB_PASSWORD,
});
const input = process.argv.slice(2).join(" ").trim();
async function simulate() {
  const id = "local-" + randomUUID();
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: sender },
              contacts: [
                { wa_id: phone, profile: { name: "Local WhatsApp test" } },
              ],
              messages: [
                {
                  from: phone,
                  id,
                  type: "text",
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  text: { body: input },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const result = await fetch("http://127.0.0.1:3000/webhooks/whatsapp-chat", {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256":
        "sha256=" + createHmac("sha256", secret).update(body).digest("hex"),
    },
    body,
  });
  if (!result.ok)
    throw Error(
      "Local webhook HTTP " + result.status + ". Start the local inbox first."
    );
  for (let i = 0; i < 30; i++) {
    const [[row]] = await conn.query(
      `SELECT j.state,c.id FROM whatsapp_admin_chat c
      LEFT JOIN whatsapp_agent_jobs j ON c.id=j.chat_id WHERE c.wa_message_id=?`,
      [id]
    );
    if (!row?.state)
      throw Error("No job queued. Check the test chat's Automatic mode.");
    if (row.state === "failed")
      throw Error("Local reply failed. Check the inbox notice.");
    if (row.state === "done") {
      const [[reply]] = await conn.query(
        "SELECT body FROM whatsapp_admin_chat WHERE phone_e164=? AND id>? AND direction='outbound' ORDER BY id LIMIT 1",
        [phone, row.id]
      );
      console.log(reply?.body || "No reply. Check for manual handoff.");
      return;
    }
    await sleep(400);
  }
  throw Error("Timed out waiting for local WhatsApp worker");
}
try {
  if (input) await simulate();
  else {
    for (const name of [
      "19_whatsapp_inbox",
      "19_whatsapp_agent",
      "21_whatsapp_listings",
      "22_whatsapp_flow",
    ]) {
      const file = new URL(
        "../../../migrations/2026-12-" + name + ".sql",
        import.meta.url
      );
      for (const statement of fs
        .readFileSync(file, "utf8")
        .replace(/^--.*$/gm, "")
        .split(";")) {
        if (!statement.trim()) continue;
        if (!/^CREATE TABLE IF NOT EXISTS whatsapp_/.test(statement.trim()))
          throw Error("Unexpected migration");
        await conn.query(statement);
      }
    }
    await conn.query(
      "INSERT IGNORE INTO whatsapp_agent_threads (phone,mode) VALUES (?, 'automatic')",
      [phone]
    );
  }
} finally {
  await conn.end();
}
if (!input) {
  console.log(
    "Offline WhatsApp inbox enabled for the fictional test contact only."
  );
  await import("../../server.js");
}
