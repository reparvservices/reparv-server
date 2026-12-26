import db from "#db/promise";
import { serviceReply, nearby } from "./whatsappServices.js";
import {
  teamEnquiry,
  saveSubmission,
  uploadPhotos,
  discardUploads,
  sendAccess,
} from "./whatsappDrafts.js";
import { services, interactive } from "./whatsappListing.js";
import {
  canReply,
  sendTextMessage,
  sendInteractiveMessage,
} from "#utils/whatsappAdminChat.js";
import { settings, setMode, identifyPartner } from "./whatsappSettings.js";
import { compose, validTime } from "./whatsapp.js";

export function current(job, s) {
  return (
    s.effective === "automatic" &&
    job.revision === s.revision &&
    job.global_revision === s.globalRevision
  );
}
export function command(body, pending) {
  const text = body.trim();
  if (/^(stop|unsubscribe|बंद)$/iu.test(text)) return "stop";
  if (
    /^(agent|human|manual|talk to (a )?human|call me|प्रतिनिधी)$/iu.test(text)
  )
    return "human";
  if (/^(confirm|पुष्टी|पुष्टि)$/iu.test(text))
    return pending ? "confirm" : "expired";
  if (/^(cancel|रद्द)$/iu.test(text)) return "cancel";
  return "chat";
}
export async function recordRequest(conn, phone, p) {
  if (p.expires <= Date.now() || (p.when && !validTime(p.when)))
    throw Error("Expired request");
  const [[listing]] = await conn.query(
    "SELECT projectpartnerid,propertyCategory,city FROM properties WHERE propertyid=? AND propertyName=? AND status='Active' AND approve='Approved' FOR SHARE",
    [p.id, p.project]
  );
  if (!listing) throw Error("Unavailable property");
  const visit = p.when?.slice(0, 10) || null;
  const note =
    (visit
      ? "Site visit requested for " + p.when + " IST"
      : "Property booking requested") +
    " via WhatsApp. Awaiting team confirmation.";
  const now = "DATE_ADD(UTC_TIMESTAMP(),INTERVAL 330 MINUTE)";
  const [result] = await conn.query(
    `INSERT INTO enquirers
 (projectpartnerid,propertyid,category,customer,contact,city,source,message,visitdate,created_at,updated_at)
 VALUES (?,?,?,?,?,?,'WhatsApp',?,?,` +
      now +
      "," +
      now +
      ")",
    [
      listing.projectpartnerid,
      p.id,
      listing.propertyCategory,
      p.name,
      phone.replace(/^91(?=\d{10}$)/, ""),
      listing.city,
      note,
      visit,
    ]
  );
  if (visit)
    await conn.query(
      "INSERT INTO propertyfollowup (enquirerid,visitdate,remark,status,created_at,updated_at) VALUES (?,?,?,'Visit Requested'," +
        now +
        "," +
        now +
        ")",
      [result.insertId, visit, note]
    );
  return result.insertId;
}
async function respond(job, conn) {
  const phone = job.phone;
  const s = await settings(phone);
  if (!current(job, s) || !(await canReply(phone))) return;

  const [rows] = await db.query(
    `SELECT c.id,c.direction,c.body,c.customer_name,m.source,m.media_id,e.payload FROM whatsapp_admin_chat c
 JOIN whatsapp_message_meta m ON m.wa_message_id=c.wa_message_id
 LEFT JOIN whatsapp_flow_events e ON e.chat_id=c.id
 WHERE c.phone_e164=? AND m.source IN ('Customer','Reaper','Admin') AND m.template_name IS NULL
 AND COALESCE(m.delivery,'')<>'failed' AND c.created_at>DATE_ADD(UTC_TIMESTAMP(),INTERVAL 330 MINUTE)-INTERVAL 24 HOUR
 ORDER BY c.id DESC LIMIT 16`,
    [phone]
  );
  if (rows[0]?.id !== job.chat_id) return;
  const live =
    s.pending?.globalRevision === s.globalRevision &&
    s.pending.expires > Date.now()
      ? s.pending
      : null;
  const draft = live?.kind === "listing" ? live : null;
  const pending =
    live &&
    !draft &&
    rows[1]?.source === "Reaper" &&
    rows[1].body === s.pending.summary
      ? s.pending
      : null;
  const action = command(rows[0].body, pending);
  const message = rows[0];
  const photos = [];
  for (const row of rows) {
    if (row.direction !== "inbound" || row.id <= (draft?.messageId || 0)) break;
    if (row.media_id && row.body.startsWith("[image]"))
      photos.unshift(row.media_id);
  }
  const first = !rows.some((r) => r.source === "Reaper");
  let reply;
  if (action === "stop") reply = { handoff: true };
  else if (!draft && message.payload?.pin)
    reply = await nearby(message.payload.pin);
  else if (!draft && action === "cancel")
    reply = {
      text: "No pending request will be sent. Type Menu for more options.",
    };
  else if (!draft && action === "expired")
    reply = {
      text: "There’s no active request to confirm. Type Menu to start again.",
    };
  else if (!draft && action === "confirm") reply = { handoff: true };
  else
    reply = serviceReply({
      body: message.body,
      phone,
      draft,
      form: message.payload?.form,
      photos,
      first,
    });
  if (!reply) {
    if (process.env.AI_AGENT_ENABLED === "0") throw Error("Agent disabled");
    const role =
      s.audience === "auto"
        ? (await identifyPartner(phone)) || "customer"
        : s.audience;
    // Do not send precise GPS coordinates or previously collected email addresses to the model.
    const history = rows
      .filter(
        (r) =>
          !r.payload &&
          !r.body.startsWith("[location]") &&
          !r.body.startsWith("*Check your listing*")
      )
      .reverse()
      .map((r) => ({
        role: r.direction === "inbound" ? "user" : "assistant",
        content: r.body
          .replace(/[^\s@]+@[^\s@]+/g, "[email]")
          .replace(
            /\b\d{4,8}\b(?=.*otp)|(?:otp|password|pin)\s*[:=-]?\s*\S+/gi,
            "[private]"
          )
          .slice(0, 1500),
      }));
    reply = await compose({ history, role });
    if (
      !reply.handoff &&
      !reply.pending &&
      reply.text.length <= 1024 &&
      !rows.some((r) => r.source === "Reaper")
    )
      reply.choices = services;
  }
  let uploaded = [],
    submission;
  if (reply.submit?.compact) {
    if (rows[1]?.source !== "Reaper" || rows[1].body !== draft.summary)
      throw Error("Stale listing");
    try {
      uploaded = await uploadPhotos(reply.submit.photos);
    } catch (err) {
      console.error("WhatsApp photo upload failed", err.code || err.name);
      const { photos: removed, ...answers } = draft.answers;
      reply = {
        text: "I couldn’t save the images. Please resend them or tap Skip to continue without photos.",
        choices: ["Skip"],
        pending: { kind: "listing", answers, step: "photos" },
      };
    }
  }
  // Recheck after model latency. A changed mode, newer message or prior response wins.
  await conn.beginTransaction();
  try {
    const fresh = await settings(phone, conn, true);
    const [[latest]] = await conn.query(
      "SELECT MAX(id) id FROM whatsapp_admin_chat WHERE phone_e164=?",
      [phone]
    );
    if (
      !current(job, fresh) ||
      latest.id !== job.chat_id ||
      !(await canReply(phone))
    ) {
      await conn.rollback();
      await discardUploads(uploaded);
      return;
    }
    let notice =
      action === "stop"
        ? "Opted out of automation"
        : "Human assistance requested";
    if (reply.team) {
      const id = await teamEnquiry(
        conn,
        phone,
        job.chat_id,
        message.customer_name
      );
      notice = "WhatsApp enquiry #" + id + " · Callback requested";
      reply.text =
        "Thank you! Your enquiry #" +
        id +
        " is with our team. We’ll get in touch shortly.";
    } else if (reply.submit) {
      if (
        !draft ||
        draft.step !== "review" ||
        fresh.pending?.messageId !== draft.messageId ||
        fresh.pending.expires <= Date.now() ||
        rows[1]?.source !== "Reaper" ||
        rows[1].body !== draft.summary
      )
        throw Error("Listing review changed");
      if (reply.submit.compact) {
        submission = await saveSubmission(
          conn,
          phone,
          job.chat_id,
          reply.submit,
          uploaded
        );
        if (submission.review) {
          reply.handoff = true;
          notice = "Verify partner account for listing #" + submission.id;
          reply.text =
            "Our team will verify your account before linking this listing. Reference #" +
            submission.id +
            ".";
        } else {
          reply.text =
            (submission.propertyId
              ? "Your private draft #" +
                submission.propertyId +
                " is saved. Sign in with your partner email to finish it."
              : "Your listing #" +
                submission.id +
                " is pending. Register as a Project Partner within 30 days using Google with the email you provided. Verify this WhatsApp number by OTP to create your private draft.") +
            "\n" +
            submission.link;
        }
      } else {
        const [result] = await conn.query(
          "INSERT INTO whatsapp_listing_requests (phone, confirmation_chat_id, details) VALUES (?,?,?)",
          [phone, job.chat_id, JSON.stringify(reply.submit)]
        );
        notice = "Review property listing #" + result.insertId;
        reply.text =
          "Thank you! Reparv received listing #" +
          result.insertId +
          " for review. Our team will contact you here to verify the details and photos before publication.";
      }
    } else if (!draft && action === "confirm") {
      if (fresh.pending?.messageId !== pending.messageId)
        throw Error("Changed proposal");
      const id = await recordRequest(conn, phone, pending);
      notice = "Review " + pending.kind + " request #" + id;
      reply.text =
        "Thanks, " +
        pending.name +
        ". Reparv received your request for " +
        pending.project +
        " (#" +
        id +
        "). The team will confirm availability separately. No reservation or payment has been made.";
    }
    if (reply.handoff) await setMode(phone, "manual", s.audience, notice, conn);
    else {
      const value = reply.pending
        ? JSON.stringify({
            ...reply.pending,
            messageId: job.chat_id,
            summary: reply.text,
            globalRevision: s.globalRevision,
            expires:
              Date.now() +
              (reply.pending.kind === "listing" ? 86400000 : 1800000),
          })
        : null;
      await conn.query(
        "INSERT INTO whatsapp_agent_threads (phone,pending) VALUES (?,?) ON DUPLICATE KEY UPDATE pending=VALUES(pending)",
        [phone, value]
      );
    }
    if (message.payload)
      await conn.query("DELETE FROM whatsapp_flow_events WHERE chat_id=?", [
        job.chat_id,
      ]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    await discardUploads(uploaded);
    throw err;
  }
  if (submission?.link) {
    let emailed = false;
    try {
      emailed = await sendAccess(submission);
    } catch (err) {
      console.error("Partner access mail failed", err.code);
    }
    reply.text += emailed
      ? "\nWe also sent the link by email."
      : "\nEmail delivery is unavailable. Use the link above.";
  }
  if (reply.text) {
    const sent = reply.interactive
      ? await sendInteractiveMessage(phone, reply.interactive)
      : reply.choices
      ? await sendInteractiveMessage(
          phone,
          interactive(reply.text, reply.choices, reply.button)
        )
      : await sendTextMessage({
          toDigits: phone,
          body: reply.text,
          source: "Reaper",
        });
    if (sent.history_pending) throw Error("Missing history");
  }
}

export async function processJob(job) {
  const conn = await db.getConnection();
  const lock = "wa-reaper-" + job.phone;
  try {
    const [[{ acquired }]] = await conn.query("SELECT GET_LOCK(?,0) acquired", [
      lock,
    ]);
    if (!acquired) return;
    // A crashed process may already have sent to Meta. A human should review
    // the chat instead of automatically replaying the outbound request.
    if (job.state === "working") {
      const [stale] = await conn.query(
        "UPDATE whatsapp_agent_jobs SET state='failed' WHERE chat_id=? AND state='working' AND updated_at<CURRENT_TIMESTAMP-INTERVAL 5 MINUTE",
        [job.chat_id]
      );
      if (stale.affectedRows) {
        const state = await settings(job.phone);
        if (current(job, state))
          await setMode(
            job.phone,
            "manual",
            state.audience,
            "Interrupted reply. Check the chat before resuming."
          );
      }
      return;
    }
    const [claim] = await conn.query(
      "UPDATE whatsapp_agent_jobs SET state='working' WHERE chat_id=? AND state='waiting'",
      [job.chat_id]
    );
    if (!claim.affectedRows) return;
    try {
      await respond(job, conn);
      await conn.query(
        "UPDATE whatsapp_agent_jobs SET state='done' WHERE chat_id=?",
        [job.chat_id]
      );
    } catch (err) {
      console.error(
        "Reaper chat requires attention",
        err.code || err.status || err.name
      );
      const state = await settings(job.phone);
      if (current(job, state))
        await setMode(
          job.phone,
          "manual",
          state.audience,
          "Reaper could not complete a reply. Review the chat."
        );
      await conn.query(
        "UPDATE whatsapp_agent_jobs SET state='failed' WHERE chat_id=?",
        [job.chat_id]
      );
    }
  } finally {
    try {
      await conn.query("SELECT RELEASE_LOCK(?)", [lock]);
    } finally {
      conn.release();
    }
  }
}
let busy = false;
export async function drain() {
  if (busy) return;
  busy = true;
  try {
    const [jobs] = await db.query(
      "SELECT * FROM whatsapp_agent_jobs WHERE (state='waiting' AND updated_at<=CURRENT_TIMESTAMP-INTERVAL 1 SECOND) OR (state='working' AND updated_at<CURRENT_TIMESTAMP-INTERVAL 5 MINUTE) ORDER BY chat_id LIMIT 10"
    );
    // Keep connections free for history, tool calls and outbound logging.
    for (let i = 0; i < jobs.length; i += 3) {
      const results = await Promise.allSettled(
        jobs.slice(i, i + 3).map(processJob)
      );
      for (const result of results)
        if (result.status === "rejected")
          console.error("WhatsApp job unavailable", result.reason?.code);
    }
  } catch (err) {
    console.error("WhatsApp queue unavailable", err.code);
  } finally {
    busy = false;
  }
}
