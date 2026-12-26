import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import db from "#db";
import pool from "#db/promise";
import { activatePartnerTrial, getPartnerTrialStatus } from "../src/portals/subscription/services/subscriptionTrial.service.js";
import { buildPartnerSubscriptionHandler } from "../src/portals/subscription/partner/getPartnerSubscription.controller.js";
import { requireActivePartnerSubscription } from "../src/core/middleware/requireActivePartnerSubscription.js";
import { withLocalTrial, readLocalTrial } from "../src/portals/subscription/utils/localTrials.js";

test("read-only trial persists locally, unlocks its plan and never writes to MySQL", async t => {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "reparv-trial-"));
  const env = { ...process.env };
  process.chdir(dir);
  t.after(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true });
    for (const key of ["NODE_ENV", "LOCAL_PARTNER_TRIALS", "READ_ONLY_DB"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  });
  Object.assign(process.env, { NODE_ENV: "test", LOCAL_PARTNER_TRIALS: "true", READ_ONLY_DB: "true" });
  const plan = { id: 2, plan_name: "Free Trial", plan_type: "trial", duration: 365, status: "Active", price: 0 };
  const partner = { role: "project", userId: 23, planId: 2 };
  t.mock.method(pool, "query", async sql => {
    assert.match(sql.trim(), /^SELECT/);
    if (sql.includes("FROM subscription_plans")) return [[plan]];
    if (sql.includes("FROM plan_feature_mapping")) return [[{ name: "CRM Access" }]];
    return [[]];
  });
  t.mock.method(db, "query", (sql, args, cb) => {
    assert.match(sql.trim(), /^SELECT/);
    cb(null, []);
  });
  const result = await activatePartnerTrial(partner);
  assert.equal(result.local_trial, true);
  assert.equal(result.subscription.plan_id, 2);
  assert.equal((await getPartnerTrialStatus(partner)).trialActive, true);
  await assert.rejects(activatePartnerTrial(partner), /already have/);
  const status = await new Promise(resolve => buildPartnerSubscriptionHandler("project")(
    { params: { userId: "23" } }, { json: resolve }));
  assert.equal(status.active, true);
  assert.equal(status.trial_used, true);
  assert.deepEqual(status.features, ["crm access"]);
  const req = { method: "POST", originalUrl: "/project-partner/customers/add",
    get: () => undefined, projectPartnerUser: { id: 23 } };
  assert.equal(await requireActivePartnerSubscription(req, {}, () => "allowed"), "allowed");
  assert.equal(readLocalTrial(23, "sales"), null);
  assert.equal(readLocalTrial(24, "project"), null);
  const paid = [{ status: "active", plan_type: "paid" }];
  assert.deepEqual(withLocalTrial(paid, 23, "project"), paid);
  process.env.NODE_ENV = "production";
  assert.equal(readLocalTrial(23, "project"), null);
  process.env.NODE_ENV = "development";
  process.env.READ_ONLY_DB = "false";
  assert.equal(readLocalTrial(23, "project"), null);
});
