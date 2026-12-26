import test from "node:test";
import assert from "node:assert/strict";
import { listingIdentity } from "../src/portals/frontend/services/listingSignup.js";
import { saveSubmission, claimListing } from "../src/ai/whatsappDrafts.js";

test("WhatsApp registration binds verified Google email, link and phone to a pending submission", async () => {
  process.env.WEB_GOOGLE_LOGIN_CLIENT_ID = "fixture";
  const phone = "919999999999";
  const email = "test@example.com";
  let details;
  const pool = {
    async query(sql, args) {
      if (sql.startsWith("SELECT id,status")) return [[]];
      if (sql.startsWith("INSERT INTO whatsapp_listing_requests")) {
        details = JSON.parse(args[2]);
        return [{ insertId: 42 }];
      }
      assert.match(sql, /^SELECT .* FROM whatsapp_listing_requests/);
      assert.match(sql, /INTERVAL 30 DAY/);
      return [
        args[0] === "42" && (!args[1] || args[1] === phone)
          ? [{ phone, details }]
          : [],
      ];
    },
  };
  const saved = await saveSubmission(
    pool,
    phone,
    1,
    { compact: true, email },
    []
  );
  assert.equal(saved.propertyId, null);
  const link = new URL(saved.link);
  const input = {
    listing: link.searchParams.get("listing"),
    credential: "fixture",
  };
  const claims = {
    email,
    email_verified: true,
    sub: "123",
    nonce: link.hash.slice(1),
  };
  const check = (changes) =>
    listingIdentity(input, async () => ({ ...claims, ...changes }), pool);
  const identity = await check({});
  assert.equal(identity.contact, phone.slice(2));
  assert.equal(await check({ email_verified: false }), null);
  assert.equal(await check({ email: "other@example.com" }), null);
  assert.equal(await check({ nonce: "wrong" }), null);
  assert.equal(
    await listingIdentity(
      input,
      async () => {
        throw Error();
      },
      pool
    ),
    null
  );
  await assert.rejects(
    claimListing(pool, 7, "9888888888", identity),
    /unavailable/
  );
  details.signupPending = false;
  assert.equal(await check({}), null);
  await assert.rejects(
    claimListing(pool, 7, identity.contact, identity),
    /unavailable/
  );
});
