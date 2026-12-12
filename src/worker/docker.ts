import { execFileSync, spawn } from "node:child_process";
import { nonce, requireThat } from "../core.js";
import type { Task } from "./guest.js";

export interface Guest {
  readonly image: string;
  run(task: Task): Promise<unknown>;
}
export function options(name: string, image: string) {
  requireThat(/^(?:[a-z0-9.:/_-]+@)?sha256:[0-9a-f]{64}$/.test(image), "image-must-be-pinned");
  return [
    "run",
    "--rm",
    "--pull=never",
    "--name",
    name,
    "-i",
    "--user",
    "1000:1000",
    "--init",
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    "180",
    "--memory",
    "3g",
    "--cpus",
    "2",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,uid=1000,gid=1000,size=512m",
    "--tmpfs",
    "/work:rw,exec,nosuid,nodev,uid=1000,gid=1000,size=1536m",
    image,
  ];
}
export class DockerGuest implements Guest {
  constructor(
    readonly image: string,
    readonly timeout = 720000,
    private debug = false,
  ) {}
  run(task: Task) {
    const name = "line-" + nonce();
    const args = options(name, this.image);
    return new Promise<unknown>((resolve, reject) => {
      const child = spawn("docker", args, { stdio: "pipe", windowsHide: true });
      const out: Buffer[] = [],
        err: Buffer[] = [];
      let length = 0,
        interrupted = false;
      const stop = () => {
        if (interrupted) return;
        interrupted = true;
        try {
          execFileSync("docker", ["kill", name], { timeout: 10000, stdio: "ignore", windowsHide: true });
        } catch {
          /* The container may have exited between the timer and kill. */
        }
        child.kill();
      };
      const timer = setTimeout(stop, this.timeout);
      child.stdout.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > 96 * 1024 * 1024) stop();
        else out.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (err.length < 10) err.push(chunk);
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (interrupted || code !== 0)
          return reject(
            new Error(
              "guest-" +
                task.action +
                (interrupted ? "-interrupted" : "-failed") +
                (this.debug ? " " + Buffer.concat(err).toString("utf8").slice(-2300) : ""),
            ),
          );
        try {
          resolve(JSON.parse(Buffer.concat(out).toString("utf8")));
        } catch {
          reject(new Error("unreadable-" + task.action));
        }
      });
      child.stdin.on("error", () => {
        /* The exit handler reports the failed guest. */
      });
      child.stdin.end(JSON.stringify(task));
    });
  }
}
