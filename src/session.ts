// Optional native client hooks can also call "line edit --file ..." directly.
// This wrapper runs only inside the isolated builder image.
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { once } from "node:events";
import { filePath, requireThat } from "./core.js";
import { editFeedback } from "./feedback.js";

const root = "/session";
const [command, ...args] = process.argv.slice(2);
requireThat(process.cwd() === root && command, "isolated-session-required");
const pending = new Set<string>();
let timer: NodeJS.Timeout | undefined;
let queue = Promise.resolve();
function flush() {
  if (timer) clearTimeout(timer);
  const paths = Array.from(pending);
  pending.clear();
  if (!paths.length) return;
  queue = queue.then(async () => {
    try {
      const report = await editFeedback(root, paths.length === 1 ? paths[0] : undefined);
      process.stderr.write(JSON.stringify({ event: "edit", paths, ...report }) + "\n");
    } catch {
      process.stderr.write(
        JSON.stringify({ event: "edit", paths, advisory: true, error: "inspection-unavailable" }) + "\n",
      );
    }
  });
}
const watcher = watch(root, { recursive: true }, (_event, path) => {
  if (
    !path ||
    /(?:^|\/)(?:\.git|node_modules|dist|coverage)(?:\/|$)/.test(path) ||
    !filePath.safeParse(path).success
  )
    return;
  pending.add(path);
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, 120);
});
watcher.on("error", () =>
  process.stderr.write(JSON.stringify({ event: "edit", error: "watcher-unavailable" }) + "\n"),
);
try {
  const child = spawn(command, args, { stdio: "inherit", shell: false });
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 1;
} finally {
  watcher.close();
  flush();
  await queue;
}
