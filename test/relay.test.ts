import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digest, type Tree } from "../src/core.js";
import { GitHub } from "../src/github.js";
import { git, readTree, temporary, type fetchExact } from "../src/source.js";
import type { State } from "../src/line/state.js";
import { Controller } from "../src/service/controller.js";
import { Operations, signCommand } from "../src/service/operations.js";
import { Transactions } from "../src/service/transactions.js";
import { loadJob } from "../src/service/records.js";
import { testDatabase } from "./database.js";
import { doc, enrolled, t0 } from "./decisions.js";
import { key, policy } from "./fixtures.js";
import { firstPhases, profile } from "./pilot.js";

test("T11.relay · broker verifies local Git objects before a fresh branch, blank PR and reservation", async () => {
  const remote = temporary("relay-fixture");
  const sessions = temporary("relay-sessions");
  const db = await testDatabase();
  try {
    const run = (args: string[], input?: Buffer) => git(remote.path, args, input).toString().trim();
    run(["init", "--bare", "--quiet", "--initial-branch=main", "."]);
    const object = (kind: string, bytes: Buffer) =>
      run(["hash-object", "-t", kind, "-w", "--stdin"], bytes);
    const identity = "Line <fixture@example.invalid> 1700000000 +0000";
    function commit(tree: string, parents: string[], title: string) {
      const lines = [
        "tree " + tree,
        ...parents.map((p) => "parent " + p),
        "author " + identity,
        "committer " + identity,
        "",
        title,
        "",
      ];
      return object("commit", Buffer.from(lines.join("\n")));
    }
    const original = object("blob", Buffer.from("export const x = 1;\n"));
    const initial = run(["mktree"], Buffer.from("100644 blob " + original + "\tcore.ts\n"));
    const base = commit(initial, [], "Approved base");
    run(["update-ref", "refs/heads/main", base]);
    const p = policy(),
      operator = generateKeyPairSync("ed25519");
    p.authority.operators["10"] = operator.publicKey.export({ format: "pem", type: "spki" }).toString();
    const s = enrolled(0, p);
    await db.j.save("pilot", "fixture", firstPhases(s, t0), t0);
    await db.j.save("line", "fixture", s, t0);
    const source: typeof fetchExact = (directory, repo, sha, token, full) => {
      assert.equal(repo.id, p.product.id);
      assert.equal(token, "fixture-read");
      assert.ok(!full);
      const pack = git(remote.path, ["pack-objects", "--stdout", "--revs"], Buffer.from(sha + "\n"));
      git(directory, ["index-pack", "--stdin"], pack);
    };
    let tree = "",
      head = "",
      branch = "",
      title = "",
      prospective = "";
    let fault: "tree" | "commit" | "none" = "tree";
    const api = new GitHub(
      {
        token: async (repo, scope) => {
          assert.equal(repo.id, p.product.id);
          return scope.contents === "read" ? "fixture-read" : "fixture-app";
        },
      },
      async (url, init) => {
        const path = new URL(url).pathname.replace("/repos/" + p.product.name, "");
        const payload = init.body ? JSON.parse(String(init.body)) : undefined;
        if (path === "")
          return Response.json({
            id: 101,
            private: true,
            allow_squash_merge: true,
            squash_merge_commit_title: "PR_TITLE",
            squash_merge_commit_message: "BLANK",
          });
        if (path === "/branches/main/protection")
          return Response.json({
            enforce_admins: { enabled: true },
            allow_force_pushes: { enabled: false },
            allow_deletions: { enabled: false },
            restrictions: { users: [], teams: [], apps: [{ id: 4001 }] },
            required_status_checks: {
              strict: true,
              checks: [{ context: "anti-slop/verdict", app_id: 4001 }],
            },
          });
        if (path === "/git/ref/heads/main")
          return Response.json({ ref: "refs/heads/main", object: { sha: base, type: "commit" } });
        if (path === "/git/blobs") {
          assert.equal(payload.encoding, "base64");
          const bytes = Buffer.from(payload.content, "base64");
          assert.equal(bytes.toString(), "Approved instructions\n");
          return Response.json({ sha: object("blob", bytes) });
        }
        if (path === "/git/trees") {
          assert.equal(payload.base_tree, initial);
          assert.equal(payload.tree.length, 1);
          const [entry] = payload.tree;
          assert.equal(entry.path, "guide.md");
          assert.equal(entry.mode, "100644");
          tree = run(
            ["mktree"],
            Buffer.from("100644 blob " + original + "\tcore.ts\n100644 blob " + entry.sha + "\tguide.md\n"),
          );
          return Response.json({ sha: fault === "tree" ? initial : tree });
        }
        if (path === "/git/commits") {
          assert.deepEqual(payload.parents, [base]);
          assert.equal(payload.tree, tree);
          title = payload.message;
          head = commit(tree, [base], title);
          return Response.json({ sha: head });
        }
        if (path === "/git/commits/" + head)
          return Response.json({
            sha: head,
            tree: { sha: tree },
            parents: [{ sha: base }],
            message: fault === "commit" ? "Unexpected narrative" : title,
          });
        if (path === "/git/refs") {
          assert.equal(payload.sha, head);
          assert.match(payload.ref, /^refs\/heads\/line\/C-[0-9a-f]{48}\/[0-9a-f]{48}$/);
          run(["update-ref", payload.ref, head]);
          branch = payload.ref.slice("refs/heads/".length);
          return Response.json(payload);
        }
        if (path === "/pulls") {
          assert.deepEqual(payload, {
            head: branch,
            base: "main",
            title,
            body: "",
            maintainer_can_modify: false,
          });
          prospective = commit(tree, [base, head], "Test merge");
          return Response.json({ number: 11, head: { sha: head } });
        }
        if (path === "/pulls/11")
          return Response.json({
            number: 11,
            state: "open",
            draft: false,
            title,
            user: { type: "Bot", id: 4002 },
            head: { sha: head, ref: branch, repo: { id: 101 } },
            base: { sha: base, ref: "main", repo: { id: 101 } },
            mergeable: true,
            merge_commit_sha: prospective,
          });
        if (path === "/git/commits/" + prospective)
          return Response.json({
            sha: prospective,
            tree: { sha: tree },
            parents: [{ sha: base }, { sha: head }],
            message: "Test merge",
          });
        if (path.startsWith("/compare/"))
          return Response.json({ status: "ahead", merge_base_commit: { sha: base } });
        throw new Error(path);
      },
    );
    const tx = new Transactions(
      db.store,
      {
        initial: p,
        profile,
        externalDigest: () => s.approved,
        key,
        challengeKey: key,
        webhookSecret: key,
        mode: "check",
        sessionDirectory: sessions.path,
      },
      () => t0,
    );
    const operations = new Operations(new Controller(tx, api, undefined, source));
    const secret = operator.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const send = (command: unknown) =>
      operations.execute(signCommand("10", s.approved, command, secret, t0));
    const { change } = (await send({
      action: "new",
      agent: true,
      author: "builder",
      sponsor: "10",
      spec: doc,
    })) as { change: string };
    const { root, session } = (await send({ action: "session", change })) as {
      root: string;
      session: string;
    };
    assert.equal(git(root, ["rev-list", "--all"]).length, 0);
    assert.equal(readFileSync(join(root, "core.ts"), "utf8"), "export const x = 1;\n");
    writeFileSync(join(root, "guide.md"), "Approved instructions\n");
    writeFileSync(join(root, "notes.md"), "Private handoff that must stay in the guest");
    writeFileSync(join(root, ".git", "line", "assignment.json"), "Builder-supplied PR title");
    const relay = { action: "relay", change, session, files: ["guide.md"] };
    await assert.rejects(send(relay), /relay-tree-changed/);
    fault = "commit";
    await assert.rejects(send(relay), /relay-commit-changed/);
    assert.equal(run(["for-each-ref", "--format=%(refname)"]), "refs/heads/main");
    fault = "none";
    const result = await send(relay);
    assert.deepEqual(result, {
      number: 11,
      branch: "line/" + change + "/" + session,
      title: change + " · " + doc.id + " · docs",
      head,
      tree,
    });
    await assert.rejects(send(relay), /invalid-session-output/);
    assert.equal(run(["rev-parse", "main"]), base);
    assert.equal(run(["rev-parse", branch]), head);
    const output = readTree(remote.path, head);
    assert.deepEqual(
      { ...output.files },
      { "core.ts": "export const x = 1;\n", "guide.md": "Approved instructions\n" },
    );
    const { execution } = (await send({ action: "reserve", change, pr: 11 })) as { execution: string };
    const job = await loadJob(db.j, execution);
    assert.equal(job.execution.binding.head, head);
    assert.equal(job.execution.binding.tree, tree);
    assert.deepEqual(job.analysis.changed, ["guide.md"]);
    const changeState = (await db.j.latest<State>("line"))!.changes[change]!;
    assert.equal(changeState.sessions[0]?.output, digest(output.files));
    const candidate = await db.j.latest<{ after: Tree }>("candidate/" + execution);
    assert.deepEqual(candidate?.after, { ...output.files });
  } finally {
    await db.close();
    sessions.close();
    remote.close();
  }
});
