import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import mysql from "mysql2/promise";
import {
  partnerLookup,
  partnerMobile,
} from "../src/portals/projectPartner/services/partnerIdentity.js";

test("partner mobile formats identify the same Indian number", () => {
  for (const value of [
    "9999999999",
    "09999999999",
    "+91 99999-99999",
    919999999999,
  ])
    assert.equal(partnerMobile(value), "9999999999");
  for (const value of ["abc9999999999", "9999", "1234567890", null])
    assert.equal(partnerMobile(value), null);
});

test(
  "MySQL reserves each project partner email and mobile across concurrent writes and legacy duplicates",
  { skip: process.env.IDENTITY_TEST_MYSQL !== "true" },
  async (t) => {
    assert.equal(process.env.DB_HOST, "127.0.0.1");
    assert.equal(process.env.DB_NAME, "reparv_local");
    assert.equal(process.env.DB_PORT, "3307");
    const db = mysql.createPool({
      host: "127.0.0.1",
      socketPath: process.env.IDENTITY_TEST_SOCKET,
      port: 3307,
      database: "reparv_local",
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
    });
    // MySQL does not support triggers on temporary tables. Use fresh isolated names.
    const prefix = "qa_" + randomBytes(8).toString("hex") + "_";
    const query = (sql, params) =>
      db.query(
        sql.replace(/\bprojectpartner/g, prefix + "projectpartner"),
        params
      );
    t.after(async () => {
      try {
        await query(
          "DROP TABLE IF EXISTS projectpartner, projectpartner_identity"
        );
      } finally {
        await db.end();
      }
    });
    await query(
      "CREATE TABLE projectpartner(id INT PRIMARY KEY AUTO_INCREMENT,email VARCHAR(255),contact VARCHAR(10) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
    );
    const insert = (email, contact) =>
      query("INSERT INTO projectpartner(email,contact) VALUES(?,?)", [
        email,
        contact,
      ]);
    await insert("QA@example.org", "9999999999");
    await insert(" qa@example.org ", "9999999999");
    const sql = readFileSync(
      new URL(
        "../migrations/2026-12-25_project_partner_identity.sql",
        import.meta.url
      ),
      "utf8"
    ).replace(/^--.*$/gm, "");
    const [init, triggers] = sql.split("DELIMITER $$");
    for (const statement of [
      ...init.split(";"),
      ...triggers.split("DELIMITER ;")[0].split("$$"),
    ])
      if (statement.trim()) await query(statement);
    const [legacy] = await query(partnerLookup);
    assert.deepEqual(
      legacy.map((r) => r.shared_identity),
      [1, 1]
    );
    const duplicate = { code: "ER_DUP_ENTRY" };
    await assert.rejects(insert("qa@example.org", "8888888888"), duplicate);
    await query("DELETE FROM projectpartner WHERE id=1");
    await assert.rejects(insert("other@example.org", "9999999999"), duplicate);
    await query(
      "UPDATE projectpartner SET email='updated@example.org',contact='7777777777' WHERE id=2"
    );
    await insert("qa@example.org", "9999999999");
    await assert.rejects(
      query("UPDATE projectpartner SET email=' QA@EXAMPLE.ORG ' WHERE id=2"),
      duplicate
    );
    await assert.rejects(
      query("UPDATE projectpartner SET contact='9999999999' WHERE id=2"),
      duplicate
    );
    for (const attempts of [
      () => [
        insert("race@example.org", "8111111111"),
        insert("RACE@example.org", "8222222222"),
      ],
      () => [
        insert("one@example.org", "8333333333"),
        insert("two@example.org", "8333333333"),
      ],
    ]) {
      const results = await Promise.allSettled(attempts());
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(
        results.find((r) => r.status === "rejected").reason.code,
        "ER_DUP_ENTRY"
      );
    }
  }
);

test("password login and recovery reject shared accounts before writing or mailing", async (t) => {
  const { default: db } = await import("#db");
  const { default: router } = await import(
    "../src/portals/projectPartner/routes/loginRoutes.js"
  );
  const { default: bcrypt } = await import("bcryptjs");
  process.env.JWT_SECRET = "test";
  const row = {
    id: 1,
    email: "test@example.org",
    loginstatus: "Active",
    password: await bcrypt.hash("test-pass", 4),
    shared_identity: 1,
  };
  const lookup = t.mock.method(db, "query", (sql, params, cb) => {
    assert.ok(sql.startsWith(partnerLookup));
    cb(null, [row]);
  });
  const call = async (path) => {
    const handler = router.stack
      .find((s) => s.route.path === path)
      .route.stack.at(-1).handle;
    const res = {
      code: 200,
      status(code) {
        this.code = code;
        return this;
      },
      cookie() {},
      json(body) {
        this.body = body;
        return this;
      },
    };
    await handler(
      {
        body: {
          emailOrUsername: " Test@example.org ",
          email: row.email,
          password: "test-pass",
        },
        session: {},
      },
      res
    );
    return res;
  };
  assert.equal((await call("/login")).code, 409);
  assert.equal((await call("/login/forgot-password")).code, 409);
  assert.equal(lookup.mock.callCount(), 2);
  row.shared_identity = 0;
  assert.equal((await call("/login")).body.user.id, 1);
});

test(
  "partner writes serialize on separate connections without database triggers",
  { skip: process.env.GOOGLE_TEST_MYSQL !== "true" },
  async (t) => {
    assert.equal(process.env.DB_HOST, "127.0.0.1");
    assert.equal(process.env.DB_NAME, "reparv_local");
    assert.equal(process.env.DB_PORT, "3307");
    const { withPartnerIdentity } = await import(
      "../src/portals/projectPartner/services/identityWrite.js"
    );
    const db = mysql.createPool({
      host: "127.0.0.1",
      port: 3307,
      database: "reparv_local",
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      connectionLimit: 3,
    });
    const name = "qa_join_" + randomBytes(8).toString("hex");
    await db.query("CREATE TABLE " + name + " LIKE projectpartner");
    t.after(async () => {
      try {
        await db.query("DROP TABLE " + name);
      } finally {
        await db.end();
      }
    });
    const pool = {
      async getConnection() {
        const c = await db.getConnection();
        return {
          query: (sql, params) =>
            c.query(sql.replace(/\bprojectpartner\b/g, name), params),
          beginTransaction: () => c.beginTransaction(),
          commit: () => c.commit(),
          rollback: () => c.rollback(),
          release: () => c.release(),
          destroy: () => c.destroy(),
        };
      },
    };
    const register = (email, contact) =>
      withPartnerIdentity(
        { email, contact },
        async (c) => {
          const [r] = await c.query(
            "INSERT INTO projectpartner (fullname,email,contact,referral,password,created_at,updated_at) VALUES (?,?,?,?,?,NOW(),NOW())",
            ["QA", email, contact, randomBytes(6).toString("hex"), "fixture"]
          );
          return r.insertId;
        },
        pool
      );
    const edit = (id, email) =>
      withPartnerIdentity(
        { id, email },
        (c) =>
          c.query("UPDATE projectpartner SET email=? WHERE id=?", [email, id]),
        pool
      );
    const race = async (attempts) => {
      const results = await Promise.allSettled(attempts);
      assert.equal(
        results.filter((r) => r.status === "fulfilled").length,
        1,
        JSON.stringify(results)
      );
      assert.equal(
        results.find((r) => r.status === "rejected").reason.code,
        "ER_DUP_ENTRY"
      );
      return results.find((r) => r.status === "fulfilled").value;
    };
    const first = await race([
      register("a@example.org", "9111111111"),
      register(" A@EXAMPLE.ORG ", "9222222222"),
    ]);
    const second = await race([
      register("b@example.org", "9333333333"),
      register("c@example.org", "9333333333"),
    ]);
    await edit(first, "a@example.org");
    await assert.rejects(edit(second, "A@example.org"), {
      code: "ER_DUP_ENTRY",
    });
    await race([
      edit(first, "shared@example.org"),
      edit(second, "shared@example.org"),
    ]);
    assert.equal((await db.query("SELECT COUNT(*) n FROM " + name))[0][0].n, 2);
    assert.equal(
      (
        await db.query(
          "SELECT IS_FREE_LOCK(CONCAT('reparv:partners:', LEFT(DATABASE(), 48))) free_lock"
        )
      )[0][0].free_lock,
      1
    );
  }
);

test("territory v2 profile edits stay on the signed-in territory partner", async (t) => {
  const { default: db } = await import("#db");
  const { v2EditProfile } = await import(
    "../src/portals/territoryPartner/controllers/profileController.js"
  );
  const statements = [];
  t.mock.method(db, "query", (sql, args, cb) => {
    statements.push({ sql, args });
    cb(null, [{ userimage: null, coverImage: null }]);
  });
  const result = await new Promise((resolve, reject) => {
    const req = {
      territoryUser: { id: 7 },
      body: {
        id: 8,
        fullname: "Example",
        username: "qa",
        contact: "9999999999",
        email: "qa@example.org",
        role: "Property expert",
      },
    };
    const res = {
      status(code) {
        this.code = code;
        return this;
      },
      json() {
        resolve(this.code);
      },
    };
    v2EditProfile(req, res).catch(reject);
  });
  assert.equal(result, 200);
  assert.equal(statements.length, 2);
  assert.match(statements[0].sql, /FROM territorypartner WHERE id/);
  assert.match(statements[1].sql, /UPDATE territorypartner SET/);
  assert.match(statements[1].sql, /displayRole =/);
  for (const { sql, args } of statements) {
    assert.doesNotMatch(sql, /\bprojectpartner\b/i);
    assert.equal(args.at(-1), 7);
  }
});
