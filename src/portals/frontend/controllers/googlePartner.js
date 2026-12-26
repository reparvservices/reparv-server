import { randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import moment from "moment-timezone";
import db from "#db/promise";
import { verifyGoogleToken } from "#utils/googleAuth.js";
import { sendLoginCode } from "#utils/otpDelivery.js";
import { issuePartnerSession } from "../../projectPartner/services/partnerSession.js";
import { claimListing, nonceHash } from "../../../ai/whatsappDrafts.js";
import { pendingListing } from "../services/listingSignup.js";
import {
  createPartnerAccountFromJoin,
  normalizeContact,
  upsertPartnerJoinLead,
  partnerContactAlreadyRegistered,
  partnerEmailAlreadyRegistered,
  sendPartnerJoinWhatsApp,
  markWhatsAppSent,
} from "../services/partnerJoinLead.service.js";

// Each Google popup returns its own signed nonce. Never overwrite another tab's proof.
const prefix = "partnerGoogleChallenge_";
const cookieName = (hash) => prefix + hash.slice(0, 32);
const ttl = 10 * 60_000;
const options = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/frontend/project-partner/join-lead",
};
const challenges = new Map();
const active = (user) =>
  user.status === "Active" && user.loginstatus === "Active";
const stale = (res) =>
  res.status(401).json({ message: "Please start again with Google." });
const conflict = (res) =>
  res.status(409).json({
    message:
      "Account details do not match. Use your registered Google email and mobile number or contact support.",
  });

export function googleConfig(req, res) {
  const nonce = randomBytes(32).toString("hex");
  res.set("Cache-Control", "no-store");
  const hash = nonceHash(nonce);
  // Bound cookie header growth when a user repeatedly refreshes the login page.
  const pending = Object.keys(req.cookies || {}).filter((key) =>
    key.startsWith(prefix)
  );
  for (const key of pending.slice(0, Math.max(0, pending.length - 9)))
    res.clearCookie(key, options);
  res.cookie(cookieName(hash), nonce, { ...options, maxAge: ttl });
  return res.json({
    clientId: process.env.WEB_GOOGLE_LOGIN_CLIENT_ID || null,
    nonce: hash,
  });
}

function finish(req, res, cookie, user, extra) {
  challenges.delete(req.cookies[cookie]);
  res.clearCookie(cookie, options);
  return issuePartnerSession(req, res, user, extra);
}

async function linkExisting(user, sub, identity) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[current]] = await conn.query(
      "SELECT * FROM projectpartner WHERE id=? FOR UPDATE",
      [user.id]
    );
    if (
      !current ||
      !active(current) ||
      current.email !== user.email ||
      current.contact !== user.contact
    )
      throw Error("Account changed");
    if (!user.google_sub)
      await conn.query(
        "INSERT INTO projectpartner_google (google_sub,partner_id) VALUES (?,?)",
        [sub, user.id]
      );
    const propertyId = identity
      ? await claimListing(conn, user.id, user.contact, identity)
      : undefined;
    await conn.commit();
    return propertyId;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function googlePartner(req, res) {
  const { credential, listing, linkNonce, action, phone, otp } = req.body || {};
  if (
    !process.env.WEB_GOOGLE_LOGIN_CLIENT_ID ||
    !process.env.JWT_SECRET ||
    !req.session
  )
    return res.status(503).json({ message: "Partner sign-in is unavailable." });
  if (
    !req.is("application/json") ||
    !Object.keys(req.cookies || {}).some((key) => key.startsWith(prefix)) ||
    typeof credential !== "string" ||
    !credential ||
    credential.length > 8192
  )
    return stale(res);
  try {
    const payload = await verifyGoogleToken(credential).catch(() => null);
    if (!/^[a-f0-9]{64}$/.test(payload?.nonce || "")) return stale(res);
    const cookie = cookieName(payload.nonce);
    const nonce = req.cookies[cookie];
    if (
      !/^[a-f0-9]{64}$/.test(nonce || "") ||
      !payload.sub ||
      payload.nonce !== nonceHash(nonce) ||
      payload.email_verified !== true ||
      typeof payload.email !== "string"
    )
      return stale(res);
    const sub = payload.sub,
      email = payload.email.trim().toLowerCase();
    if (!email || email.length > 255) return stale(res);
    const identity =
      listing != null
        ? await pendingListing(listing, payload, linkNonce)
        : null;
    if (listing != null && !identity)
      return res.status(401).json({
        message:
          "Open your latest WhatsApp link and choose the Google email used for this listing.",
      });
    const [rows] = await db.query(
      "SELECT p.*,g.google_sub FROM projectpartner p LEFT JOIN projectpartner_google g ON g.partner_id=p.id WHERE g.google_sub=? OR LOWER(TRIM(p.email))=? LIMIT 2",
      [sub, email]
    );
    const user = rows[0];
    if (
      rows.length > 1 ||
      (user &&
        (!active(user) ||
          user.email?.trim().toLowerCase() !== email ||
          (user.google_sub && user.google_sub !== sub) ||
          (identity && identity.contact !== user.contact)))
    )
      return conflict(res);
    if (user && (await partnerContactAlreadyRegistered(user.contact, user.id)))
      return conflict(res);
    if (user?.google_sub === sub) {
      const propertyId = identity
        ? await linkExisting(user, sub, identity)
        : undefined;
      return finish(req, res, cookie, user, { propertyId });
    }
    if (action === "profile")
      return res.json({
        email,
        phone: identity?.contact || "",
        existing: !!user,
      });
    const contact = normalizeContact(phone);
    if (
      !contact ||
      !/^[6-9]\d{9}$/.test(contact) ||
      (identity && contact !== identity.contact) ||
      (user && user.contact !== contact)
    )
      return conflict(res);
    if (
      !user &&
      ((await partnerContactAlreadyRegistered(contact)) ||
        (await partnerEmailAlreadyRegistered(email)))
    )
      return conflict(res);
    const challenge = challenges.get(nonce);
    if (action === "send") {
      if (challenge && Date.now() - challenge.sent < 30000)
        return res
          .status(429)
          .json({ message: "Wait 30 seconds before requesting another code." });
      const code = String(randomInt(100000, 1000000));
      const entry = {
        contact,
        sub,
        email,
        listing,
        userId: user?.id,
        code,
        sent: Date.now(),
        attempts: 0,
      };
      challenges.set(nonce, entry);
      setTimeout(() => {
        if (challenges.get(nonce) === entry) challenges.delete(nonce);
      }, ttl).unref();
      try {
        await sendLoginCode(contact, code);
      } catch {
        challenges.delete(nonce);
        return res.status(503).json({
          message: "Could not deliver your verification code. Please retry.",
        });
      }
      return res.json({ sent: true });
    }
    if (
      action !== "complete" ||
      !challenge ||
      Date.now() - challenge.sent >= ttl ||
      challenge.sub !== sub ||
      challenge.email !== email ||
      challenge.contact !== contact ||
      challenge.listing !== listing ||
      challenge.userId !== user?.id
    )
      return stale(res);
    if (challenge.code !== otp) {
      if (++challenge.attempts >= 5) challenges.delete(nonce);
      return res.status(401).json({
        message: "Invalid verification code. Check it or request a new one.",
      });
    }
    challenges.delete(nonce);
    if (user) {
      const propertyId = await linkExisting(user, sub, identity);
      return finish(req, res, cookie, user, { propertyId });
    }
    const firstName = (
      payload.given_name ||
      payload.name ||
      email.split("@")[0]
    )
      .trim()
      .slice(0, 50);
    const lastName = (payload.family_name || "").trim().slice(0, 50);
    const now = moment().tz("Asia/Kolkata").format("YYYY-MM-DD HH:mm:ss");
    await upsertPartnerJoinLead({ firstName, lastName, contact, now });
    // Keep existing bcrypt consumers compatible without assigning a usable password.
    const passwordHash = await bcrypt.hash(randomBytes(32).toString("hex"), 10);
    const { partnerId, propertyId } = await createPartnerAccountFromJoin({
      identity,
      googleSub: sub,
      firstName,
      lastName,
      contact,
      email,
      passwordHash,
      now,
    });
    const [[created]] = await db.query(
      "SELECT * FROM projectpartner WHERE id=?",
      [partnerId]
    );
    if (!created || !active(created)) return conflict(res);
    void sendPartnerJoinWhatsApp({ contact, firstName })
      .then(() => markWhatsAppSent(contact, now))
      .catch(() => console.warn("Partner app link unavailable"));
    return finish(req, res, cookie, created, {
      accountCreated: true,
      propertyId,
    });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") return conflict(res);
    console.error("Partner Google sign-in failed", err.code || err.name);
    return res
      .status(503)
      .json({ message: "Could not sign in. Please try again." });
  }
}
