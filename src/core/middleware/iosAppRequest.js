import crypto from "crypto";

/**
 * The App Store build of the partner app is free (no plan checks). It identifies
 * itself with two headers; the key must match IOS_APP_CLIENT_KEY on the server.
 * Note: the key ships inside the app, so this is a soft gate, not a secret.
 */
export function isTrustedIOSAppRequest(req) {
  // Browsers use the normal plan even on an iPhone or iPad.
  if (req.get("origin") || req.get("sec-fetch-mode")) return false;
  const expected = process.env.IOS_APP_CLIENT_KEY;
  if (!expected) return false;
  if (req.get("x-reparv-client") !== "ios") return false;
  const got = Buffer.from(req.get("x-reparv-client-key") || "");
  const want = Buffer.from(expected);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
