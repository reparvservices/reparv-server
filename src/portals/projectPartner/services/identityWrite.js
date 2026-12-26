import db from "#db/promise";

// Serialize the final duplicate check and write across API workers on the same
// MySQL writer. This also works where RDS does not permit identity triggers.
// Keep network calls and file uploads outside the lock.
const lock = "CONCAT('reparv:partners:', LEFT(DATABASE(), 48))";

export async function withPartnerIdentity(
  { email, contact = null, id = null },
  write,
  pool = db
) {
  const conn = await pool.getConnection();
  let held = false;
  let reusable = true;
  try {
    const [[row]] = await conn.query(`SELECT GET_LOCK(${lock}, 5) AS acquired`);
    if (row.acquired !== 1)
      throw Object.assign(
        new Error("Partner registration busy. Please retry."),
        { code: "PARTNER_BUSY" }
      );
    held = true;
    await conn.beginTransaction();
    try {
      const [matches] = await conn.query(
        `SELECT id FROM projectpartner WHERE NOT (id <=> ?)
         AND (LOWER(TRIM(email)) = LOWER(TRIM(?)) OR TRIM(contact) = ?) LIMIT 1`,
        [id, email, contact]
      );
      if (matches.length)
        throw Object.assign(
          new Error("Email or mobile number already registered."),
          { code: "ER_DUP_ENTRY" }
        );
      const result = await write(conn);
      await conn.commit();
      return result;
    } catch (error) {
      try {
        await conn.rollback();
      } catch {
        reusable = false;
      }
      throw error;
    }
  } finally {
    if (held && reusable) {
      try {
        const [[row]] = await conn.query(
          `SELECT RELEASE_LOCK(${lock}) AS released`
        );
        reusable = row.released === 1;
      } catch {
        reusable = false;
      }
    }
    if (reusable) conn.release();
    else conn.destroy();
  }
}

// Callback adapter for controllers using the mysql2 callback API.
export function writePartnerIdentity(identity, sql, params, callback) {
  return withPartnerIdentity(identity, (conn) => conn.query(sql, params)).then(
    ([result]) => callback(null, result),
    (error) => callback(error)
  );
}
