import { test } from "node:test";
import { temporary } from "../src/source.js";
import { join, resolve } from "node:path";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

test("T8.setup · private local bootstrap refuses the wrong project, in-tree secrets and overwrites", () => {
  const temp = temporary("setup");
  try {
    const cwd = join(temp.path, "checkout"),
      dir = join(temp.path, "private"),
      cli = join(temp.path, "vc.js");
    mkdirSync(join(cwd, ".vercel"), { recursive: true });
    const target = {
      scope: "fixture",
      team: "team_12345",
      project: "prj_12345",
      maintainer: "55",
      pooler: "aws-1-us-west-1.pooler.supabase.com",
      database: "abcdefghijklmnopqrst",
    };
    writeFileSync(
      join(cwd, ".vercel", "project.json"),
      JSON.stringify({
        orgId: target.team,
        projectId: target.project,
        projectName: "unslop",
      }),
    );
    writeFileSync(join(cwd, "target.json"), JSON.stringify(target));
    const provider = (accountId: string) =>
      writeFileSync(
        cli,
        "if(process.argv.slice(2).join(' ') !== 'api /v9/projects/prj_12345 --scope fixture --raw')process.exit(1);\n" +
          "console.log(JSON.stringify(" +
          JSON.stringify({ id: target.project, name: "unslop", accountId }) +
          "));",
      );
    const run = (directory: string, scope: string) =>
      spawnSync(
        process.execPath,
        [
          resolve("scripts/hosting.mjs"),
          "prepare",
          "--target",
          "target.json",
          "--directory",
          directory,
          "--scope",
          scope,
          "--cli",
          cli,
        ],
        { cwd, encoding: "utf8", windowsHide: true },
      );
    provider("team_another");
    assert.equal(run(dir, target.scope).status, 1);
    assert.ok(!existsSync(dir));
    provider(target.team);
    assert.equal(run(dir, "wrong").status, 1);
    assert.equal(run(join(cwd, "secrets"), target.scope).status, 1);
    assert.ok(!existsSync(dir));
    const result = run(dir, target.scope);
    assert.equal(result.status, 0, result.stderr);
    const env = JSON.parse(readFileSync(join(dir, "production.json"), "utf8"));
    assert.equal(env.LINE_MODE, "measure");
    assert.equal(JSON.parse(result.stdout).profile, env.LINE_APPROVED_DIGEST);
    assert.ok(!result.stdout.includes(env.LINE_WEBHOOK_SECRET));
    assert.ok(!result.stdout.includes("PRIVATE KEY"));
    assert.equal(run(dir, target.scope).status, 1);
  } finally {
    temp.close();
  }
});
