import crypto from "crypto";
import {
  storeMessage,
  recordDelivery,
  normalizePhoneE164,
} from "#utils/whatsappAdminChat.js";

export function extractIncomingMessages(body) {
  const out = [];
  const entries = body?.entry || [];

  for (const ent of entries) {
    const changes = ent?.changes || [];
    for (const ch of changes) {
      const value = ch?.value || {};
      if (!matchesSender(value)) continue;
      const messages = value?.messages || [];
      for (const m of messages) {
        const from = m?.from;
        const id = m?.id;
        let textBody = "";
        let flowPayload;

        // Keep every message type readable in the admin chat
        const media = m?.[m?.type] || {};
        if (m?.type === "text" && m?.text?.body) {
          textBody = m.text.body;
        } else if (m?.type === "interactive" && m.interactive?.nfm_reply) {
          textBody = "[Property form submitted]";
          try {
            const data = JSON.parse(m.interactive.nfm_reply.response_json);
            flowPayload = {
              form: Object.fromEntries(
                [
                  "flow_token",
                  "deal",
                  "type",
                  "city",
                  "address",
                  "pincode",
                  "price",
                  "features",
                  "photos",
                  "email",
                ].map((k) => [k, data[k]])
              ),
            };
          } catch {
            flowPayload = { form: {} };
          }
        } else if (m?.type === "interactive") {
          const reply =
            m.interactive?.button_reply || m.interactive?.list_reply;
          textBody = reply?.title
            ? `[reply] ${reply.title}`
            : "[interactive message]";
        } else if (m?.type === "button") {
          textBody = m.button?.text ? `[button] ${m.button.text}` : "[button]";
        } else if (
          ["image", "video", "document", "audio", "sticker"].includes(m?.type)
        ) {
          const detail = media.caption || media.filename || "";
          textBody = `[${m.type}]${detail ? ` ${detail}` : ""}`;
        } else if (m?.type === "location" && m.location) {
          const { latitude, longitude, name, address } = m.location;
          flowPayload = { pin: { latitude, longitude } };
          textBody = `[location] ${
            [name, address].filter(Boolean).join(", ") ||
            `${latitude}, ${longitude}`
          }`;
        } else if (m?.type === "reaction") {
          textBody = `[reaction] ${m.reaction?.emoji || ""}`.trim();
        } else {
          textBody = `[${m?.type || "unknown"}]`;
        }

        const contact = value.contacts?.find((c) => c.wa_id === from);
        const mediaId = [
          "image",
          "video",
          "document",
          "audio",
          "sticker",
        ].includes(m.type)
          ? media.id
          : null;
        if (id && from)
          out.push({
            phone: normalizePhoneE164(from),
            id,
            body: textBody,
            inbound: true,
            source: "Customer",
            name: contact?.profile?.name,
            mediaId,
            ...(flowPayload ? { flowPayload } : {}),
            timestamp: Number(m.timestamp) * 1000,
          });
      }
    }
  }
  return out;
}

function firstQueryString(q, key) {
  const v = q?.[key];
  if (v == null) return "";
  if (Array.isArray(v)) return String(v[0] ?? "").trim();
  return String(v).trim();
}

/** Resolve verify token from env (production often uses PM2/systemd without a local .env file). */
export function resolveWhatsappWebhookVerifyToken() {
  const raw =
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ||
    process.env.WHATSAPP_VERIFY_TOKEN ||
    process.env.VERIFY_TOKEN;
  return typeof raw === "string" ? raw.trim() : "";
}

export const verifyWebhook = (req, res) => {
  const mode = firstQueryString(req.query, "hub.mode");
  const incomingToken = firstQueryString(req.query, "hub.verify_token");
  const challenge = firstQueryString(req.query, "hub.challenge");
  const verifyToken = resolveWhatsappWebhookVerifyToken();

  if (mode !== "subscribe") {
    return res.status(403).send("WEBHOOK_INVALID_MODE");
  }
  if (!incomingToken) {
    return res.status(403).send("WEBHOOK_MISSING_HUB_VERIFY_TOKEN");
  }
  if (!verifyToken) {
    return res
      .status(403)
      .send(
        "WEBHOOK_VERIFY_TOKEN_NOT_SET — set WHATSAPP_WEBHOOK_VERIFY_TOKEN (or VERIFY_TOKEN) on the server and restart"
      );
  }
  if (incomingToken !== verifyToken) {
    return res.status(403).send("WEBHOOK_VERIFY_TOKEN_MISMATCH");
  }
  return res.status(200).send(challenge);
};

const appSecret = () =>
  (
    process.env.WHATSAPP_APP_SECRET ||
    process.env.META_APP_SECRET ||
    process.env.APP_SECRET ||
    ""
  ).trim();

/** Meta signs webhook bodies with the app secret (X-Hub-Signature-256). */
function hasValidSignature(req) {
  const secret = appSecret();
  if (!secret) return false;
  const header = String(req.headers["x-hub-signature-256"] || "");
  if (!header.startsWith("sha256=") || !req.rawBody) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(req.rawBody)
    .digest("hex");
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function matchesSender(value) {
  return (
    Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID) &&
    value?.metadata?.phone_number_id === process.env.WHATSAPP_PHONE_NUMBER_ID
  );
}

export const receiveWebhook = async (req, res) => {
  if (!hasValidSignature(req)) return res.sendStatus(401);
  if (req.body?.object !== "whatsapp_business_account")
    return res.sendStatus(400);
  try {
    for (const msg of extractIncomingMessages(req.body)) {
      if (msg.phone) await storeMessage({ ...msg, verifiedInbound: true });
    }
    for (const entry of req.body.entry || []) {
      for (const { value } of entry.changes || []) {
        if (!matchesSender(value)) continue;
        for (const status of value.statuses || []) await recordDelivery(status);
        if (typeof entry.id === "string" && /^\d+$/.test(entry.id)) {
          process.emit("verifiedWhatsAppAccount", entry.id);
        }
      }
    }
    return res.sendStatus(200);
  } catch (err) {
    console.error("WhatsApp webhook persistence failed", err.code);
    return res.sendStatus(503);
  }
};
