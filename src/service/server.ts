import { createServer, type IncomingMessage } from "node:http";
import { z } from "zod";
import { canonical, id, LineError, requireThat } from "../core.js";
import { roleSchema } from "../policy.js";
import type { RecordService } from "./records.js";

export interface Routes {
  records: RecordService;
  webhook(delivery: string, event: string, signature: string, body: Buffer): Promise<unknown>;
  command(value: unknown): Promise<unknown>;
}
function header(req: IncomingMessage, name: string) {
  const value = req.headers[name];
  requireThat(typeof value === "string" && value.length > 0, "missing-header", 400);
  return value;
}
async function bytes(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    requireThat(size <= limit, "payload-too-large", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function json(data: Buffer): unknown {
  try {
    return JSON.parse(data.toString("utf8"));
  } catch {
    throw new LineError("invalid-json", 400);
  }
}
async function handle(req: IncomingMessage, routes: Routes) {
  if (req.url === "/health" && req.method === "GET") return { status: "up" };
  if (req.method === "POST" && req.url === "/v1/github")
    return routes.webhook(
      header(req, "x-github-delivery"),
      header(req, "x-github-event"),
      header(req, "x-hub-signature-256"),
      await bytes(req, 25 * 1024 * 1024),
    );
  if (req.url === "/v1/commands" && req.method === "POST")
    return routes.command(json(await bytes(req, 8 * 1024 * 1024)));
  const match = /^\/v1\/executions\/([a-f0-9]{48})\/(claim|results|artifact)$/.exec(req.url ?? "");
  requireThat(match, "not-found", 404);
  const token = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header(req, "authorization"))?.[1];
  requireThat(token, "invalid-authentication", 401);
  const execution = id.parse(match[1]);
  if (match[2] === "artifact") {
    const post = req.method === "PUT";
    requireThat(post || req.method === "GET", "method", 405);
    return routes.records.request(
      execution,
      post ? "upload" : "download",
      token,
      post ? "build" : "verify",
      post ? await bytes(req, 64 * 1024 * 1024) : undefined,
      header(req, "x-line-challenge"),
    );
  }
  requireThat(req.method === "POST", "method", 405);
  const value = json(await bytes(req, 32 * 1024 * 1024));
  const { role } = z.object({ role: roleSchema }).parse(value);
  return routes.records.request(execution, match[2] === "claim" ? "claim" : "results", token, role, value);
}
export function server(routes: Routes) {
  return createServer(
    { requestTimeout: 120_000, headersTimeout: 10_000, maxHeaderSize: 32768 },
    async (req, res) => {
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      try {
        const response = await handle(req, routes);
        if (Buffer.isBuffer(response)) {
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(response);
          return;
        }
        const conflict =
          response && typeof response === "object" && "conflict" in response && response.conflict === true;
        res.writeHead(conflict ? 409 : 200, { "content-type": "application/json" });
        res.end(canonical(response ?? { ok: true }));
      } catch (err) {
        const status = err instanceof LineError ? err.status : err instanceof z.ZodError ? 422 : 503;
        res.writeHead(status, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error:
              err instanceof LineError
                ? err.code
                : status === 422
                  ? "invalid-request"
                  : "temporarily-unavailable",
          }),
        );
      }
    },
  );
}
