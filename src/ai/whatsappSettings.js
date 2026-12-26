import db from "#db/promise";
export const partners = {
  project: ["projectpartner", "id"],
  sales: ["salespersons", "salespersonsid"],
  territory: ["territorypartner", "id"],
};

export async function identifyPartner(phone) {
  const numbers = [phone, "+" + phone];
  if (/^91\d{10}$/.test(phone)) numbers.push(phone.slice(2));
  const [rows] = await db.query(
    Object.entries(partners)
      .map(
        ([role, [table]]) =>
          "SELECT '" +
          role +
          "' AS kind FROM " +
          table +
          " WHERE contact IN (?) AND status='Active'"
      )
      .join(" UNION ALL ") + " LIMIT 1",
    Object.keys(partners).map(() => numbers)
  );
  return rows[0]?.kind;
}

export async function settings(phone, conn = db, lock = false) {
  const [rows] = await conn.query(
    "SELECT * FROM whatsapp_agent_threads WHERE phone IN ('*',?)" +
      (lock ? " FOR UPDATE" : ""),
    [phone]
  );
  const global = rows.find((r) => r.phone === "*");
  const local = rows.find((r) => r.phone === phone);
  const mode = local?.mode || "inherit";
  const defaultMode = global?.mode || "manual";
  return {
    mode,
    defaultMode,
    effective: mode === "inherit" ? defaultMode : mode,
    audience: local?.audience || "auto",
    notice: local?.notice,
    revision: local?.revision || 0,
    globalRevision: mode === "inherit" ? global?.revision || 0 : 0,
    pending: local?.pending,
  };
}
export async function setMode(phone, mode, audience, notice = null, conn = db) {
  await conn.query(
    `INSERT INTO whatsapp_agent_threads (phone,mode,audience,revision,notice)
 VALUES (?,?,?,1,?) ON DUPLICATE KEY UPDATE mode=VALUES(mode),audience=VALUES(audience),revision=revision+1,pending=NULL,notice=VALUES(notice)`,
    [phone, mode, audience, notice]
  );
}
export async function publicSettings(phone) {
  const {
    effective,
    mode,
    defaultMode,
    audience,
    notice,
    pending,
    globalRevision,
  } = await settings(phone);
  const detected =
    phone !== "*" && audience === "auto" ? await identifyPartner(phone) : null;
  return {
    effective,
    mode,
    defaultMode,
    audience,
    notice,
    detected: detected ? detected + " partner" : "customer",
    listingStep:
      pending?.kind === "listing" &&
      pending.expires > Date.now() &&
      pending.globalRevision === globalRevision
        ? pending.step
        : null,
    awaiting:
      (pending?.kind !== "listing" || pending.step === "review") &&
      effective === "automatic" &&
      pending?.globalRevision === globalRevision &&
      pending.expires > Date.now(),
  };
}
