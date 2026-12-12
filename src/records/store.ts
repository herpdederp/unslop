import { Pool, type PoolClient } from "pg";
import { canonical, digest, requireThat, sha256 } from "../core.js";
import type { Role } from "../policy.js";
import type { Accepted, Execution, Receipt, Records } from "./contract.js";

export interface Connection {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
export interface EventRow<T> {
  seq: number;
  event: string;
  at: number;
  data: T;
  previous: string;
  digest: string;
}
export class Journal {
  constructor(readonly db: Connection) {}
  async delivery(id: string, payloadHash: string) {
    const { rows } = await this.db.query(
      "INSERT INTO unslop.deliveries(delivery,payload_hash) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING delivery",
      [id, payloadHash],
    );
    if (rows.length) return true;
    const seen = await this.db.query("SELECT payload_hash FROM unslop.deliveries WHERE delivery=$1", [id]);
    requireThat(seen.rows[0]?.payload_hash === payloadHash, "delivery-conflict", 409);
    return false;
  }
  async streams(prefix: string) {
    const { rows } = await this.db.query(
      "SELECT DISTINCT stream FROM unslop.journal WHERE starts_with(stream,$1) ORDER BY stream",
      [prefix],
    );
    return rows.map((row) => String(row.stream));
  }
  async history<T>(stream: string, last = false): Promise<EventRow<T>[]> {
    const { rows } = await this.db.query(
      "SELECT seq,event,happened_at,data,previous,digest FROM unslop.journal WHERE stream=$1 ORDER BY seq " +
        (last ? "DESC LIMIT 1" : "ASC"),
      [stream],
    );
    let previous = "";
    return rows.map((r, i) => {
      const base = {
        seq: Number(r.seq),
        event: String(r.event),
        at: Number(r.happened_at),
        data: r.data as T,
        previous: String(r.previous),
      };
      requireThat(
        (last || (base.previous === previous && base.seq === i + 1)) &&
          digest({ stream, ...base }) === r.digest,
        "invalid-history",
      );
      previous = r.digest;
      return { ...base, digest: previous };
    });
  }
  async latest<T>(stream: string) {
    return (await this.history<T>(stream, true))[0]?.data;
  }
  async save(stream: string, event: string, data: unknown, at = Date.now()) {
    const last = (await this.history(stream, true))[0];
    const record = { seq: (last?.seq ?? 0) + 1, event, at, data, previous: last?.digest ?? "" };
    const h = digest({ stream, ...record });
    await this.db.query(
      "INSERT INTO unslop.journal(stream,seq,event,happened_at,data,previous,digest) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)",
      [stream, record.seq, event, at, canonical(data), record.previous, h],
    );
    return h;
  }
  async register(e: Execution, role: Role) {
    const assignment = e[role];
    requireThat(assignment?.plan && assignment.writer, "unclaimed");
    await this.db.query(
      "INSERT INTO unslop.registration(execution,role,plan_digest,producer,challenge_ref,checks,expires_at) VALUES ($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7)",
      [
        e.id,
        role,
        digest(assignment.plan),
        canonical(assignment.writer),
        assignment.challengeHash,
        canonical(assignment.checks),
        e.expires,
      ],
    );
  }
  async records(execution: string): Promise<Records> {
    const { rows } = await this.db.query(
      `SELECT b.role,b.receipt,
      jsonb_agg(r.observed ORDER BY r.position) AS checks,
      EXISTS(SELECT FROM unslop.conflicts WHERE execution=$1) AS conflict
      FROM unslop.batches b JOIN unslop.results r USING(execution,role)
      WHERE b.execution=$1 GROUP BY b.role,b.receipt`,
      [execution],
    );
    const records: Records = {};
    for (const row of rows) {
      requireThat(row.role === "build" || row.role === "verify", "unknown-producer");
      records[row.role] = { receipt: row.receipt, checks: row.checks } as Accepted;
      if (row.conflict) records.conflict = true;
    }
    return records;
  }
  async artifact(execution: string, hash: string) {
    const { rows } = await this.db.query(
      "SELECT body FROM unslop.artifacts WHERE execution=$1 AND digest=$2",
      [execution, hash],
    );
    const bytes = rows[0]?.body;
    requireThat(bytes instanceof Uint8Array && sha256(bytes) === hash, "missing-immutable-artifact", 409);
    return Buffer.from(bytes);
  }
}
export async function storeArtifact(db: Connection, e: Execution, bytes: Buffer) {
  requireThat(e.build.writer, "unclaimed-build");
  const { rows } = await db.query("SELECT unslop.store_artifact($1,$2::jsonb,$3,$4::bytea) AS digest", [
    e.id,
    canonical(e.build.writer),
    e.build.challengeHash,
    bytes,
  ]);
  requireThat(rows[0]?.digest === sha256(bytes), "artifact-corrupt");
  return sha256(bytes);
}
export async function ingest(db: Connection, record: Accepted): Promise<Receipt | { conflict: true }> {
  const { rows } = await db.query("SELECT unslop.append_batch($1::jsonb,$2::jsonb) AS result", [
    canonical(record.receipt),
    canonical(record.checks),
  ]);
  return rows[0]!.result as Receipt | { conflict: true };
}
export class Database {
  readonly controller: Pool;
  readonly writer: Pool;
  constructor(controller: string, ingestion: string) {
    this.controller = new Pool({ connectionString: controller, max: 6, connectionTimeoutMillis: 5000 });
    this.writer = new Pool({ connectionString: ingestion, max: 4, connectionTimeoutMillis: 5000 });
  }
  async checkRoles() {
    for (const [pool, ingestRole] of [
      [this.controller, false],
      [this.writer, true],
    ] as const) {
      const { rows } = await pool.query(`SELECT
        has_function_privilege('unslop.append_batch(jsonb,jsonb)','EXECUTE') AS append,
        has_table_privilege('unslop.results','INSERT,UPDATE,DELETE,TRUNCATE') AS mutate,
        has_table_privilege('unslop.results','SELECT') AS verdict,
        has_table_privilege('unslop.journal','INSERT') AS control,
        has_table_privilege('unslop.journal','UPDATE,DELETE,TRUNCATE') AS edit`);
      const rights = rows[0];
      requireThat(
        rights.append === ingestRole &&
          !rights.mutate &&
          !rights.edit &&
          rights.verdict !== ingestRole &&
          rights.control !== ingestRole,
        "unsafe-database-role",
      );
    }
  }
  // One product, one serialization point. Keep the check/merge and ledger writes in this section.
  async locked<T>(fn: (journal: Journal) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.controller.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(187612,49)");
      const result = await fn(new Journal(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async end() {
    await Promise.all([this.controller.end(), this.writer.end()]);
  }
}
