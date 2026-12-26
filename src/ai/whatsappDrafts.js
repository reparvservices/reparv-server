import db from "#db/promise";
import { randomUUID, createHash } from "node:crypto";
import sharp from "sharp";
import nodemailer from "nodemailer";
import { partnerListingMail } from "#utils/partnerListingMail.js";
import { getMedia } from "#utils/whatsappAdminChat.js";
import { uploadToS3, deleteFromS3 } from "#utils/imageUpload.js";
import { derivePropertyKind } from "#utils/propertyListing.js";

const now = "DATE_ADD(UTC_TIMESTAMP(),INTERVAL 330 MINUTE)";
const national = (phone) => phone.replace(/^91(?=[6-9]\d{9}$)/, "");
export const nonceHash = (value) =>
  createHash("sha256").update(value).digest("hex");
export function accessLink(registered) {
  const url = new URL(
    "/login",
    process.env.WHATSAPP_PARTNER_URL || "https://partners.reparv.in"
  );
  if (url.protocol !== "https:" || url.username || url.password)
    throw Error("Invalid partner site");
  if (!registered) url.searchParams.set("mode", "signup");
  return url.href;
}
export async function teamEnquiry(conn, phone, chatId, customer) {
  const [record] = await conn.query(
    "INSERT INTO enquirers (customer,contact,source,message,created_at,updated_at) VALUES (?,?,'WhatsApp',?," +
      now +
      "," +
      now +
      ")",
    [
      String(customer || "WhatsApp customer").slice(0, 50),
      national(phone),
      "Customer requested a callback from the Reparv team. See WhatsApp inbox message #" +
        chatId,
    ]
  );
  await conn.query(
    "UPDATE whatsapp_admin_chat SET enquirersid=? WHERE id=? AND phone_e164=?",
    [record.insertId, chatId, phone]
  );
  return record.insertId;
}

export async function uploadPhotos(ids) {
  const urls = [];
  try {
    // Keep album order, limit memory use, and finish both uploads before cleanup.
    for (let i = 0; i < ids.length; i += 2) {
      const batch = await Promise.allSettled(
        ids.slice(i, i + 2).map(async (id) => {
          const { data } = await getMedia(id);
          if (data.length > 5 * 1024 * 1024) throw Error("Image too large");
          const image = sharp(data, { limitInputPixels: 40000000 });
          const meta = await image.metadata();
          if (!["jpeg", "png", "webp"].includes(meta.format))
            throw Error("Invalid photo");
          const buffer = await image
            .rotate()
            .resize({
              width: 1800,
              height: 1800,
              fit: "inside",
              withoutEnlargement: true,
            })
            .webp({ quality: 84 })
            .toBuffer();
          return uploadToS3({
            originalname: randomUUID() + ".webp",
            buffer,
            mimetype: "image/webp",
          });
        })
      );
      for (const result of batch)
        if (result.status === "fulfilled") urls.push(result.value);
      const failure = batch.find((r) => r.status === "rejected");
      if (failure) throw failure.reason;
    }
    return urls;
  } catch (err) {
    await discardUploads(urls);
    throw err;
  }
}
export async function discardUploads(urls) {
  await Promise.allSettled(urls.map((url) => deleteFromS3(url)));
}
async function draft(conn, id, contact, partnerId, a) {
  const category =
    (a.deal === "Rent" ? "Rental" : "Resale") +
    (a.type === "Apartment" ? "Flat" : a.type);
  const amount = a.price.replaceAll(",", "");
  const title = a.type + " in " + a.city + " · WA " + id;
  const [row] = await conn.query(
    "INSERT INTO properties (projectpartnerid,propertyCategory,listingType,propertyKind,propertyName,city,address,pincode,propertyDescription,contact,totalSalesPrice,totalOfferPrice,frontView,approve,seoSlug,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'Draft',?," +
      now +
      "," +
      now +
      ")",
    [
      partnerId,
      category,
      a.deal,
      derivePropertyKind(category),
      title,
      a.city,
      a.address,
      a.pincode ?? null,
      a.features,
      contact,
      amount,
      amount,
      JSON.stringify(a.photos),
      "reparv-wa-" + id,
    ]
  );
  await conn.query(
    "UPDATE whatsapp_listing_requests SET details=JSON_SET(details,'$.partnerId',?,'$.propertyId',?,'$.signupPending',false) WHERE id=?",
    [partnerId, row.insertId, id]
  );
  return row.insertId;
}
export async function saveSubmission(conn, phone, chatId, answers, urls) {
  const contact = national(phone);
  const supported = /^91[6-9]\d{9}$/.test(phone);
  const [accounts] = await conn.query(
    "SELECT id,status,email FROM projectpartner WHERE contact=? LIMIT 2 FOR UPDATE",
    [contact]
  );
  const owner =
    supported && accounts.length === 1 && accounts[0].status === "Active"
      ? accounts[0]
      : null;
  const a = {
    ...answers,
    photos: urls,
    signupPending: supported && !accounts.length,
  };
  const nonce = a.signupPending ? randomUUID() : null;
  if (nonce) a.signupNonceHash = nonceHash(nonce);
  const [result] = await conn.query(
    "INSERT INTO whatsapp_listing_requests (phone,confirmation_chat_id,details) VALUES (?,?,?)",
    [phone, chatId, JSON.stringify(a)]
  );
  const id = result.insertId;
  if (!owner && (accounts.length || !supported)) return { id, review: true };
  const propertyId = owner ? await draft(conn, id, contact, owner.id, a) : null;
  const link = owner
    ? accessLink(true)
    : accessLink(false) + "&listing=" + id + "#" + nonce;
  const email = owner ? owner.email : a.email;
  return { id, email, propertyId, link };
}

// Called inside the registration transaction after Google and phone verification.
export async function claimListing(conn, partnerId, contact, identity) {
  const [[row]] = await conn.query(
    "SELECT details FROM whatsapp_listing_requests WHERE id=? AND phone=? AND created_at>CURRENT_TIMESTAMP-INTERVAL 30 DAY FOR UPDATE",
    [identity.id, "91" + contact]
  );
  if (!matchesListing(row?.details, identity))
    throw Error("Listing unavailable");
  return draft(conn, identity.id, contact, partnerId, row.details);
}

export function matchesListing(details, identity) {
  return !!(
    details?.compact &&
    details.signupPending === true &&
    !details.propertyId &&
    details.signupNonceHash &&
    details.signupNonceHash === identity.hash &&
    details.email?.trim().toLowerCase() === identity.email
  );
}

// Claim only after Reparv's existing signup OTP has verified the same phone.
export async function attachSignupDrafts(contact, partnerId, dbPool = db) {
  if (!/^[6-9]\d{9}$/.test(contact)) return;
  const conn = await dbPool.getConnection();
  try {
    await conn.beginTransaction();
    const [[owner]] = await conn.query(
      "SELECT id FROM projectpartner WHERE id=? AND contact=? AND status='Active' FOR UPDATE",
      [partnerId, contact]
    );
    if (!owner) throw Error("Account mismatch");
    const [rows] = await conn.query(
      "SELECT id,details FROM whatsapp_listing_requests WHERE phone=? AND created_at>CURRENT_TIMESTAMP-INTERVAL 30 DAY FOR UPDATE",
      ["91" + contact]
    );
    for (const { id, details } of rows)
      if (
        details?.compact &&
        !details.signupNonceHash &&
        details.signupPending === true &&
        !details.propertyId
      )
        await draft(conn, id, contact, owner.id, details);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

export async function sendAccess({ email, link, propertyId }) {
  if (!email || !/^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i.test(email)) return false;
  const transport = nodemailer.createTransport({
    [partnerListingMail]: true,
    host: process.env.EMAIL_HOST,
    port: 587,
    secure: false,
    requireTLS: true,
    connectionTimeout: 8000,
    socketTimeout: 10000,
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
  });
  await transport.sendMail({
    from: process.env.EMAIL_USER,
    to: email,
    subject: "Your Reparv property draft",
    text:
      (propertyId
        ? "Sign in to your Reparv Project Partner account to review your property draft."
        : "Register as a Project Partner within 30 days using Google with this email and verify your WhatsApp number by OTP. Your private property draft will be created after registration.") +
      "\n\n" +
      link +
      "\n\nIf you did not request this, you can ignore this email.",
  });
  return true;
}
