import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { digest } from "../src/core.js";
import { GitHub } from "../src/github.js";
import { VercelBuilder, sandboxCanary, sandboxOptions, sandboxProfile } from "../src/sandbox.js";
import { Operations, signCommand } from "../src/service/operations.js";
import { Controller } from "../src/service/controller.js";
import { readOutput, withDirectory } from "../src/service/sessions.js";
import { Transactions } from "../src/service/transactions.js";
import { authorizeAccess, type Pilot } from "../src/line/phases.js";
import { probe } from "./access-fixture.js";
import { testDatabase } from "./database.js";
import { key, policy } from "./fixtures.js";
import { enrolled, t0 } from "./decisions.js";

const image = "vcr.vercel.com/line/agent@sha256:" + digest("image");
test("T11.vm · fresh nonpersistent VM, deny all egress, check isolation before work and always destroy", async () => {
  const files = sandboxCanary();
  assert.throws(() => sandboxOptions("vcr.vercel.com/line/agent:latest"));
  const calls: string[] = [];
  let egress = "deny-all",
    output = { "guide.md": "document" },
    report = probe();
  const adapter = new VercelBuilder(image, async (config) => {
    assert.deepEqual(config.ports, []);
    assert.deepEqual(config.credentials, {});
    assert.deepEqual(config.env, {});
    assert.deepEqual(config.mounts, {});
    assert.equal(config.persistent, false);
    assert.equal(config.networkPolicy, "deny-all");
    calls.push("create");
    return {
      networkPolicy: egress,
      persistent: false,
      routes: [],
      writeFiles: async (items) => {
        assert.ok(items.every((i) => i.path.startsWith("/session/")));
        assert.ok(items.some((i) => i.path === "/session/.git/line/assignment.json"));
        calls.push("input");
      },
      runCommand: async (cmd, args) => {
        assert.equal(cmd, "/opt/line/isolated.sh");
        calls.push(args[0]!);
        return { exitCode: 0, stdout: async () => JSON.stringify(report) };
      },
      readFileToBuffer: async ({ path }) => {
        assert.equal(path, "/var/lib/unslop-output.json");
        return Buffer.from(JSON.stringify(output));
      },
      delete: async (options) => {
        assert.ok(options.deleteOrphanSnapshots);
        calls.push("destroy");
      },
    };
  });
  assert.equal((await adapter.probe(files)).results.length, 30);
  assert.deepEqual(calls.splice(0), ["create", "input", "probe", "destroy"]);
  assert.deepEqual(await adapter.run(files), output);
  assert.deepEqual(calls.splice(0), ["create", "input", "probe", "run", "output", "destroy"]);
  egress = "allow-all";
  await assert.rejects(adapter.run(files), /unsafe-sandbox/);
  assert.deepEqual(calls.splice(0), ["create", "destroy"]);
  egress = "deny-all";
  await assert.rejects(adapter.run([{ path: "../extra", body: "" }]), /unsafe-export-path/);
  assert.deepEqual(calls.splice(0), ["create", "destroy"]);
  await assert.rejects(adapter.run([{ path: ".env.production", body: "" }]), /unsafe-export-path/);
  assert.deepEqual(calls.splice(0), ["create", "destroy"]);
  report.results[0]!.status = "timeout";
  await assert.rejects(adapter.run(files), /unverified-access/);
  assert.deepEqual(calls.splice(0), ["create", "input", "probe", "destroy"]);
  report = probe();
  output = { ...output, ...{ ".env": "never" } };
  await assert.rejects(adapter.run(files), /invalid-sandbox-output/);
  assert.equal(calls.at(-1), "destroy");
});

test("T8/T11.hosted-session · require a reviewed profile, allow one launch and collect submitted paths on another instance", async () => {
  const { store, j, close } = await testDatabase();
  try {
    const p = policy();
    const pair = generateKeyPairSync("ed25519");
    const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    p.authority.operators["10"] = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const s = enrolled(0, p);
    const pilot: Pilot = { exits: [] };
    const profile = sandboxProfile(image, digest("account"));
    const session = "abc",
      files = sandboxCanary();
    let locked = false,
      runs = 0;
    const tx = new Transactions(
      {
        writer: store.writer,
        locked: (fn) =>
          store.locked(async (j) => {
            assert.ok(!locked);
            locked = true;
            try {
              return await fn(j);
            } finally {
              locked = false;
            }
          }),
      },
      {
        initial: p,
        key,
        profile,
        mode: "measure",
        externalDigest: () => digest(p),
        webhookSecret: key,
        challengeKey: key,
        sessionDirectory: ".work",
        hosted: {
          sandbox: {
            image,
            run: async (input) => {
              assert.deepEqual(input, files);
              assert.ok(!locked);
              runs++;
              return { "guide.md": "new", "notes.md": "unrequested" };
            },
          },
        },
      },
      () => t0,
    );
    const api = new GitHub({
      token: async () => {
        throw new Error("no repository calls");
      },
    });
    const ops = new Operations(new Controller(tx, api));
    const run = () =>
      ops.execute(signCommand("10", s.approved, { action: "sandbox-run", session }, privateKey, t0));
    await j.save("line", "initial", s, t0);
    await j.save(
      "export/" + session,
      "brokered",
      { session, profile, policy: s.approved, inputs: digest(files), image, files },
      t0,
    );
    await assert.rejects(run(), /unqualified-builder/);
    assert.equal(runs, 0);
    authorizeAccess(s, pilot, "20", profile, digest("review"), t0);
    await j.save("pilot", "access", pilot, t0);
    await assert.rejects(
      tx.run("wrong-profile", (t) =>
        withDirectory(t, { ...tx.config, externalDigest: () => digest("unapproved") }, async () => {}),
      ),
      /unqualified-builder/,
    );
    await run();
    assert.equal(runs, 1);
    await assert.rejects(run(), /unavailable-session/);
    const other = new Transactions(store, tx.config, () => t0);
    const result = await other.run("collect", (t) =>
      readOutput(t, tx.config, session, ["guide.md", "old.md"], {
        "old.md": "obsolete",
        "keep.md": "original",
      }),
    );
    assert.deepEqual(result, { "guide.md": "new", "keep.md": "original" });
    await assert.rejects(
      other.run("refused", (t) => readOutput(t, tx.config, session, [".env"], {})),
      /unrelayable/,
    );
    await assert.rejects(
      other.run("changed", (t) =>
        withDirectory(t, { ...tx.config, profile: digest("changed") }, async () => {}),
      ),
      /unqualified/,
    );
    assert.equal(runs, 1);
  } finally {
    await close();
  }
});
