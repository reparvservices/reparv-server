import db from "#db/promise";
import { verifyGoogleToken } from "#utils/googleAuth.js";
import { nonceHash, matchesListing } from "../../../ai/whatsappDrafts.js";

export async function listingIdentity(
  { listing, credential },
  verify = verifyGoogleToken,
  pool = db
) {
  if (
    !process.env.WEB_GOOGLE_LOGIN_CLIENT_ID ||
    !/^[1-9]\d{0,15}$/.test(String(listing)) ||
    typeof credential !== "string" ||
    !credential ||
    credential.length > 8192
  )
    return null;
  const payload = await verify(credential).catch(() => null);
  if (
    !payload?.sub ||
    payload.email_verified !== true ||
    !payload.email ||
    typeof payload.nonce !== "string" ||
    !payload.nonce
  )
    return null;
  return pendingListing(listing, payload, payload.nonce, pool);
}

export async function pendingListing(listing, payload, linkNonce, pool = db) {
  if (
    !/^[1-9]\d{0,15}$/.test(String(listing)) ||
    typeof linkNonce !== "string" ||
    !linkNonce
  )
    return null;
  const identity = {
    id: String(listing),
    hash: nonceHash(linkNonce),
    email: payload.email.trim().toLowerCase(),
    firstName: payload.given_name || "",
    lastName: payload.family_name || "",
  };
  const [[row]] = await pool.query(
    "SELECT phone,details FROM whatsapp_listing_requests WHERE id=? AND created_at>CURRENT_TIMESTAMP-INTERVAL 30 DAY",
    [identity.id]
  );
  if (
    !matchesListing(row?.details, identity) ||
    !/^91[6-9]\d{9}$/.test(row.phone)
  )
    return null;
  return { ...identity, contact: row.phone.slice(2) };
}
