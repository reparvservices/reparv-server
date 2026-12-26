// Optional local startup hook. Only runs for the current temporary webhook session.
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);
const state = ".whatsapp-tunnel.pid";
const report = ".whatsapp-draft.log";
export function watch(accountEvents, session, expires, create, now = Date.now) {
  const capture = (id) => {
    if (!/^\d{6,25}$/.test(id) || now() >= expires || !session()) return;
    accountEvents.off("verifiedWhatsAppAccount", capture);
    void create(id);
  };
  accountEvents.on("verifiedWhatsAppAccount", capture);
  return () => accountEvents.off("verifiedWhatsAppAccount", capture);
}

if (process.env.CAPTURE_WHATSAPP_DRAFT === "1" && fs.existsSync(state)) {
  const url = fs.readFileSync(state, "utf8");
  const expires = fs.statSync(state).mtimeMs + 3600000;
  const current = () =>
    fs.existsSync(state) && fs.readFileSync(state, "utf8") === url;
  const log = (line) =>
    fs.appendFileSync(report, new Date().toISOString() + " " + line + "\n", {
      mode: 0o600,
    });
  const stop = watch(process, current, expires, async (id) => {
    try {
      log("Verified WhatsApp Business Account ID " + id);
      const { stdout } = await run(
        process.execPath,
        ["src/ai/scripts/whatsappFlow.js"],
        {
          env: { ...process.env, WHATSAPP_BUSINESS_ACCOUNT_ID: id },
          timeout: 150000,
        }
      );
      log(stdout.trim());
      const draft = stdout.match(/Reparv listing draft (\d+)/)?.[1];
      if (draft && stdout.includes("Validated DRAFT")) {
        const env = fs.readFileSync(".env", "utf8");
        const additions = Object.entries({
          WHATSAPP_BUSINESS_ACCOUNT_ID: id,
          WHATSAPP_LISTING_DRAFT_ID: draft,
        })
          .filter(([k]) => !new RegExp("^" + k + "=", "m").test(env))
          .map(([k, v]) => k + "=" + v);
        if (additions.length)
          fs.appendFileSync(".env", "\n" + additions.join("\n") + "\n");
      }
    } catch (e) {
      log(
        "Draft upload stopped " +
          (e.stdout || "") +
          " " +
          (e.stderr || e.code || "check account access")
      );
    } finally {
      if (current()) {
        try {
          await run(
            process.execPath,
            ["src/ai/scripts/localWhatsApp.js", "--restore"],
            { timeout: 45000 }
          );
          log("Restored app callback");
        } catch {
          log("Callback restoration pending tunnel cleanup");
        }
      }
    }
  });
  setTimeout(stop, Math.max(1, expires - Date.now())).unref();
  console.log("Waiting for one signed WhatsApp account event.");
}
