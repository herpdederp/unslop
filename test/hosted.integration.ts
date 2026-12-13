import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import { schemaSQL } from "../src/records/schema.js";
import { scram } from "../src/hosting.js";
import { setTimeout as delay } from "node:timers/promises";
import { canonical, digest, mac } from "../src/core.js";
import { signCommand } from "../src/service/operations.js";
import { measurementSchema } from "../src/policy.js";

test(
  "T8/T9.hosted · TLS, least privilege, raw webhook bytes and replay across two isolated controller containers",
  { timeout: 120000 },
  async () => {
    const image = process.env.UNSLOP_CONTROLLER_IMAGE;
    const postgres = process.env.UNSLOP_POSTGRES_IMAGE;
    assert.ok(image && postgres);
    const fixture = "unslop-hosted-" + randomBytes(8).toString("hex");
    const pg = fixture + "-pg",
      certs = fixture + "-certs",
      host = "fixture.pooler.supabase.com";
    const controller = fixture + "-controller",
      second = fixture + "-second";
    const random = () => randomBytes(32).toString("hex");
    const owner = generateKeyPairSync("ed25519"),
      signing = owner.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const profile = measurementSchema.parse({
      kind: "measurement",
      product: { id: "123", name: "fixture/product", private: true, branch: "main" },
      maintainer: "42",
      publicKey: owner.publicKey.export({ type: "spki", format: "pem" }).toString(),
    });
    const ref = "abcdefghijklmnopqrst",
      ingestion = random(),
      control = random();
    const cfg = {
      POSTGRES_PASSWORD: random(),
      NODE_EXTRA_CA_CERTS: "/public/ca.pem",
      LINE_CONTROLLER_DATABASE: `postgresql://line_controller.${ref}:${control}@${host}:6543/postgres`,
      LINE_INGEST_DATABASE: `postgresql://line_ingest.${ref}:${ingestion}@${host}:6543/postgres`,
      LINE_MODE: "measure",
      LINE_MEASUREMENT_JSON: canonical(profile),
      LINE_APPROVED_DIGEST: digest(profile),
      LINE_WEBHOOK_SECRET: random(),
      CRON_SECRET: random(),
      PORT: "8080",
    };
    function docker(args: string[], input?: string, allowError = false) {
      const result = spawnSync("docker", args, {
        input,
        encoding: "utf8",
        windowsHide: true,
        timeout: 15000,
        env: { ...process.env, ...cfg },
      });
      if (!allowError && result.status !== 0)
        throw new Error("Docker " + args[0] + " failed in hosted fixture");
      return { ok: result.status === 0, out: result.stdout?.trim() };
    }
    const command = (name: string, script: string) =>
      docker(["exec", "-i", name, "node", "--input-type=module"], script);
    const request = (name: string, path: string, options: RequestInit, expected: number) => {
      const script = `const res = await fetch("http://127.0.0.1:8080" + ${JSON.stringify(path)}, ${JSON.stringify(options)});
    console.log(JSON.stringify([res.status,await res.json()]));`;
      const [status, body] = JSON.parse(command(name, script).out);
      assert.equal(status, expected, JSON.stringify(body));
      return body;
    };
    docker(["network", "create", "--internal", fixture]);
    try {
      docker(["volume", "create", certs]);
      docker([
        "run",
        "-d",
        "--rm",
        "--name",
        pg,
        "--network",
        fixture,
        "--network-alias",
        host,
        "--mount",
        "type=volume,source=" + certs + ",target=/public",
        "--tmpfs",
        "/var/lib/postgresql/data",
        "-e",
        "POSTGRES_PASSWORD",
        "--entrypoint",
        "sh",
        postgres,
        "-ec",
        `
      openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/server.key -out /public/ca.pem -days 1 -subj /CN=${host} -addext subjectAltName=DNS:${host}
      chmod 600 /tmp/server.key
      chown postgres /tmp/server.key
      exec docker-entrypoint.sh postgres -p 6543 -c ssl=on -c ssl_cert_file=/public/ca.pem -c ssl_key_file=/tmp/server.key`,
      ]);
      for (let i = 0; i < 80; i++) {
        if (
          docker(
            ["exec", pg, "pg_isready", "-h", "127.0.0.1", "-p", "6543", "-U", "postgres"],
            undefined,
            true,
          ).ok
        )
          break;
        await delay(250);
      }
      const sql = (source: string) =>
        docker(
          ["exec", "-i", pg, "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-p", "6543", "-At"],
          source,
        ).out;
      sql(schemaSQL());
      sql(`CREATE ROLE "line_controller.${ref}" LOGIN IN ROLE unslop_control PASSWORD '${scram(control)}';
         CREATE ROLE "line_ingest.${ref}" LOGIN IN ROLE unslop_ingest PASSWORD '${scram(ingestion)}';`);
      function launch(name: string) {
        docker([
          "run",
          "-d",
          "--rm",
          "--name",
          name,
          "--network",
          fixture,
          "--read-only",
          "--tmpfs",
          "/tmp:rw,nosuid,nodev",
          "--cap-drop",
          "ALL",
          "--mount",
          "type=volume,source=" + certs + ",target=/public,readonly",
          ...Object.keys(cfg)
            .filter((k) => k !== "POSTGRES_PASSWORD")
            .flatMap((k) => ["-e", k]),
          image!,
        ]);
      }
      launch(controller);
      launch(second);
      for (const name of [controller, second]) {
        for (let i = 0; i < 80; i++) {
          if (docker(["logs", name], undefined, true).out?.includes("listening")) break;
          await delay(250);
        }
        assert.equal(request(name, "/health", {}, 200).mode, "measure");
        assert.equal(command(name, "console.log(process.getuid())").out, "1000");
      }
      assert.equal(
        sql(
          "select count(distinct a.usename) from pg_stat_activity a join pg_stat_ssl s using(pid) where a.usename like 'line_%' and s.ssl;",
        ),
        "2",
      );
      request(second, "/internal/reconcile", {}, 401);
      request(
        controller,
        "/internal/reconcile",
        { headers: { authorization: "Bearer " + cfg.CRON_SECRET } },
        200,
      );
      const body = JSON.stringify(
        {
          repository: { id: 123, full_name: "fixture/product", private: true },
          action: "opened",
          number: 5,
        },
        null,
        2,
      );
      const headers = {
        "x-github-delivery": "fixture",
        "x-github-event": "pull_request",
        "x-hub-signature-256": "sha256=" + mac(cfg.LINE_WEBHOOK_SECRET, body),
      };
      request(second, "/v1/github", { method: "POST", headers, body: body + " " }, 401);
      assert.equal(
        request(controller, "/v1/github", { method: "POST", headers, body }, 200).accepted,
        true,
      );
      assert.equal(request(second, "/v1/github", { method: "POST", headers, body }, 200).duplicate, true);
      const report = canonical(
        signCommand(profile.maintainer, digest(profile), { action: "report" }, signing),
      );
      const result = request(controller, "/v1/commands", { method: "POST", body: report }, 200);
      assert.equal(result.baseline.changes, 0);
      assert.equal(result.signals.length, 1);
      assert.equal(result.enrolled, false);
      request(second, "/v1/commands", { method: "POST", body: report }, 409);
      assert.equal(sql("select count(*) from unslop.journal where stream in ('pilot','line');"), "0");
      console.log(
        JSON.stringify({
          integration: "hosted",
          mode: "measure",
          instances: 2,
          tlsRoles: 2,
          duplicate: true,
          replay: 409,
        }),
      );
    } finally {
      for (const name of [controller, second, pg]) docker(["stop", "-t", "2", name], undefined, true);
      docker(["volume", "rm", certs]);
      docker(["network", "rm", fixture]);
    }
  },
);
