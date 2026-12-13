import assert from "node:assert/strict";
import { schemaSQL } from "../src/records/schema.js";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { Client } from "pg";
import { digest } from "../src/core.js";
import { ingest, Journal, storeArtifact, type Connection } from "../src/records/store.js";
import { complete } from "./fixtures.js";

test("T9.database · restricted append function, atomic check sets, receipt replay, immutable history", async () => {
  const script = schemaSQL();
  const pg = process.env.UNSLOP_TEST_DATABASE
    ? new Client({ connectionString: process.env.UNSLOP_TEST_DATABASE })
    : undefined;
  const embedded = pg ? undefined : new PGlite();
  if (pg) await pg.connect();
  const db: Connection = pg ?? embedded!;
  try {
    if (embedded) await embedded.exec(script);
    else {
      assert.equal(
        (await db.query("select current_database() AS name")).rows[0]!.name,
        "unslop_disposable_test",
      );
      await db.query(script);
    }
    const { e, build, verify, records } = await complete();
    const journal = new Journal(db);
    await db.query("SET ROLE unslop_control");
    assert.equal(await journal.delivery("xxx", digest("ok")), true);
    assert.equal(await journal.delivery("xxx", digest("ok")), false);
    await assert.rejects(journal.delivery("xxx", digest("diff")), /delivery-conflict/);
    await journal.save(e.id, "reserved", { id: e.id, plan: e.build.plan });
    await journal.save(e.id, "claimed", e);
    assert.equal((await journal.history(e.id)).length, 2);
    assert.equal(digest(await journal.latest(e.id)), digest(e));
    await journal.register(e, "build");
    await journal.register(e, "verify");
    await assert.rejects(ingest(db, build.result), /permission denied/);
    await assert.rejects(db.query("UPDATE unslop.results SET position=3"), /permission denied/);
    await assert.rejects(db.query("DELETE FROM unslop.journal"), /permission denied/);
    await db.query("SET ROLE unslop_ingest");
    const bytes = Buffer.from("fixture-artifact");
    const artifact = await storeArtifact(db, e, bytes);
    assert.equal(await storeArtifact(db, e, bytes), artifact);
    await assert.rejects(storeArtifact(db, e, Buffer.from("changed")), /immutable/);
    await assert.rejects(journal.artifact(e.id, artifact), /permission denied/);
    await assert.rejects(db.query("SELECT * FROM unslop.journal"), /permission denied/);
    await assert.rejects(db.query("INSERT INTO unslop.results DEFAULT VALUES"), /permission denied/);
    await assert.rejects(
      ingest(db, { ...build.result, checks: build.result.checks.slice(1) }),
      /set differs/,
    );
    assert.deepEqual(await ingest(db, build.result), build.result.receipt);
    assert.deepEqual(await ingest(db, verify!.result), verify!.result.receipt);
    assert.deepEqual(await ingest(db, build.result), build.result.receipt);
    const replay = structuredClone(build.result);
    replay.receipt.batch = digest("changed");
    assert.deepEqual(await ingest(db, replay), { conflict: true });
    await db.query("SET ROLE unslop_control");
    assert.deepEqual(await journal.artifact(e.id, artifact), bytes);
    assert.deepEqual(JSON.parse(JSON.stringify(await journal.records(e.id))), {
      ...JSON.parse(JSON.stringify(records)),
      conflict: true,
    });
    await db.query("RESET ROLE");
    const tables = await db.query(
      "SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace='unslop'::regnamespace AND relkind='r'",
    );
    assert.equal(tables.rows.length, 8);
    assert.ok(tables.rows.every((row) => row.relrowsecurity));
    await db.query("CREATE ROLE accidental_reader NOLOGIN");
    await db.query("GRANT USAGE ON SCHEMA unslop TO accidental_reader");
    await db.query("GRANT SELECT,INSERT ON ALL TABLES IN SCHEMA unslop TO accidental_reader");
    await db.query("SET ROLE accidental_reader");
    assert.equal((await db.query("SELECT * FROM unslop.journal")).rows.length, 0);
    assert.equal((await db.query("SELECT * FROM unslop.artifacts")).rows.length, 0);
    await assert.rejects(journal.delivery("blocked", digest("invalid")), /row-level security/);
  } finally {
    if (embedded) await embedded.close();
    if (pg) await pg.end();
  }
});
