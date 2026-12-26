import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import axios from "axios";
import db from "#db/promise";
import {
  sendAuthOtpTemplate,
  sendPartnerAppLinkTemplate,
  notifyEnquiryAssignment,
  getMedia,
  normalizePhoneE164,
} from "#utils/whatsappAdminChat.js";
import {
  receiveWebhook,
  verifyWebhook,
  extractIncomingMessages,
} from "../src/portals/webhooks/controllers/whatsappChatWebhookController.js";
import {
  sendMessage,
  getMessages,
  listConversations,
  markSeen,
} from "../src/portals/admin/controllers/whatsappChatController.js";

const phone = "919999999999";
const response = () => ({
  code: 200,
  status(n) {
    this.code = n;
    return this;
  },
  json(data) {
    this.data = data;
  },
  send(data) {
    this.data = data;
  },
  sendStatus(n) {
    this.code = n;
  },
});
const event = (value) => ({
  object: "whatsapp_business_account",
  entry: [
    {
      changes: [
        {
          field: "messages",
          value: { metadata: { phone_number_id: "123" }, ...value },
        },
      ],
    },
  ],
});
const signed = (body) => {
  const rawBody = Buffer.from(JSON.stringify(body));
  return {
    body,
    rawBody,
    headers: {
      "x-hub-signature-256":
        "sha256=" +
        crypto
          .createHmac("sha256", "test-secret")
          .update(rawBody)
          .digest("hex"),
    },
  };
};
process.env.WHATSAPP_APP_SECRET = "test-secret";
process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = "test-verify";
process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
process.env.WHATSAPP_ACCESS_TOKEN = "fake-token";
const incoming = event({
  contacts: [{ wa_id: phone, profile: { name: "Test" } }],
  messages: [
    {
      type: "image",
      image: { id: "456", caption: "Site photo" },
      from: phone,
      id: "wamid.test",
      timestamp: String(Math.floor(Date.now() / 1000)),
    },
  ],
});

test("verification, sender isolation and media extraction", async () => {
  const res = response();
  verifyWebhook(
    {
      query: {
        "hub.mode": "subscribe",
        "hub.verify_token": "test-verify",
        "hub.challenge": "test",
      },
    },
    res
  );
  assert.equal(res.data, "test");
  await receiveWebhook(
    { ...signed(incoming), rawBody: Buffer.from("tampered") },
    res
  );
  assert.equal(res.code, 401);
  assert.equal(
    extractIncomingMessages(
      event({ metadata: { phone_number_id: "other" }, messages: [{}] })
    ).length,
    0
  );
  const [msg] = extractIncomingMessages(incoming);
  assert.equal(msg.mediaId, "456");
  assert.equal(msg.name, "Test");
  assert.equal(msg.body, "[image] Site photo");
});
test("unsigned callbacks fail closed and failed storage requests a retry", async (t) => {
  const res = response();
  await receiveWebhook({ headers: {}, body: incoming }, res);
  assert.equal(res.code, 401);
  t.mock.method(db, "query", async () => [[]]);
  t.mock.method(db, "getConnection", async () => {
    throw new Error("database offline");
  });
  await receiveWebhook(signed(incoming), res);
  assert.equal(res.code, 503);
});
test("closed windows, missing consent and OTP templates cannot be sent via admin", async (t) => {
  t.mock.method(db, "query", async () => [[]]);
  const post = t.mock.method(axios, "post", async () => {
    throw Error("must not send");
  });
  for (const [body, status] of [
    [{ phone, text: "test" }, 409],
    [{ phone, template: "partner_app_link", firstName: "Test" }, 400],
    [
      { phone, template: "auth_template", consent: true, firstName: "123456" },
      400,
    ],
  ]) {
    const res = response();
    await sendMessage({ body }, res);
    assert.equal(res.code, status);
  }
  assert.equal(post.mock.callCount(), 0);
  assert.equal(normalizePhoneE164("99999 99999"), phone);
  assert.equal(normalizePhoneE164("wrong"), null);
});
test("media download rejects untrusted origins before forwarding authorization", async (t) => {
  const get = t.mock.method(axios, "get", async () => ({
    data: { url: "https://example.org/file" },
  }));
  await assert.rejects(getMedia("456"), /Unexpected media host/);
  assert.equal(get.mock.callCount(), 1);
});
test("OTP and automated sends log once without storing verification codes", async (t) => {
  const writes = [];
  t.mock.method(db, "query", async () => [[]]);
  t.mock.method(db, "getConnection", async () => ({
    beginTransaction() {},
    query(sql, values) {
      writes.push(values);
      return [{ insertId: 1 }];
    },
    commit() {},
    release() {},
  }));
  const post = t.mock.method(axios, "post", async () => ({
    data: { messages: [{ id: "wamid.fake" }] },
  }));
  await sendAuthOtpTemplate({ toDigits: phone, otp: "584712" });
  await sendPartnerAppLinkTemplate({ toDigits: phone, firstName: "Test" });
  await notifyEnquiryAssignment(phone, "Test");
  assert.equal(post.mock.callCount(), 3);
  assert.equal(writes.length, 6);
  assert.ok(!JSON.stringify(writes).includes("584712"));
  assert.equal(writes[5][2], "reparv_enquiry_assigned");
});
test(
  "isolated MySQL inbox lifecycle",
  { skip: process.env.WA_TEST_MYSQL !== "true" },
  async (t) => {
    const conn = await db.getConnection();
    t.after(async () => {
      conn.destroy();
      await db.end();
    });
    for (const table of [
      "whatsapp_admin_chat",
      "whatsapp_message_meta",
      "whatsapp_agent_threads",
      "whatsapp_agent_jobs",
      "whatsapp_listing_requests",
      "whatsapp_flow_events",
      "properties",
      "enquirers",
      "projectpartner",
    ]) {
      await conn.query(
        "CREATE TEMPORARY TABLE test_" + table + " LIKE " + table
      );
    }
    const query = (sql, args) => {
      if (
        sql.startsWith("SELECT id,status,email FROM projectpartner") ||
        sql.startsWith("SELECT id FROM projectpartner") ||
        sql.startsWith("INSERT INTO properties ") ||
        sql.startsWith("INSERT INTO enquirers ")
      )
        return conn.query(
          sql.replace(/\b(properties|enquirers|projectpartner)\b/, "test_$1"),
          args
        );
      if (sql.includes("FROM enquirers") || sql.includes("FROM projectpartner"))
        return Promise.resolve([[]]);
      if (/^SELECT (GET_LOCK|RELEASE_LOCK)/.test(sql))
        return Promise.resolve([[{ acquired: 1 }]]);
      assert.match(
        sql,
        /whatsapp_(admin_chat|message_meta|agent_threads|agent_jobs|listing_requests|flow_events)/
      );
      return conn.query(
        sql
          .replaceAll(
            "whatsapp_listing_requests",
            "test_whatsapp_listing_requests"
          )
          .replaceAll("whatsapp_flow_events", "test_whatsapp_flow_events")
          .replaceAll("whatsapp_agent_", "test_whatsapp_agent_")
          .replaceAll("whatsapp_admin_chat", "test_whatsapp_admin_chat")
          .replaceAll("whatsapp_message_meta", "test_whatsapp_message_meta"),
        args
      );
    };
    t.mock.method(db, "query", query);
    t.mock.method(db, "getConnection", async () => ({
      query,
      beginTransaction: () => conn.beginTransaction(),
      commit: () => conn.commit(),
      rollback: () => conn.rollback(),
      release() {},
    }));
    t.mock.method(axios, "post", async () => ({
      data: { messages: [{ id: "wamid.out" }] },
    }));
    const res = response();
    for (let i = 0; i < 2; i++) {
      await receiveWebhook(signed(incoming), res);
      assert.equal(res.code, 200);
    }
    await getMessages({ query: { phone } }, res);
    assert.equal(res.data.messages.length, 1);
    assert.equal(res.data.canReply, true);
    await markSeen({ body: { phone, through: res.data.messages[0].id } }, res);
    assert.equal(res.code, 204);
    await sendMessage({ body: { phone, text: "Test reply" } }, res);
    assert.equal(res.data.wa_message_id, "wamid.out");
    for (const status of [
      "sent",
      "failed",
      "delivered",
      "read",
      "sent",
      "failed",
    ]) {
      await receiveWebhook(
        signed(
          event({
            statuses: [
              {
                id: "wamid.out",
                timestamp: "100",
                status,
                errors: status === "failed" ? [{ code: 131047 }] : [],
              },
            ],
          })
        ),
        res
      );
      assert.equal(res.code, 200);
    }
    await getMessages({ query: { phone } }, res);
    assert.equal(res.data.messages[1].delivery, "read");
    assert.equal(res.data.messages[1].failure_code, null);
    const { setMode, settings } = await import("../src/ai/whatsappSettings.js");
    const { processJob } = await import("../src/ai/whatsappWorker.js");
    const jobs = async () =>
      (await query("SELECT * FROM whatsapp_agent_jobs"))[0];
    assert.equal((await jobs()).length, 0);
    await setMode("*", "automatic", "auto");
    await receiveWebhook(signed(incoming), res);
    assert.equal((await jobs()).length, 0);
    const handoff = event({
      messages: [
        {
          from: phone,
          type: "text",
          id: "wamid.handoff",
          text: { body: "human" },
          timestamp: String(Math.floor(Date.now() / 1000)),
        },
      ],
    });
    for (let i = 0; i < 2; i++) await receiveWebhook(signed(handoff), res);
    assert.equal((await jobs()).length, 1);
    const job = (await jobs())[0];
    await processJob(job);
    await processJob(job);
    assert.equal((await jobs())[0].state, "done");
    assert.equal((await settings(phone)).effective, "manual");
    assert.equal(axios.post.mock.callCount(), 2);

    // A new signed customer message in an explicitly enabled thread must
    // reach the model and produce exactly one logged outbound reply.
    await setMode(phone, "automatic", "customer");
    const { getOpenAI } = await import("../src/ai/agent.js");
    process.env.OPENAI_API_KEY = "fixture";
    const model = t.mock.method(getOpenAI().responses, "create", async () => ({
      output: [],
      output_text: "Are you buying or renting in Pune?",
    }));
    axios.post.mock.mockImplementation(async () => ({
      data: { messages: [{ id: "wamid.reaper" }] },
    }));
    const enquiry = event({
      messages: [
        {
          from: phone,
          type: "text",
          id: "wamid.pune",
          text: { body: "Looking for property in Pune" },
          timestamp: String(Math.floor(Date.now() / 1000)),
        },
      ],
    });
    await receiveWebhook(signed(enquiry), res);
    await receiveWebhook(signed(enquiry), res);
    const pending = (await jobs()).filter((j) => j.state === "waiting");
    assert.equal(pending.length, 1);
    await processJob(pending[0]);
    assert.equal(model.mock.callCount(), 1);
    assert.equal(axios.post.mock.callCount(), 3);
    await getMessages({ query: { phone } }, res);
    assert.equal(res.data.messages.at(-1).source, "Reaper");
    assert.equal(
      res.data.messages.at(-1).body,
      "Are you buying or renting in Pune?"
    );
    let n = 0;
    axios.post.mock.mockImplementation(async () => ({
      data: { messages: [{ id: "wamid.menu.out." + n }] },
    }));
    const { S3Client } = await import("@aws-sdk/client-s3");
    const { default: mailer } = await import("nodemailer");
    const { default: sharp } = await import("sharp");
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    t.mock.method(axios, "get", async (url) => ({
      data: url.includes("graph.facebook.com")
        ? { url: "https://lookaside.fbsbx.com/fixture" }
        : png,
    }));
    t.mock.method(S3Client.prototype, "send", async () => ({}));
    t.mock.method(mailer, "createTransport", () => ({
      sendMail: async () => ({}),
    }));
    process.env.WHATSAPP_LISTING_FLOW_ID = "134";
    async function incomingStep(payload) {
      const msg = event({
        messages: [
          {
            from: phone,
            id: "wamid.menu." + ++n,
            timestamp: String(Math.floor(Date.now() / 1000)),
            ...payload,
          },
        ],
      });
      await receiveWebhook(signed(msg), res);
      await receiveWebhook(signed(msg), res);
      const waiting = (await jobs()).filter((j) => j.state === "waiting");
      assert.equal(waiting.length, 1);
      await processJob(waiting[0]);
      assert.equal(
        (await jobs()).find((j) => j.chat_id === waiting[0].chat_id).state,
        "done"
      );
      return axios.post.mock.calls.at(-1).arguments[1];
    }
    const click = (title) =>
      incomingStep({
        type: "interactive",
        interactive: { button_reply: { title } },
      });
    const menu = await incomingStep({ type: "text", text: { body: "Hi" } });
    assert.deepEqual(
      menu.interactive.action.buttons.map((b) => b.reply.title),
      ["List your property", "Find property", "Talk to our team"]
    );
    const launch = await click("List your property");
    const form = {
      flow_token: launch.interactive.action.parameters.flow_token,
      deal: "Sell",
      type: "Plot",
      city: "Pune",
      address: "Baner Road",
      pincode: "411045",
      price: "4500000",
      features: "Corner plot",
      photos: [{ id: "123" }],
      email: "fixture@example.com",
    };
    const review = await incomingStep({
      type: "interactive",
      interactive: { nfm_reply: { response_json: JSON.stringify(form) } },
    });
    assert.match(review.interactive.body.text, /45,00,000/);
    const signup = await click("Save draft");
    assert.match(signup.text.body, /signup/);
    await getMessages({ query: { phone } }, res);
    assert.equal(res.data.listings.length, 1);
    assert.equal(res.data.listings[0].signupPending, true);
    const { attachSignupDrafts, claimListing, saveSubmission } = await import(
      "../src/ai/whatsappDrafts.js"
    );
    await conn.query(
      "INSERT INTO test_projectpartner (id,contact,fullname,status,loginstatus,created_at,updated_at) VALUES (77,'9999999999','Fixture','Active','Active',NOW(),NOW())"
    );
    await attachSignupDrafts("9999999999", 77);
    assert.equal(
      (await conn.query("SELECT * FROM test_properties"))[0].length,
      0
    );
    const link = new URL(signup.text.body.match(/https:\/\/\S+/)[0]);
    const { listingIdentity } = await import(
      "../src/portals/frontend/services/listingSignup.js"
    );
    process.env.WEB_GOOGLE_LOGIN_CLIENT_ID = "fixture";
    const identity = await listingIdentity(
      { listing: link.searchParams.get("listing"), credential: "fixture" },
      async () => ({
        sub: "fixture",
        email_verified: true,
        email: form.email,
        nonce: link.hash.slice(1),
      })
    );
    assert.equal(identity.contact, "9999999999");
    await assert.rejects(claimListing({ query }, 77, "9888888888", identity));
    await claimListing({ query }, 77, identity.contact, identity);
    await assert.rejects(
      claimListing({ query }, 77, identity.contact, identity)
    );
    assert.equal(
      (await conn.query("SELECT * FROM test_properties"))[0].length,
      1
    );
    await saveSubmission({ query }, phone, 3333, { ...form, compact: true }, [
      "https://example.org/a.webp",
    ]);
    const [drafts] = await conn.query(
      "SELECT projectpartnerid,approve,pincode FROM test_properties"
    );
    assert.equal(drafts.length, 2);
    assert.ok(drafts.every((row) => String(row.pincode) === form.pincode));
    assert.ok(
      drafts.every((d) => d.projectpartnerid === 77 && d.approve === "Draft")
    );
    const minimal = await click("List your property");
    const shortForm = {
      ...form,
      flow_token: minimal.interactive.action.parameters.flow_token,
      features: undefined,
      photos: undefined,
    };
    const check = await incomingStep({
      type: "interactive",
      interactive: { nfm_reply: { response_json: JSON.stringify(shortForm) } },
    });
    assert.match(check.interactive.body.text, /Photos can be added later/);
    await click("Save draft");
    const [[saved]] = await conn.query(
      "SELECT frontView,propertyDescription,approve,pincode FROM test_properties ORDER BY propertyid DESC LIMIT 1"
    );
    assert.equal(saved.approve, "Draft");
    assert.equal(String(saved.pincode), form.pincode);
    assert.deepEqual(JSON.parse(saved.frontView), []);
    assert.equal(saved.propertyDescription, "");
    const [beforeHandoff] = await conn.query(
      "SELECT enquirersid FROM test_enquirers"
    );
    assert.equal(beforeHandoff.length, 1); // earlier typed "human"
    await click("Talk to our team");
    const [leads] = await conn.query(
      "SELECT contact,source FROM test_enquirers"
    );
    assert.equal(leads.length, beforeHandoff.length + 1);
    assert.equal(leads[0].source, "WhatsApp");
    assert.equal((await settings(phone)).effective, "manual");
    assert.equal(model.mock.callCount(), 1);
  }
);

test("WhatsApp rejection falls back to a single SMS with the same OTP", async (t) => {
  const { sendLoginCode } = await import("#utils/otpDelivery.js");
  process.env.OTP_VIA_WHATSAPP = "1";
  const calls = [];
  t.mock.method(axios, "post", async (url, data) => {
    calls.push(url);
    if (url.includes("graph.facebook.com"))
      throw new Error("simulated network outage");
    assert.match(new URLSearchParams(data).get("msg"), /874512/);
    return { data: { Status: "Success" } };
  });
  assert.equal((await sendLoginCode("9999999999", "874512")).channel, "sms");
  assert.equal(calls.length, 2);
});

test("attachment replies validate file bytes, upload first and save the returned media ID", async (t) => {
  const writes = [];
  t.mock.method(db, "query", async (sql) =>
    sql.includes("SELECT 1") ? [[{ open: true }]] : [[]]
  );
  t.mock.method(db, "getConnection", async () => ({
    beginTransaction() {},
    query(sql, values) {
      writes.push(values);
      return [{ insertId: 1 }];
    },
    commit() {},
    release() {},
  }));
  const post = t.mock.method(axios, "post", async (url) =>
    url.endsWith("/media")
      ? { data: { id: "456" } }
      : { data: { messages: [{ id: "wamid.doc" }] } }
  );
  const res = response();
  const req = {
    body: { phone, text: "Brochure" },
    file: { mimetype: "application/pdf", buffer: Buffer.from("invalid") },
  };
  await sendMessage(req, res);
  assert.equal(res.code, 400);
  assert.equal(post.mock.callCount(), 0);
  req.file.buffer = Buffer.from("%PDF-1.7");
  const ok = response();
  await sendMessage(req, ok);
  assert.equal(ok.data.wa_message_id, "wamid.doc");
  assert.equal(post.mock.calls[1].arguments[1].document.id, "456");
  assert.equal(writes[1][3], "456");
});

test("draft capture only accepts the first verified sender during its session", async (t) => {
  const { watch } = await import("../src/ai/scripts/captureWhatsAppFlow.js");
  const ids = [];
  let active = false;
  let now = 1;
  const stop = watch(
    process,
    () => active,
    10,
    (id) => ids.push(id),
    () => now
  );
  t.after(stop);
  const good = event({});
  good.entry[0].id = "987654321";
  const other = event({ metadata: { phone_number_id: "other" } });
  other.entry[0].id = "123456789";
  await receiveWebhook(signed(good), response());
  active = true;
  await receiveWebhook(signed(other), response());
  await receiveWebhook({ headers: {}, body: good }, response());
  now = 11;
  await receiveWebhook(signed(good), response());
  assert.deepEqual(ids, []);
  now = 5;
  await receiveWebhook(signed(good), response());
  await receiveWebhook(signed(good), response());
  assert.deepEqual(ids, ["987654321"]);
});
