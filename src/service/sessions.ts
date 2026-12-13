import { join } from "node:path";
import { collect, relayable } from "../broker.js";
import { digest, requireThat, validTree, type Tree } from "../core.js";
import { exportFiles, type ExportedFile } from "../sandbox.js";
import { temporary } from "../source.js";
import type { Runtime, Transaction, Transactions } from "./transactions.js";

type Export = {
  session: string;
  inputs: string;
  policy: string;
  profile: string;
  image: string;
  files: ExportedFile[];
  change?: string;
};
type Output = { policy: string; profile: string; tree: Tree; checksum: string };
function runner({ s, pilot }: Transaction, config: Runtime) {
  const sandbox = config.hosted?.sandbox;
  requireThat(sandbox, "no-hosted-builder", 409);
  requireThat(
    s.enrolled &&
      pilot.access?.policy === s.approved &&
      pilot.access.profile === config.profile &&
      !pilot.stopped &&
      !s.pauses.includes("policy-drift") &&
      config.externalDigest() === s.approved &&
      s.approved === digest(s.policy),
    "unqualified-builder",
    409,
  );
  return sandbox;
}
// A hosted request never relies on a later request landing on the same
// machine. Only the approved export and the stopped output survive.
export async function withDirectory<T>(t: Transaction, config: Runtime, fn: (path: string) => Promise<T>) {
  if (!config.hosted) return fn(config.sessionDirectory);
  runner(t, config);
  const temp = temporary("broker");
  try {
    return await fn(temp.path);
  } finally {
    temp.close();
  }
}
export async function persistSession(
  t: Transaction,
  config: Runtime,
  session: { id: string; root: string; inputs: string },
  change?: string,
) {
  if (!config.hosted) return session.root;
  const { image } = runner(t, config);
  const item: Export = {
    session: session.id,
    inputs: session.inputs,
    policy: t.s.approved,
    profile: config.profile,
    image,
    files: exportFiles(session.root),
    change,
  };
  await t.j.save("export/" + session.id, "brokered", item, t.at);
  return undefined;
}

function current(t: Transaction, config: Runtime, input: Export) {
  const vm = runner(t, config);
  requireThat(
    input.profile === config.profile && input.policy === t.s.approved && input.image === vm.image,
    "stale-session",
    409,
  );
  if (input.change) {
    const c = t.s.changes[input.change];
    const latest = c?.sessions.at(-1);
    requireThat(
      c &&
        !c.abandoned &&
        !c.takeover &&
        !c.merged &&
        latest?.id === input.session &&
        latest.inputs === input.inputs &&
        !latest.head &&
        latest.spec === c.intent.hash &&
        latest.epoch === c.intent.epoch &&
        t.s.epoch === c.intent.epoch,
      "stale-session",
      409,
    );
  }
  return vm;
}
export class Reservation {
  constructor(
    private tx: Transactions,
    private input: Export,
  ) {}
  async run() {
    const { tx, input } = this,
      name = "sandbox/" + input.session;
    const sandbox = tx.config.hosted!.sandbox!;
    // Never wait for VM startup or agent work while holding a database lock.
    let tree: Tree;
    try {
      tree = await sandbox.run(input.files);
    } catch {
      await tx.run("builder-error", async ({ j, at }) => {
        await j.save(name, "failed", { status: "failed" }, at);
      });
      requireThat(false, "sandbox-failed", 503);
    }
    return tx.run("builder-output", async (t) => {
      current(t, tx.config, input);
      requireThat(
        (await t.j.latest<{ status: string }>(name))?.status === "reserved",
        "session-closed",
        409,
      );
      const output: Output = { policy: input.policy, profile: input.profile, tree, checksum: digest(tree) };
      await t.j.save("output/" + input.session, "collected", output, t.at);
      await t.j.save(name, "stopped", { status: "stopped", output: output.checksum }, t.at);
      return { session: input.session, output: output.checksum, files: Object.keys(tree).length };
    });
  }
}
export async function reserveSession(t: Transaction, tx: Transactions, id: string) {
  const input = await t.j.latest<Export>("export/" + id);
  requireThat(input?.session === id && !(await t.j.latest("sandbox/" + id)), "unavailable-session", 409);
  current(t, tx.config, input);
  await t.j.save("sandbox/" + id, "reserved", { status: "reserved", inputs: input.inputs }, t.at);
  return new Reservation(tx, input);
}
export async function readOutput(
  t: Transaction,
  config: Runtime,
  session: string,
  files: string[],
  starting: Tree,
) {
  if (!config.hosted) return collect(join(config.sessionDirectory, session), files, starting);
  runner(t, config);
  const output = await t.j.latest<Output>("output/" + session);
  requireThat(
    output &&
      output.policy === t.s.approved &&
      output.profile === config.profile &&
      digest(output.tree) === output.checksum,
    "missing-sandbox-output",
    409,
  );
  const result = { ...starting };
  for (const path of files) {
    requireThat(relayable(path), "unrelayable-path");
    if (Object.hasOwn(output.tree, path)) result[path] = output.tree[path]!;
    else delete result[path];
  }
  return validTree(result);
}
