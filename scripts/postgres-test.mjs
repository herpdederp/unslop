import { randomBytes } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
const image = "postgres@sha256:ff87138949ad9a46f32ff23bd6852b52ce024a13dffe9b4087be98292cdd3b4f";
const password = randomBytes(24).toString("hex");
const name = "unslop-sql-" + randomBytes(8).toString("hex");
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    env: { ...process.env, POSTGRES_PASSWORD: password },
  }).trim();
docker(
  "run",
  "--rm",
  "-d",
  "--name",
  name,
  "-e",
  "POSTGRES_PASSWORD",
  "-e",
  "POSTGRES_DB=unslop_disposable_test",
  "-p",
  "127.0.0.1::5432",
  "--tmpfs",
  "/var/lib/postgresql/data",
  image,
);
try {
  const port = Number(docker("port", name, "5432/tcp").split(":").at(-1));
  const database = `postgres://postgres:${password}@127.0.0.1:${port}/unslop_disposable_test`;
  for (let i = 0; i < 60; i++) {
    const client = new Client({ connectionString: database, connectionTimeoutMillis: 800 });
    try {
      await client.connect();
      await client.end();
      break;
    } catch {
      await delay(500);
    }
  }
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "dist/test/sql.test.js"], {
    stdio: "inherit",
    env: { ...process.env, UNSLOP_TEST_DATABASE: database },
  });
  process.exitCode = result.status ?? 1;
  if (result.status === 0) {
    const bootstrap = new Client({ connectionString: database });
    const control = randomBytes(24).toString("hex"),
      ingest = randomBytes(24).toString("hex");
    await bootstrap.connect();
    try {
      await bootstrap.query(
        "CREATE ROLE test_controller LOGIN PASSWORD '" + control + "' IN ROLE unslop_control",
      );
      await bootstrap.query(
        "CREATE ROLE test_ingest LOGIN PASSWORD '" + ingest + "' IN ROLE unslop_ingest",
      );
    } finally {
      await bootstrap.end();
    }
    const login = (name, password) =>
      "postgres://" + name + ":" + password + "@127.0.0.1:" + port + "/unslop_disposable_test";
    const service = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", "dist/test/service.test.js"],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          UNSLOP_TEST_CONTROL: login("test_controller", control),
          UNSLOP_TEST_INGEST: login("test_ingest", ingest),
        },
      },
    );
    process.exitCode = service.status ?? 1;
  }
} finally {
  docker("stop", "-t", "3", name);
}
