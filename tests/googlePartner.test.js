import test from "node:test";
import assert from "node:assert/strict";
import { OAuth2Client } from "google-auth-library";
import axios from "axios";
import db from "#db/promise";
import {
  googleConfig,
  googlePartner,
} from "../src/portals/frontend/controllers/googlePartner.js";
import { getPartnerTrialStatus } from "../src/portals/subscription/services/subscriptionTrial.service.js";
import { saveSubmission } from "../src/ai/whatsappDrafts.js";

function response() {
  return {
    cookies: {},
    code: 200,
    set() {},
    cookie(key, value) {
      this.cookies[key] = value;
    },
    cleared: [],
    clearCookie(key) {
      this.cleared.push(key);
      delete this.cookies[key];
    },
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
}

function client(t) {
  Object.assign(process.env, {
    WEB_GOOGLE_LOGIN_CLIENT_ID: "test-client",
    JWT_SECRET: "unit-test",
    WHATSAPP_PHONE_NUMBER_ID: "123",
    WHATSAPP_ACCESS_TOKEN: "fixture",
    OTP_VIA_WHATSAPP: "1",
  });
  const config = response();
  googleConfig({}, config);
  const claims = {
    sub: "fixture-sub",
    email: "qa@example.com",
    given_name: "QA",
    family_name: "Local",
    email_verified: true,
    nonce: config.body.nonce,
  };
  t.mock.method(
    OAuth2Client.prototype,
    "verifyIdToken",
    async ({ idToken, audience }) => {
      assert.equal(audience, "test-client");
      if (idToken !== "test") throw Error();
      return { getPayload: () => claims };
    }
  );
  const call = async (body = {}) => {
    const res = response();
    await googlePartner(
      {
        body: { credential: "test", action: "profile", ...body },
        cookies: config.cookies,
        session: {},
        is: () => true,
      },
      res
    );
    return res;
  };
  return { call, claims, config };
}

test("Google login checks the audience, verified email and browser challenge before database access", async (t) => {
  const { call, claims } = client(t);
  const query = t.mock.method(db, "query", async () => [[]]);
  assert.equal((await call({ credential: "invalid" })).code, 401);
  claims.email_verified = false;
  assert.equal((await call()).code, 401);
  claims.email_verified = true;
  claims.nonce = "wrong";
  assert.equal((await call()).code, 401);
  assert.equal(query.mock.callCount(), 0);
});

test("two Google tabs share a cookie jar without invalidating each other", async (t) => {
  const { call, claims, config } = client(t);
  const first = config.body.nonce;
  const second = response();
  googleConfig({ cookies: config.cookies }, second);
  Object.assign(config.cookies, second.cookies);
  const row = {
    id: 77,
    google_sub: claims.sub,
    email: claims.email,
    contact: "9999999999",
    status: "Active",
    loginstatus: "Active",
  };
  t.mock.method(db, "query", async (sql) =>
    sql.includes("TRIM(contact)") ? [[]] : [[row]]
  );
  const done = await call();
  assert.equal(done.body.user.id, 77);
  assert.equal(done.cleared.length, 1);
  for (const key of done.cleared) delete config.cookies[key];
  assert.equal((await call()).code, 401);
  claims.nonce = second.body.nonce;
  assert.notEqual(first, claims.nonce);
  assert.equal((await call()).body.user.id, 77);
});

test("Google refuses ambiguous email or mobile even with an existing link", async (t) => {
  const { call, claims } = client(t);
  const row = {
    id: 77,
    google_sub: claims.sub,
    email: claims.email,
    contact: "9999999999",
    status: "Active",
    loginstatus: "Active",
  };
  let duplicateEmail = true;
  t.mock.method(db, "query", async (sql) =>
    sql.includes("TRIM(contact)")
      ? [[{ id: 88 }]]
      : [duplicateEmail ? [row, { ...row, id: 88 }] : [row]]
  );
  assert.equal((await call()).code, 409);
  duplicateEmail = false;
  assert.equal((await call()).code, 409);
});

test("a second tab cannot consume the first tab's verification code", async (t) => {
  const { call, claims, config } = client(t);
  const first = claims.nonce;
  const row = {
    id: 77,
    email: claims.email,
    contact: "9999999999",
    status: "Active",
    loginstatus: "Active",
  };
  t.mock.method(db, "query", async (sql) =>
    sql.includes("TRIM(contact)") ? [[]] : [[row]]
  );
  let code;
  t.mock.method(axios, "post", async (url, body) => {
    code = body.template.components[0].parameters[0].text;
    return { data: { messages: [{ id: "mock-tab" }] } };
  });
  assert.equal(
    (await call({ phone: row.contact, action: "send" })).body.sent,
    true
  );
  assert.match(code, /^\d{6}$/);
  const second = response();
  googleConfig({ cookies: config.cookies }, second);
  Object.assign(config.cookies, second.cookies);
  claims.nonce = second.body.nonce;
  const complete = { phone: row.contact, action: "complete", otp: code };
  assert.equal((await call(complete)).code, 401);
  claims.nonce = first;
  t.mock.method(db, "getConnection", async () => ({
    async beginTransaction() {},
    async commit() {},
    release() {},
    async query() {
      return [[row]];
    },
  }));
  assert.equal((await call(complete)).body.user.id, row.id);
});

test("Existing partner needs phone proof to link Google, then signs in by subject", async (t) => {
  const { call } = client(t);
  const row = {
    id: 55,
    email: "qa@example.com",
    contact: "9999999999",
    status: "Active",
    loginstatus: "Active",
  };
  t.mock.method(db, "query", async (sql) =>
    sql.includes("TRIM(contact)") ? [[]] : [[row]]
  );
  assert.equal((await call()).body.existing, true);
  assert.equal((await call({ action: "send", phone: "9888888888" })).code, 409);
  assert.equal(
    (await call({ action: "complete", phone: row.contact, otp: "111111" }))
      .code,
    401
  );
  row.google_sub = "other";
  assert.equal((await call()).code, 409);
  row.google_sub = "fixture-sub";
  row.loginstatus = "Inactive";
  assert.equal((await call()).code, 409);
  row.loginstatus = "Active";
  const result = await call();
  assert.equal(result.body.user.id, row.id);
  assert.equal(result.body.user.role, "Project Partner");
  assert.equal(result.cookies.projectPartnerToken, result.body.token);
  assert.ok(result.body.token);
});

test(
  "Only verified WhatsApp listing signup creates a draft and activates a project trial exactly once",
  { skip: process.env.GOOGLE_TEST_MYSQL !== "true" },
  async (t) => {
    assert.equal(process.env.DB_HOST, "127.0.0.1");
    assert.equal(process.env.DB_NAME, "reparv_local");
    const { call, claims, config } = client(t);
    const conn = await db.getConnection();
    t.after(async () => {
      conn.destroy();
      await db.end();
    });
    for (const name of [
      "subscription_plans",
      "user_subscriptions",
      "projectpartner",
      "projectpartner_google",
      "partner_join_leads",
      "partnerFollowup",
      "properties",
      "whatsapp_listing_requests",
      "whatsapp_partner_welcomes",
      "whatsapp_admin_chat",
      "whatsapp_message_meta",
      "enquirers",
    ]) {
      await conn.query("CREATE TEMPORARY TABLE qa_" + name + " LIKE " + name);
    }
    const query = (sql, params) =>
      conn.query(
        sql.replace(
          /\b(subscription_plans|user_subscriptions|projectpartner|projectpartner_google|partner_join_leads|partnerFollowup|properties|whatsapp_listing_requests|whatsapp_partner_welcomes|whatsapp_admin_chat|whatsapp_message_meta|enquirers)\b/g,
          "qa_$1"
        ),
        params
      );
    t.mock.method(db, "query", query);
    t.mock.method(db, "getConnection", async () => ({
      query,
      beginTransaction: () => conn.beginTransaction(),
      commit: () => conn.commit(),
      rollback: () => conn.rollback(),
      release() {},
    }));
    let code;
    t.mock.method(axios, "post", async (url, body) => {
      if (body.template.components?.length > 1)
        code = body.template.components[0].parameters[0].text;
      return { data: { messages: [{ id: "mock-" + Math.random() }] } };
    });
    const phone = "9999999999";
    const wa = await saveSubmission(
      { query },
      "91" + phone,
      1,
      {
        email: claims.email,
        compact: true,
        deal: "Sell",
        type: "Office",
        price: "50000",
        features: "",
        address: "QA Road",
        city: "Pune",
      },
      []
    );
    const args = {
      listing: String(wa.id),
      linkNonce: new URL(wa.link).hash.slice(1),
      phone,
    };
    assert.equal((await call({ ...args, linkNonce: "wrong" })).code, 401);
    assert.equal((await call(args)).body.phone, phone);
    assert.equal((await call({ ...args, action: "send" })).body.sent, true);
    assert.match(code, /^\d{6}$/);
    assert.equal(
      (await call({ ...args, action: "complete", otp: "000000" })).code,
      401
    );
    await query(`INSERT INTO subscription_plans (role,plan_name,duration,price,plan_type,status)
      VALUES ('project','Enterprise',365,0,'enterprise','Active'),
             ('project','Inactive trial',30,0,'trial','Inactive'),
             ('sales','Sales trial',7,0,'trial','Active')`);
    // No eligible plan. The same listing must still be claimable after rollback.
    assert.equal(
      (await call({ ...args, action: "complete", otp: code })).code,
      503
    );
    for (const table of [
      "projectpartner",
      "properties",
      "user_subscriptions",
      "projectpartner_google",
    ]) {
      assert.deepEqual((await query("SELECT * FROM " + table))[0], []);
    }
    const [plan] =
      await query(`INSERT INTO subscription_plans (role,plan_name,duration,price,plan_type,status)
      VALUES ('project','Free Trial',21,0,'trial','Active')`);
    googleConfig({}, config);
    claims.nonce = config.body.nonce;
    assert.equal((await call({ ...args, action: "send" })).body.sent, true);
    const result = await call({ ...args, action: "complete", otp: code });
    assert.equal(result.code, 200);
    assert.ok(result.body.accountCreated);
    assert.ok(result.body.propertyId);
    assert.ok(result.cookies.projectPartnerToken);
    assert.equal((await call(args)).code, 401);
    googleConfig({}, config);
    claims.nonce = config.body.nonce;
    assert.equal((await call()).body.user.id, result.body.user.id);
    const status = await getPartnerTrialStatus({
      userId: result.body.user.id,
      role: "project",
    });
    assert.equal(status.trialUsed, true);
    assert.equal(status.trialActive, true);

    googleConfig({}, config);
    Object.assign(claims, {
      nonce: config.body.nonce,
      sub: "ordinary",
      email: "ordinary@example.com",
    });
    const ordinary = { phone: "9888888888" };
    assert.equal((await call({ ...ordinary, action: "send" })).body.sent, true);
    assert.ok(
      (await call({ ...ordinary, action: "complete", otp: code })).body
        .accountCreated
    );
    const [trials] = await query(`SELECT user_id, role, plan_id, status,
      DATEDIFF(end_date,start_date) AS days, final_amount+0 AS amount,
      razorpay_subscription_id, next_billing_date FROM user_subscriptions`);
    assert.deepEqual(trials, [
      {
        user_id: result.body.user.id,
        role: "project",
        plan_id: plan.insertId,
        status: "active",
        days: 21,
        amount: 0,
        razorpay_subscription_id: null,
        next_billing_date: null,
      },
    ]);
    const [rows] = await query(
      "SELECT projectpartnerid,approve FROM properties"
    );
    assert.deepEqual(rows, [
      { projectpartnerid: result.body.user.id, approve: "Draft" },
    ]);
    await new Promise((r) => setTimeout(r, 100));
  }
);
