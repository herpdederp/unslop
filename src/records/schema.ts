import { readFileSync } from "node:fs";

export const migrations = [
  "001_line",
  "20261213010244_bounded_transfers",
  "20261213022122_private_role_policies",
];
export function schemaSQL() {
  return migrations
    .map((name) => readFileSync(new URL("../../../db/" + name + ".sql", import.meta.url), "utf8"))
    .join("\n");
}
