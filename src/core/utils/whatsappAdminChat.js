import { partners, settings } from "../../ai/whatsappSettings.js";
import axios from "axios";
import moment from "moment-timezone";
import db from "#db/promise";
import { randomUUID } from "node:crypto";

const version = () => process.env.WHATSAPP_API_VERSION || "v21.0";
const graphUrl = (path) => `https://graph.facebook.com/${version()}/${path}`;
const headers = () => ({
  Authorization: "Bearer " + process.env.WHATSAPP_ACCESS_TOKEN,
});
const indiaTime = (date) =>
  moment(date).tz("Asia/Kolkata").format("YYYY-MM-DD HH:mm:ss");

export function normalizePhoneE164(contact) {
  const raw = String(contact ?? "").trim();
  if (!/^\+?[\d ()-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, "");
  if (!raw.startsWith("+") && /^[6-9]\d{9}$/.test(digits))
    digits = "91" + digits;
  return /^[1-9]\d{9,14}$/.test(digits) ? digits : null;
}

// Only templates reviewed for manual use. Authentication codes never enter this list.
export const adminTemplates = [
  {
    name: "partner_app_link",
    label: "Partner app link",
    body: "Hello {{1}},\n\nThank you for showing interest in becoming a Reparv Partner.\n\nComplete your profile and start receiving verified property leads.",
  },
  {
    name: "reparv_welcome",
    label: "Registration confirmation",
    body: "Hi {{1}}, 👋\n\nYour registration with *Reparv Real Estate* is confirmed! ✅\n\nOur team will contact you shortly. 🙏",
  },
  {
    name: "reparv_app_download",
    label: "App download · Marketing",
    body: "Hi {{1}} 👋\n\nLooking for verified properties across India?\n\nDownload the Reparv app to explore listings, connect with agents, and get real-time property updates.\n\nStart your property search today 🏡",
  },
];

export async function storeMessage({
  phone,
  id,
  body,
  source,
  name,
  inbound,
  verifiedInbound,
  flowPayload,
  timestamp,
  mediaId,
  template,
  delivery,
  failure,
}) {
  const candidates = [phone, "+" + phone];
  if (/^91\d{10}$/.test(phone)) candidates.push(phone.slice(2));
  let enquiry;
  try {
    const [rows] = await db.query(
      "SELECT enquirersid, customer FROM enquirers WHERE contact IN (?) ORDER BY updated_at DESC, created_at DESC LIMIT 1",
      [candidates]
    );
    enquiry = rows[0];
  } catch (err) {
    console.warn("WhatsApp enquiry lookup unavailable", err.code);
  }
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [insert] = await conn.query(
      `INSERT INTO whatsapp_admin_chat
       (phone_e164,direction,body,wa_message_id,enquirersid,customer_name,created_at)
       VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE id=id`,
      [
        phone,
        inbound ? "inbound" : "outbound",
        body.slice(0, 4096),
        id,
        enquiry?.enquirersid ?? null,
        String(enquiry?.customer || name || "").slice(0, 255) || null,
        indiaTime(timestamp || Date.now()),
      ]
    );
    await conn.query(
      `INSERT INTO whatsapp_message_meta (wa_message_id,source,template_name,media_id,delivery,failure_code)
       VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE
       source=VALUES(source), template_name=VALUES(template_name), media_id=VALUES(media_id),
       delivery=COALESCE(delivery,VALUES(delivery))`,
      [
        id,
        source,
        template || null,
        mediaId || null,
        delivery || null,
        failure || null,
      ]
    );
    // Queue only newly persisted, signed Meta events. Never replay manual history.
    if (
      verifiedInbound &&
      inbound &&
      insert.insertId &&
      !body.startsWith("[reaction]")
    ) {
      const state = await settings(phone, conn);
      if (state.effective === "automatic" && flowPayload)
        await conn.query(
          "INSERT IGNORE INTO whatsapp_flow_events (chat_id,payload) VALUES (?,?)",
          [insert.insertId, JSON.stringify(flowPayload)]
        );
      if (state.effective === "automatic")
        await conn.query(
          "INSERT IGNORE INTO whatsapp_agent_jobs (chat_id,phone,revision,global_revision) VALUES (?,?,?,?)",
          [insert.insertId, phone, state.revision, state.globalRevision]
        );
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function recordDelivery(event) {
  if (
    !event.id ||
    !["sent", "failed", "delivered", "read"].includes(event.status)
  )
    return;
  // The ENUM order prevents retries and out-of-order events from regressing delivery.
  await db.query(
    `INSERT INTO whatsapp_message_meta (wa_message_id,delivery,status_time,failure_code)
     VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE
     failure_code=IF(COALESCE(delivery+0,0)<=VALUES(delivery)+0,VALUES(failure_code),failure_code),
     status_time=GREATEST(COALESCE(status_time,0),VALUES(status_time)),
     delivery=IF(COALESCE(delivery+0,0)<VALUES(delivery)+0,VALUES(delivery),delivery)`,
    [
      event.id,
      event.status,
      Number(event.timestamp) || 0,
      event.errors?.[0]?.code || null,
    ]
  );
}

export async function canReply(phone) {
  const [rows] = await db.query(
    `SELECT 1 FROM whatsapp_admin_chat WHERE phone_e164=? AND direction='inbound'
     AND created_at > DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE) - INTERVAL 24 HOUR LIMIT 1`,
    [phone]
  );
  return rows.length > 0;
}

async function send(toDigits, content, log) {
  const to = normalizePhoneE164(toDigits);
  const sender = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!to || !sender || !process.env.WHATSAPP_ACCESS_TOKEN)
    throw new Error("Invalid WhatsApp configuration or recipient");
  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    ...content,
  };
  const entry = { phone: to, ...log, template: content.template?.name };
  if (sender === "local-inbox") {
    if (
      process.env.DB_HOST !== "127.0.0.1" ||
      process.env.DB_NAME !== "reparv_local" ||
      process.env.DISABLE_OUTBOUND !== "true" ||
      to !== "12025550147" ||
      content.type === "template"
    ) throw Error("Offline WhatsApp only supports the local test chat");
    const id = "local-" + randomUUID();
    // Preserve exact text for the worker's listing confirmation check.
    await storeMessage({ ...entry, id });
    const menu = content.interactive?.action;
    const choices = menu?.buttons?.map((b) => b.reply.title) ||
      menu?.sections?.flatMap((s) => s.rows.map((r) => r.title));
    if (choices?.length) console.log("Local WhatsApp choices", choices.join(" · "));
    return { messages: [{ id }] };
  }
  let data;
  try {
    ({ data } = await axios.post(graphUrl(sender + "/messages"), payload, {
      headers: headers(),
      timeout: 30000,
      maxRedirects: 0,
    }));
    if (!data?.messages?.[0]?.id)
      throw new Error("Missing WhatsApp message ID");
  } catch (err) {
    const code = err.response?.data?.error?.code;
    if (code) {
      await storeMessage({
        ...entry,
        id: "failed-" + randomUUID(),
        delivery: "failed",
        failure: code,
      }).catch((e) =>
        console.error("WhatsApp failure log unavailable", e.code)
      );
    }
    // Do not propagate Axios request bodies, tokens or OTPs to callers or logs.
    throw Object.assign(new Error("WhatsApp request failed"), {
      metaCode: code,
      code: err.code,
    });
  }
  try {
    await storeMessage({
      ...entry,
      id: data.messages[0].id,
      delivery: "accepted",
    });
  } catch (err) {
    // An accepted message must never be sent a second time due to a logging error.
    console.error(
      "WhatsApp accepted but could not save message",
      data.messages[0].id,
      err.code
    );
    data.history_pending = true;
  }
  return data;
}

export function sendInteractiveMessage(toDigits, interactive) {
  return send(
    toDigits,
    { type: "interactive", interactive },
    {
      source: "Reaper",
      body: interactive.body.text,
    }
  );
}

export function sendTextMessage({ toDigits, body, source = "Admin" }) {
  return send(
    toDigits,
    { type: "text", text: { preview_url: false, body } },
    { source, body }
  );
}

function template(name, components = [], code = "en") {
  return {
    type: "template",
    template: {
      name,
      language: { code },
      ...(components.length && { components }),
    },
  };
}
const textParameter = (text) => [{ type: "text", text }];

export function sendNamedTemplate({
  toDigits,
  firstName,
  templateName,
  source = "Admin",
}) {
  const item = adminTemplates.find((t) => t.name === templateName);
  const name = String(firstName || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 100);
  if (!item || !name) throw new Error("Invalid WhatsApp template or name");
  const partner = templateName === "partner_app_link";
  const content = template(
    partner
      ? process.env.PARTNER_WHATSAPP_TEMPLATE || templateName
      : templateName,
    [{ type: "body", parameters: textParameter(name) }],
    partner ? process.env.PARTNER_WHATSAPP_TEMPLATE_LANG || "en" : "en"
  );
  return send(toDigits, content, {
    source,
    name,
    body: item.body.replace("{{1}}", () => name),
  });
}

export function sendPartnerAppLinkTemplate({ toDigits, firstName }) {
  return sendNamedTemplate({
    toDigits,
    firstName: firstName || "Partner",
    templateName: "partner_app_link",
    source: "Partner registration",
  });
}

export function sendAuthOtpTemplate({ toDigits, otp }) {
  const code = String(otp || "").trim();
  if (!/^\d{4,8}$/.test(code)) throw new Error("Invalid OTP");
  const content = template(
    process.env.WHATSAPP_AUTH_TEMPLATE || "auth_template",
    [
      { type: "body", parameters: textParameter(code) },
      {
        type: "button",
        sub_type: "url",
        index: "0",
        parameters: textParameter(code),
      },
    ],
    process.env.WHATSAPP_AUTH_TEMPLATE_LANG || "en"
  );
  return send(toDigits, content, {
    source: "Authentication",
    body: "Verification code requested · code hidden",
  });
}

const assignment =
  "A new enquiry has been assigned to you in Reparv. Open the Sales Partner app or sign in to your sales panel to review the enquiry and follow up.";
export async function notifyEnquiryAssignment(mobile, name) {
  const source = "Enquiry assignment";
  const phone = normalizePhoneE164(mobile);
  if (!phone) return false;
  try {
    if (await canReply(phone)) {
      await sendTextMessage({
        toDigits: phone,
        body: assignment + "\nhttps://sales.reparv.in/",
        source,
      });
    } else {
      await send(phone, template("reparv_enquiry_assigned"), {
        source,
        name,
        body: assignment,
      });
    }
    return true;
  } catch (err) {
    console.warn("WhatsApp assignment alert failed", err.metaCode || err.code);
    return false;
  }
}

export async function getMedia(mediaId) {
  if (!/^\d+$/.test(mediaId)) throw new Error("Invalid attachment");
  const options = { headers: headers(), timeout: 20000, maxRedirects: 0 };
  const { data } = await axios.get(graphUrl(mediaId), options);
  const url = new URL(data.url);
  if (
    url.origin !== "https://lookaside.fbsbx.com" ||
    url.username ||
    url.password
  )
    throw new Error("Unexpected media host");
  return axios.get(url.href, {
    ...options,
    responseType: "arraybuffer",
    maxContentLength: 25 * 1024 * 1024,
  });
}

export function attachmentType(file) {
  const formats = [
    ["application/pdf", "255044462d", "document", "pdf"],
    ["image/jpeg", "ffd8ff", "image", "jpg"],
    ["image/png", "89504e470d0a1a0a", "image", "png"],
  ];
  return formats.find(
    ([mime, prefix]) =>
      mime === file.mimetype &&
      file.buffer.subarray(0, prefix.length / 2).toString("hex") === prefix
  );
}

export async function sendAttachment(phone, file, caption) {
  const [mime, , type, extension] = attachmentType(file);
  const sender = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!sender || !process.env.WHATSAPP_ACCESS_TOKEN)
    throw new Error("Missing sender");
  const form = new FormData();
  const filename = "Reparv." + extension;
  form.set("messaging_product", "whatsapp");
  form.set("type", mime);
  form.set("file", new Blob([file.buffer], { type: mime }), filename);
  const { data } = await axios.post(graphUrl(sender + "/media"), form, {
    headers: headers(),
    timeout: 30000,
    maxRedirects: 0,
  });
  if (!data.id) throw new Error("Missing media ID");
  return send(
    phone,
    {
      type,
      [type]: {
        id: data.id,
        ...(caption && { caption }),
        ...(type === "document" && { filename }),
      },
    },
    { source: "Admin", mediaId: data.id, body: "[" + type + "] " + caption }
  );
}
export async function notifyPartnerRegistered(role, id) {
  const [table, key] = partners[role];
  try {
    const [[person]] = await db.query(
      "SELECT fullname,contact FROM " + table + " WHERE " + key + "=?",
      [id]
    );
    const toDigits = normalizePhoneE164(person?.contact);
    if (!toDigits) return false;
    const [claim] = await db.query(
      "INSERT IGNORE INTO whatsapp_partner_welcomes (partner_role,partner_id) VALUES (?,?)",
      [role, id]
    );
    if (!claim.affectedRows) return false;
    let accepted = false;
    try {
      await sendNamedTemplate({
        toDigits,
        firstName: person.fullname?.trim().split(/\s+/)[0] || "Partner",
        templateName: "reparv_welcome",
        source: "Partner registration",
      });
      accepted = true;
    } finally {
      await db.query(
        "UPDATE whatsapp_partner_welcomes SET state=? WHERE partner_role=? AND partner_id=?",
        [accepted ? "accepted" : "failed", role, id]
      );
    }
    return accepted;
  } catch (err) {
    console.error(
      "Partner WhatsApp welcome failed",
      role,
      err.metaCode || err.code
    );
    return false;
  }
}
