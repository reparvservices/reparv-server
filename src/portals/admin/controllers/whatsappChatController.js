import {
  publicSettings,
  settings,
  setMode,
} from "../../../ai/whatsappSettings.js";
import db from "#db/promise";
import { summary } from "../../../ai/whatsappListing.js";
import {
  adminTemplates,
  canReply,
  getMedia,
  normalizePhoneE164,
  sendNamedTemplate,
  sendAttachment,
  attachmentType,
  sendTextMessage,
} from "#utils/whatsappAdminChat.js";

function endpoint(handler) {
  return async (req, res) => {
    try {
      return await handler(req, res);
    } catch (err) {
      console.error("WhatsApp inbox unavailable", err.code);
      return res
        .status(503)
        .json({ message: "WhatsApp history is unavailable. Please retry." });
    }
  };
}

export const updateAgent = endpoint(async (req, res) => {
  const { phone: raw, mode, audience = "auto" } = req.body || {};
  const phone = raw === "*" ? "*" : normalizePhoneE164(raw);
  if (
    !phone ||
    !["automatic", "manual", "inherit"].includes(mode) ||
    !["auto", "partner", "customer"].includes(audience) ||
    (phone === "*" && (mode === "inherit" || audience !== "auto"))
  )
    return res.status(400).json({ message: "Invalid agent settings." });
  if (
    mode === "automatic" &&
    (!process.env.OPENAI_API_KEY ||
      process.env.AI_AGENT_ENABLED === "0" ||
      !process.env.WHATSAPP_ACCESS_TOKEN ||
      !process.env.WHATSAPP_PHONE_NUMBER_ID)
  )
    return res
      .status(503)
      .json({ message: "Check the AI and WhatsApp server configuration." });
  await setMode(phone, mode, audience);
  res.json(await publicSettings(phone));
});

export const listConversations = endpoint(async (req, res) => {
  const q = String(req.query.q || "")
    .trim()
    .slice(0, 100);
  const limit = Math.min(
    Math.max(Number.parseInt(req.query.limit, 10) || 60, 1),
    500
  );
  const [rows] = await db.query(
    `SELECT c.phone_e164, COALESCE(c.customer_name, t.customer_name) customer_name,
       w.notice,w.mode agent_mode, c.body last_message, c.direction, c.id, t.unread,
       DATE_FORMAT(c.created_at,'%Y-%m-%dT%H:%i:%s+05:30') created_at
     FROM whatsapp_admin_chat c JOIN (
       SELECT a.phone_e164, MAX(a.id) last_id, MAX(a.customer_name) customer_name,
         SUM(a.direction='inbound' AND m.seen_at IS NULL) unread
       FROM whatsapp_admin_chat a LEFT JOIN whatsapp_message_meta m ON a.wa_message_id=m.wa_message_id
       GROUP BY a.phone_e164
     ) t ON t.last_id=c.id LEFT JOIN whatsapp_agent_threads w ON w.phone=c.phone_e164
     WHERE (?='' OR c.phone_e164 LIKE ? OR COALESCE(c.customer_name,t.customer_name) LIKE ?)
     ORDER BY c.id DESC LIMIT ?`,
    [q, "%" + q.replace(/^\+/, "") + "%", "%" + q + "%", limit + 1]
  );
  res.json({
    conversations: rows.slice(0, limit),
    hasMore: rows.length > limit,
    templates: adminTemplates,
    defaultMode: (await settings("*")).defaultMode,
  });
});

export const getMessages = endpoint(async (req, res) => {
  const phone = normalizePhoneE164(req.query.phone);
  if (!phone) return res.status(400).json({ message: "Invalid phone" });
  const before = Number.parseInt(req.query.beforeId, 10) || 2147483647;
  const after = Number.parseInt(req.query.afterId, 10) || 0;
  const [rows] = await db.query(
    `SELECT c.id, c.direction, c.body, c.wa_message_id,
       DATE_FORMAT(c.created_at,'%Y-%m-%dT%H:%i:%s+05:30') created_at,
       m.source, m.template_name, m.delivery, m.failure_code, m.media_id IS NOT NULL has_media
     FROM whatsapp_admin_chat c LEFT JOIN whatsapp_message_meta m ON c.wa_message_id=m.wa_message_id
     WHERE c.phone_e164=? AND c.id<? AND c.id>? ORDER BY c.id ${
       after ? "ASC" : "DESC"
     } LIMIT 81`,
    [phone, before, after]
  );
  const page = rows.slice(0, 80);
  const [listings] = await db.query(
    "SELECT id, details FROM whatsapp_listing_requests WHERE phone=? ORDER BY id DESC LIMIT 10",
    [phone]
  );
  res.json({
    phone_e164: phone,
    messages: after ? page : page.reverse(),
    hasMore: rows.length > 80,
    canReply: await canReply(phone),
    agent: await publicSettings(phone),
    listings: listings.map((r) => ({
      id: r.id,
      summary: summary(r.details),
      propertyId: r.details.propertyId,
      signupPending: r.details.signupPending,
      photos: r.details.compact
        ? r.details.photos.filter((url) => /^https:\/\//.test(url))
        : [],
    })),
  });
});

export const markSeen = endpoint(async (req, res) => {
  const phone = normalizePhoneE164(req.body?.phone);
  const through = Number(req.body?.through);
  if (!phone || !Number.isSafeInteger(through) || through < 1)
    return res.sendStatus(400);
  await db.query(
    `INSERT INTO whatsapp_message_meta (wa_message_id, seen_at)
     SELECT c.wa_message_id, UTC_TIMESTAMP() FROM whatsapp_admin_chat c
     WHERE c.phone_e164=? AND c.id<=? AND c.direction='inbound' AND c.wa_message_id IS NOT NULL
       ON DUPLICATE KEY UPDATE seen_at=COALESCE(seen_at,UTC_TIMESTAMP())`,
    [phone, through]
  );
  res.sendStatus(204);
});

export const downloadMedia = endpoint(async (req, res) => {
  const [rows] = await db.query(
    "SELECT m.media_id FROM whatsapp_admin_chat c JOIN whatsapp_message_meta m ON c.wa_message_id=m.wa_message_id WHERE c.id=?",
    [Number(req.params.id)]
  );
  if (!rows[0]?.media_id) return res.sendStatus(404);
  const file = await getMedia(rows[0].media_id);
  const mime = file.headers["content-type"]?.split(";")[0];
  const ext =
    new Map([
      ["image/jpeg", "jpg"],
      ["image/png", "png"],
      ["image/webp", "webp"],
      ["application/pdf", "pdf"],
      ["video/mp4", "mp4"],
      ["audio/ogg", "ogg"],
      ["audio/mpeg", "mp3"],
    ]).get(mime) || "bin";
  res.set({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res
    .attachment("whatsapp-" + Number(req.params.id) + "." + ext)
    .send(file.data);
});

const errors = {
  190: "The WhatsApp token has expired. Contact your administrator.",
  131047: "The reply window has closed. Use an approved template.",
  131026: "WhatsApp could not reach this recipient.",
  131030: "This number is not allowed for this sender.",
  131056: "Too many messages. Wait before trying again.",
  132001: "This template is unavailable or awaiting approval.",
};

export const sendMessage = endpoint(async (req, res) => {
  const phone = normalizePhoneE164(req.body?.phone);
  const { template, firstName, text } = req.body || {};
  if (!phone)
    return res.status(400).json({ message: "Enter a valid WhatsApp number." });
  if (
    req.file &&
    (template ||
      !attachmentType(req.file) ||
      typeof text !== "string" ||
      text.length > 1024)
  )
    return res.status(400).json({
      message:
        "Use a JPEG, PNG or PDF with a caption of up to 1024 characters.",
    });
  if (template) {
    if (
      !adminTemplates.some((t) => t.name === template) ||
      typeof firstName !== "string" ||
      !firstName.trim() ||
      firstName.length > 100 ||
      req.body.consent !== true
    ) {
      return res.status(400).json({
        message:
          "Choose an approved template, enter the name and confirm opt-in.",
      });
    }
  } else {
    if (
      !req.file &&
      (typeof text !== "string" || !text.trim() || text.length > 4096)
    )
      return res.status(400).json({ message: "Enter 1–4096 characters." });
    if (!(await canReply(phone)))
      return res.status(409).json({ message: errors[131047], code: 131047 });
  }
  try {
    if ((await settings(phone)).effective === "automatic")
      return res
        .status(409)
        .json({ message: "Switch to Manual before sending." });
    const data = template
      ? await sendNamedTemplate({
          toDigits: phone,
          templateName: template,
          firstName,
        })
      : req.file
      ? await sendAttachment(phone, req.file, text.trim())
      : await sendTextMessage({ toDigits: phone, body: text.trim() });
    res.json({
      message: "Accepted",
      wa_message_id: data.messages[0].id,
      history_pending: Boolean(data.history_pending),
    });
  } catch (err) {
    res.status(502).json({
      code: err.metaCode,
      message:
        errors[err.metaCode] ||
        (err.metaCode
          ? "WhatsApp rejected the message (" + err.metaCode + ")."
          : "Send could not be confirmed. Check the conversation before retrying."),
    });
  }
});
