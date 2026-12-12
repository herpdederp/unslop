import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { Database, Journal } from "../src/records/store.js";
import type { Store } from "../src/service/records.js";

export async function testDatabase(external = false) {
  if (external && process.env.UNSLOP_TEST_CONTROL && process.env.UNSLOP_TEST_INGEST) {
    const db = new Database(process.env.UNSLOP_TEST_CONTROL, process.env.UNSLOP_TEST_INGEST);
    await db.checkRoles();
    const info = await db.controller.query("select current_database() as name");
    if (info.rows[0].name !== "unslop_disposable_test") throw new Error("needs-disposable-database");
    return { store: db, j: new Journal(db.controller), close: () => db.end(), real: true };
  }
  const db = new PGlite();
  await db.exec(readFileSync("db/001_line.sql", "utf8"));
  const j = new Journal(db);
  const store: Store = { writer: db, locked: (fn) => fn(j) };
  return { store, j, close: () => db.close(), real: false };
}
