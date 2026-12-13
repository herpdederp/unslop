import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { generateKeyPairSync } from "node:crypto";
import { canonical, digest, sha256 } from "../src/core.js";
import { measurementSchema } from "../src/policy.js";
import { expireParts, receivePart } from "../src/records/transfers.js";
import { commandTransfer } from "../src/service/command-transfer.js";
import { MeasurementLine } from "../src/service/measurement.js";
import { signCommand } from "../src/service/operations.js";
import { RecordService, stream } from "../src/service/records.js";
import { server } from "../src/service/server.js";
import { authorizePart, encodeHeader, limits, partBytes, sendParts, type Part } from "../src/transport.js";
import { testDatabase } from "./database.js";
import { complete, key } from "./fixtures.js";

test("T9.transfer · bind each part to the active observer and challenge, then verify and stream immutable bytes", async () => {
  const { store, j, close } = await testDatabase();
  const { e, build, verify, api } = await complete();
  assert.ok(verify);
  await j.save(stream(e.id), "claimed", { execution: e, status: "running" });
  await j.register(e, "build");
  await j.register(e, "verify");
  const records = new RecordService(store, api, key, "https://fixture.invalid", async (token) =>
    token === "build" ? build.claims : verify.claims,
  );
  const app = server({ records, command: async () => {}, webhook: async () => {} });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const endpoint =
    "http://127.0.0.1:" + (app.address() as AddressInfo).port + "/v1/executions/" + e.id + "/";
  const send = (
    path: string,
    part: Part,
    bytes: Buffer,
    challenge = build.body.challenge,
    role = "build",
  ) =>
    fetch(endpoint + path, {
      method: path === "artifact" ? "PUT" : "POST",
      body: Uint8Array.from(bytes),
      headers: {
        authorization: "Bearer " + role,
        "x-line-role": role,
        "x-line-challenge": challenge,
        "x-line-part": encodeHeader(part),
      },
    });
  const bytes = Buffer.alloc(2 * partBytes + 123, 63);
  bytes[0] = 0;
  const meta = { index: 0, total: bytes.length, fingerprint: sha256(bytes) };
  const first = bytes.subarray(0, partBytes);
  try {
    assert.equal((await send("artifact", meta, first, key)).status, 403);
    assert.equal((await send("artifact", { ...meta, index: 1 }, first)).status, 409);
    assert.equal((await send("artifact", meta, first)).status, 200);
    assert.equal((await send("artifact", meta, Buffer.alloc(partBytes))).status, 409);
    await assert.rejects(j.artifact(e.id, meta.fingerprint), /missing-immutable/);
    const response = await sendParts(bytes, limits.artifact, (part, body) => send("artifact", part, body));
    assert.deepEqual(await response.json(), { digest: meta.fingerprint });
    assert.deepEqual(await j.artifact(e.id, meta.fingerprint), bytes);
    build.body.checks.find((c) => c.check === "build")!.artifact = meta.fingerprint;
    build.body.checks[0]!.detail = { report: "X".repeat(partBytes + 2048) };
    const result = await sendParts(Buffer.from(canonical(build.body)), limits.results, (part, body) =>
      send("results", part, body),
    );
    assert.equal(result.status, 200);
    assert.equal((await j.records(e.id)).build?.receipt.batch, digest(build.body.checks));
    assert.equal((await j.db.query("SELECT scope FROM unslop.upload_parts")).rows.length, 0);
    // The real verifier plan is issued only after the build receipt.
    e.verify!.plan!.artifact = meta.fingerprint;
    await j.save(stream(e.id), "verify-claimed", { execution: e, status: "running" });
    const download = await fetch(endpoint + "artifact", {
      headers: { authorization: "Bearer verify", "x-line-challenge": verify.body.challenge },
    });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("transfer-encoding"), "chunked");
    assert.equal(sha256(Buffer.from(await download.arrayBuffer())), meta.fingerprint);
  } finally {
    await new Promise<void>((resolve) => app.close(() => resolve()));
    await close();
  }
});

test("T8/T9.command-transfer · verify signed parts before storage, expire abandoned data and reject replay", async () => {
  const { store, j, close } = await testDatabase();
  const pair = generateKeyPairSync("ed25519"),
    privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const profile = measurementSchema.parse({
    kind: "measurement",
    maintainer: "11",
    publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  });
  const line = new MeasurementLine(store, profile, key);
  await line.start();
  const execute = line.command.bind(line);
  const app = server({
    command: execute,
    commandPart: commandTransfer(store, execute),
    webhook: async () => {},
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const endpoint = "http://127.0.0.1:" + (app.address() as AddressInfo).port + "/v1/commands";
  const message = signCommand(profile.maintainer, line.approved, { action: "report" }, privateKey);
  // Whitespace makes a genuine, still-valid JSON command cross the provider's body limit.
  const bytes = Buffer.from(" ".repeat(5 * 1024 * 1024) + canonical(message));
  const part = { index: 0, total: bytes.length, fingerprint: sha256(bytes) };
  const send = (part: Part, body: Buffer, replace?: Buffer) =>
    fetch(endpoint, {
      method: "POST",
      headers: {
        "x-line-part": encodeHeader(part),
        "x-line-operator": authorizePart(part, body, message, privateKey),
      },
      body: Uint8Array.from(replace ?? body),
    });
  try {
    assert.equal((await send(part, bytes.subarray(0, partBytes), Buffer.alloc(partBytes))).status, 403);
    assert.equal((await j.db.query("SELECT scope FROM unslop.upload_parts")).rows.length, 0);
    await receivePart(j, "expired", part, bytes.subarray(0, partBytes), limits.commands, 100, 101);
    await expireParts(j, 101);
    assert.equal((await j.db.query("SELECT scope FROM unslop.upload_parts")).rows.length, 0);
    const res = await sendParts(bytes, limits.commands, send);
    assert.equal(res.status, 200);
    assert.equal((await j.streams("operator/")).length, 1);
    assert.equal((await sendParts(bytes, limits.commands, send)).status, 409);
    await assert.rejects(sendParts(bytes, partBytes, send), /payload-too-large/);
    await assert.rejects(
      sendParts(bytes, limits.commands, async () =>
        Response.json({ acceptedPart: 0, fingerprint: digest("wrong") }),
      ),
      /unexpected-upload-receipt/,
    );
  } finally {
    await new Promise<void>((resolve) => app.close(() => resolve()));
    await close();
  }
});
