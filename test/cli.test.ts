import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "yaml";
import { digest, nonce, signed } from "../src/core.js";
import { parseSpec, policySchema } from "../src/policy.js";
import { taskSchema } from "../src/inspection/probes.js";
import { commandSchema } from "../src/service/operations.js";
import { temporary } from "../src/source.js";
import { policy } from "./fixtures.js";

function run(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, ["dist/src/cli.js", ...args, "--compact"], {
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("T8.operator · executable schemas, input digests and separately signed roster instructions", () => {
  const schemas = run(["schema"]);
  assert.equal(schemas.oneOf.length, commandSchema.options.length);
  const samples = (file: string) => readFileSync("examples/" + file, "utf8");
  for (const file of ["threshold.yaml", "cohort.yaml", "observation.yaml"])
    commandSchema.parse(parse(samples(file)));
  taskSchema.parse(parse(samples("benchmark.yaml")));
  const standing = parseSpec(samples("standing-d1.yaml"));
  assert.equal(standing.standing?.kind, "D1");
  assert.equal(
    run(["validate", "--kind", "spec", "--input", "examples/standing-d1.yaml"]).digest,
    digest(standing),
  );
  assert.equal(
    run(["digest", "--input", "examples/regression.json"]).digest,
    digest(JSON.parse(samples("regression.json"))),
  );
  const temp = temporary("operator");
  try {
    const key = generateKeyPairSync("ed25519");
    const pub = key.publicKey.export({ format: "pem", type: "spki" }).toString();
    const privateFile = join(temp.path, "recovery.pem"),
      config = join(temp.path, "policy.json"),
      input = join(temp.path, "ticket.json");
    writeFileSync(privateFile, key.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    const p = policy();
    p.authority.recovery = { id: "900", method: "Ed25519", publicKey: pub, evidence: ["departed"] };
    writeFileSync(config, JSON.stringify(p));
    const ticket = {
      policy: digest(policySchema.parse(p)),
      nonce: nonce(),
      replacement: "22",
      evidence: p.authority.reviewers.map((reviewer) => ({
        reviewer,
        kind: "departed",
        reference: "signed personnel record",
      })),
    };
    writeFileSync(input, JSON.stringify(ticket));
    const message = run(["sign-recovery", "--policy", config, "--input", input], {
      LINE_RECOVERY_KEY_FILE: privateFile,
    });
    assert.equal(commandSchema.parse(message).action, "recovery");
    assert.ok(signed(pub, ticket, message.signature));
    assert.equal(signed(pub, { ...ticket, replacement: "23" }, message.signature), false);
    assert.equal(JSON.stringify(message).includes("PRIVATE KEY"), false);
  } finally {
    temp.close();
  }
});
