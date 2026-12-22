import { readFileSync, statSync, writeFileSync } from "node:fs";
import { requireThat } from "./core.js";

export function read(path: string): unknown {
  const stat = statSync(path);
  requireThat(stat.isFile() && stat.size <= 128 * 1024 * 1024, "invalid-or-large-input-file");
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}
export const output = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
export const write = (path: string, value: string) =>
  writeFileSync(path, value, { flag: "wx", mode: 0o600 });
export function clean(text: string) {
  return text.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, " ").slice(0, 500);
}
