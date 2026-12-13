import { sign } from "node:crypto";
import { z } from "zod";
import { canonical, githubId, hash, id, instant, LineError, requireThat, sha256 } from "./core.js";

// Leave room for platform framing. Each request still authenticates as the
// original operator or observer. No bearer URL grants access to staged bytes.
export const partBytes = 3 * 1024 * 1024;
export const limits = { commands: 8 * 1024 * 1024, results: 32 * 1024 * 1024, artifact: 64 * 1024 * 1024 };
const partSchema = z.strictObject({
  index: z.int().min(0).max(21),
  total: z.int().gt(partBytes).max(limits.artifact),
  fingerprint: hash,
});
const authorization = z.strictObject({
  actor: githubId,
  policy: hash,
  at: instant,
  nonce: id,
  signature: z.string().length(88),
});
export type Part = z.infer<typeof partSchema>;
export type Authorization = z.infer<typeof authorization>;
export const encodeHeader = (v: unknown) => Buffer.from(canonical(v)).toString("base64url");
export function parseJSON(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new LineError("invalid-json", 400);
  }
}
export function parsePart(header: string) {
  return partSchema.parse(parseJSON(Buffer.from(header, "base64url")));
}
export function parseAuthorization(header: string) {
  return authorization.parse(parseJSON(Buffer.from(header, "base64url")));
}

export function proof(
  part: Part,
  bytes: Buffer,
  { actor, at, nonce, policy }: Omit<Authorization, "signature">,
) {
  return { action: "command-part", actor, at, nonce, policy, part, bytes: sha256(bytes) };
}
export function authorizePart(
  part: Part,
  bytes: Buffer,
  message: Omit<Authorization, "signature">,
  key: string,
) {
  const { actor, at, nonce, policy } = message;
  return encodeHeader({
    actor,
    at,
    nonce,
    policy,
    signature: sign(null, Buffer.from(canonical(proof(part, bytes, message))), key).toString("base64"),
  });
}

export async function sendParts(
  body: Buffer,
  limit: number,
  send: (part: Part, bytes: Buffer) => Promise<Response>,
) {
  requireThat(body.length > partBytes && body.length <= limit, "payload-too-large", 413);
  const fingerprint = sha256(body);
  for (let start = 0; start < body.length; start += partBytes) {
    const index = start / partBytes;
    const result = await send(
      { index, total: body.length, fingerprint },
      body.subarray(start, start + partBytes),
    );
    if (!result.ok || start + partBytes >= body.length) return result;
    const ack = z.strictObject({ acceptedPart: z.int(), fingerprint: hash }).parse(await result.json());
    requireThat(
      ack.acceptedPart === index && ack.fingerprint === fingerprint,
      "unexpected-upload-receipt",
      409,
    );
  }
  throw new LineError("empty-transfer");
}
