import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPartnerSubscriptionAccessActive } from "./subscriptionAccess.js";

// Local development reads the live catalogue but must never consume a real trial.
export function localTrialsEnabled() {
  return process.env.READ_ONLY_DB === "true" &&
    process.env.LOCAL_PARTNER_TRIALS === "true" &&
    process.env.NODE_ENV !== "production";
}

function trialPath(userId, role) {
  if (!["project", "sales", "territory"].includes(role) ||
      !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) return null;
  return join(".local-trials", role + "-" + Number(userId) + ".json");
}

export function readLocalTrial(userId, role) {
  if (!localTrialsEnabled()) return null;
  const path = trialPath(userId, role);
  if (!path) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

export function withLocalTrial(rows, userId, role) {
  if (!localTrialsEnabled() || rows.some(isPartnerSubscriptionAccessActive)) return rows;
  const trial = readLocalTrial(userId, role);
  return trial ? [...rows, trial] : rows;
}

export function saveLocalTrial(userId, role, plan, start, end) {
  const path = trialPath(userId, role);
  if (!localTrialsEnabled() || !path) throw new Error("Invalid local trial configuration");
  mkdirSync(".local-trials", { recursive: true, mode: 0o700 });
  const trial = {
    local_trial: true, id: -Number(plan.id), plan_id: plan.id,
    plan_name: plan.plan_name, plan_type: "trial", duration: plan.duration,
    status: "active", final_amount: 0, start_date: start, end_date: end,
    created_at: start, updated_at: start,
  };
  try {
    writeFileSync(path, JSON.stringify(trial), { flag: "wx", mode: 0o600 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    throw Object.assign(new Error("This account has already used its local trial."), { statusCode: 400 });
  }
}
