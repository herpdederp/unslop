// Run only in the guest, after the builder's PID namespace has exited. The
// controller treats the returned tree as untrusted and validates it again.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { collect, relayable } from "./broker.js";
import { canonical, requireThat } from "./core.js";

const root = "/session",
  names: string[] = [];
let total = 0;
function list(dir: string) {
  for (const name of readdirSync(join(root, dir))) {
    const path = dir ? dir + "/" + name : name;
    if (!relayable(path)) continue;
    const info = lstatSync(join(root, path));
    requireThat(!info.isSymbolicLink(), "link-not-allowed");
    if (info.isDirectory()) list(path);
    else {
      total += info.size;
      requireThat(
        info.isFile() && total <= 64 * 1024 * 1024 && names.length < 40000,
        "sandbox-output-limit",
      );
      names.push(path);
    }
  }
}
list("");
process.stdout.write(canonical(collect(root, names, {})));
