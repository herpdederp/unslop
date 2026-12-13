import { requireThat, sha256 } from "../core.js";
import { partBytes, type Part } from "../transport.js";
import type { Journal } from "./store.js";

export async function expireParts(j: Journal, now: number) {
  await j.db.query("DELETE FROM unslop.upload_parts WHERE expires_at <= $1", [now]);
}

// Call under the same product lock as the final authenticated operation.
// Keep at most one in-flight payload per actor or registered writer/operation.
export async function receivePart(
  j: Journal,
  scope: string,
  part: Part,
  bytes: Buffer,
  max: number,
  now: number,
  expires: number,
) {
  const { index, total, fingerprint } = part;
  const remaining = total - index * partBytes;
  requireThat(
    total <= max && remaining > 0 && bytes.length === Math.min(remaining, partBytes) && now < expires,
    "invalid-transfer",
    400,
  );
  await expireParts(j, now);
  const { rows } = await j.db.query(
    "SELECT position,total,fingerprint,encode(sha256(body),'hex') AS hash FROM unslop.upload_parts WHERE scope=$1 ORDER BY position",
    [scope],
  );
  requireThat(
    index <= rows.length &&
      rows.every((r, i) => r.position === i && r.total === total && r.fingerprint === fingerprint),
    "transfer-conflict",
    409,
  );
  if (rows[index]) requireThat(rows[index]!.hash === sha256(bytes), "part-conflict", 409);
  else
    await j.db.query(
      "INSERT INTO unslop.upload_parts(scope,position,total,fingerprint,body,expires_at) VALUES ($1,$2,$3,$4,$5,$6)",
      [scope, index, total, fingerprint, bytes, expires],
    );
  if (remaining > partBytes) return { acceptedPart: index, fingerprint };
  const result = await j.db.query("SELECT body FROM unslop.upload_parts WHERE scope=$1 ORDER BY position", [
    scope,
  ]);
  const body = Buffer.concat(
    result.rows.map((r) => {
      requireThat(r.body instanceof Uint8Array, "missing-part", 409);
      return r.body;
    }),
  );
  requireThat(body.length === total && sha256(body) === fingerprint, "transfer-integrity", 409);
  await j.db.query("DELETE FROM unslop.upload_parts WHERE scope=$1", [scope]);
  return body;
}
