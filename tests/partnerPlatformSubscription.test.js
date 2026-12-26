import { test } from "node:test";
import assert from "node:assert/strict";
import db from "#db/promise";
import { requireActivePartnerSubscription } from "../src/core/middleware/requireActivePartnerSubscription.js";

const ios = { "x-reparv-client": "ios", "x-reparv-client-key": "test-key" };

test("only the native iOS client gets free access to protected partner actions", async (t) => {
  const previous = process.env.IOS_APP_CLIENT_KEY;
  process.env.IOS_APP_CLIENT_KEY = "test-key";
  t.after(() => {
    if (previous === undefined) delete process.env.IOS_APP_CLIENT_KEY;
    else process.env.IOS_APP_CLIENT_KEY = previous;
  });
  let rows = [];
  t.mock.method(db, "query", async () => [rows]);
  async function check(headers, path = "/projectpartner/property/add") {
    const req = {
      method: "POST", originalUrl: path, projectPartnerUser: { id: 1 },
      get: (name) => headers[name.toLowerCase()],
    };
    const res = { status: (status) => ({ json: ({ code }) => ({ status, code }) }) };
    return requireActivePartnerSubscription(req, res, () => "allowed");
  }
  const locked = { status: 402, code: "SUBSCRIPTION_REQUIRED" };
  const web = "/project-partner/properties/add";
  assert.equal(await check(ios), "allowed");
  assert.equal(await check(ios, web), "allowed"); // Native app also uses shared routes.
  assert.deepEqual(await check({ "x-reparv-client": "android" }), locked);
  assert.deepEqual(await check({ "user-agent": "Mobile Safari iPhone" }, web), locked);
  assert.deepEqual(await check({ ...ios, origin: "https://partners.reparv.in" }, web), locked);
  assert.deepEqual(await check({ ...ios, "sec-fetch-mode": "cors" }, web), locked);
  assert.deepEqual(await check({ ...ios, "x-reparv-client-key": "wrong" }), locked);
  rows = [{ status: "active", plan_type: "enterprise" }];
  assert.equal(await check({}), "allowed");
  assert.equal(await check({ origin: "https://partners.reparv.in" }, web), "allowed");
});
