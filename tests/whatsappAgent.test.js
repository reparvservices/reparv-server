import test from "node:test";
import assert from "node:assert/strict";
import db from "#db/promise";
import axios from "axios";
import { compose, proposal, validTime } from "../src/ai/whatsapp.js";
import { settings, identifyPartner } from "../src/ai/whatsappSettings.js";
import { command, current, recordRequest } from "../src/ai/whatsappWorker.js";
import { notifyPartnerRegistered } from "#utils/whatsappAdminChat.js";

const phone = "919999999999";
test("manual fallback, global default and per-chat takeover invalidate previously queued messages", async () => {
  let rows = [];
  const conn = { query: async () => [rows] };
  assert.equal((await settings(phone, conn)).effective, "manual");
  rows.push({ phone: "*", mode: "automatic", revision: 2 });
  const job = { revision: 0, global_revision: 2 };
  assert.ok(current(job, await settings(phone, conn)));
  rows[0].revision++;
  assert.ok(!current(job, await settings(phone, conn)));
  rows.push({ phone, mode: "manual", revision: 1 });
  assert.equal((await settings(phone, conn)).effective, "manual");
});
test("active partner match includes Indian national number, defaults to customer on no match", async (t) => {
  const lookup = t.mock.method(db, "query", async () => [
    [{ kind: "project" }],
  ]);
  assert.equal(await identifyPartner(phone), "project");
  assert.ok(lookup.mock.calls[0].arguments[1][0].includes("9999999999"));
  lookup.mock.mockImplementation(async () => [[]]);
  assert.equal(await identifyPartner(phone), undefined);
});
test("partner uses live plans, only approved read tools and no web CRM writes", async (t) => {
  t.mock.method(db, "query", async () => [
    [{ plan_name: "Fixture", price: 100 }],
  ]);
  const client = {
    responses: {
      create: async (request) => {
        assert.match(request.instructions, /Fixture/);
        assert.equal(request.store, false);
        assert.ok(!request.tools.some((t) => t.name === "createLead"));
        return {
          output: [
            { type: "function_call", name: "createLead", arguments: "{}" },
          ],
        };
      },
    },
  };
  await assert.rejects(
    () => compose({ history: [], role: "project", client }),
    /Unsupported tool/
  );
});
test("explicit confirmation requires active proposal and valid future time", () => {
  assert.equal(command("confirm", null), "expired");
  assert.equal(command("CONFIRM", {}), "confirm");
  assert.equal(command("yes", {}), "chat");
  assert.equal(command("STOP", {}), "stop");
  assert.equal(command("human", null), "human");
  assert.equal(command("रद्द", {}), "cancel");
  assert.equal(validTime("2035-02-30 14:00"), false);
  assert.equal(validTime("2000-01-01 09:00"), false);
  const args = { kind: "visit", name: "Test", when: "2099-02-20 11:00" };
  assert.equal(proposal(args, null), null);
  const result = proposal(args, {
    propertyId: 12,
    projectName: "Example",
    city: "Pune",
  });
  assert.match(result.text, /CONFIRM/);
  assert.match(result.text, /Example/);
  assert.equal(result.pending.id, 12);
});
test("confirmed CRM enquiry uses sender number and rechecks active inventory", async () => {
  const query = async (sql) =>
    sql.startsWith("SELECT") ? [[{ city: "Pune" }]] : [{ insertId: 22 }];
  const calls = [];
  const conn = {
    query: (sql, args) => {
      calls.push([sql, args]);
      return query(sql);
    },
  };
  const request = {
    id: 1,
    project: "Example",
    name: "Test",
    phone: "wrong",
    expires: Date.now() + 60000,
    when: "2099-02-20 11:00",
  };
  assert.equal(await recordRequest(conn, phone, request), 22);
  assert.equal(calls[1][1][4], "9999999999");
  assert.match(calls[2][0], /propertyfollowup/);
  await assert.rejects(
    () => recordRequest({ query: async () => [[]] }, phone, request),
    /Unavailable/
  );
});
test("one approved welcome per new partner record", async (t) => {
  process.env.WHATSAPP_ACCESS_TOKEN = "fake";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
  let claimed = false;
  t.mock.method(db, "query", async (sql) => {
    if (sql.startsWith("SELECT fullname"))
      return [[{ fullname: "Test Name", contact: "9999999999" }]];
    if (sql.startsWith("INSERT IGNORE")) {
      const affectedRows = claimed ? 0 : 1;
      claimed = true;
      return [{ affectedRows }];
    }
    return [[]];
  });
  t.mock.method(db, "getConnection", async () => ({
    beginTransaction() {},
    query: async () => [{}],
    commit() {},
    release() {},
  }));
  const post = t.mock.method(axios, "post", async () => ({
    data: { messages: [{ id: "fake" }] },
  }));
  assert.equal(await notifyPartnerRegistered("project", 2), true);
  assert.equal(await notifyPartnerRegistered("project", 2), false);
  assert.equal(post.mock.callCount(), 1);
  assert.equal(post.mock.calls[0].arguments[1].template.name, "reparv_welcome");
});
