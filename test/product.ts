import { format } from "prettier";
import type { Tree } from "../src/core.js";
export async function product(): Promise<Tree> {
  const files: Tree = {
    "package.json": JSON.stringify({
      name: "line-fixture",
      version: "1.0.0",
      private: true,
      type: "module",
    }),
    "package-lock.json": JSON.stringify({
      name: "line-fixture",
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: { "": { name: "line-fixture", version: "1.0.0" } },
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        strict: true,
        types: ["node"],
        module: "NodeNext",
        skipLibCheck: true,
      },
    }),
    "src/add.ts": `export function add(a:number,b:number){ if (a<0 || b<0) return 0; return a+b; }`,
    "src/index.ts": `import {readFileSync} from "node:fs"; import {add} from "./add.js";
      const {a,b}=JSON.parse(readFileSync(0,"utf8")); process.stdout.write(JSON.stringify(add(a,b)));`,
    "test/add.test.ts": `import {expect, test} from "vitest";import {add} from "../src/add.js";
      test("adds",()=>{expect(add(1,2)).toBe(3); expect(add(-1,1)).toBe(0);expect(add(1,-1)).toBe(0);});`,
  };
  for (const path of Object.keys(files))
    if (path.endsWith(".ts")) files[path] = await format(files[path]!, { filepath: path });
  return files;
}
