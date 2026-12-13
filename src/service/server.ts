import { createServer, type IncomingMessage } from "node:http";
import { z } from "zod";
import { canonical, equalSecret, id, LineError, requireThat } from "../core.js";
import { roleSchema, type Role } from "../policy.js";
import type { RecordService } from "./records.js";
import {
  limits,
  parseJSON,
  parsePart,
  parseAuthorization,
  partBytes,
  type Part,
  type Authorization,
} from "../transport.js";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface Routes {
  records?: RecordService;
  health?(): Promise<unknown>;
  preflight?(role: Role, token: string): Promise<unknown>;
  cron?: { secret: string; reconcile(): Promise<void> };
  webhook(delivery: string, event: string, signature: string, body: Buffer): Promise<unknown>;
  command(value: unknown): Promise<unknown>;
  commandPart?(part: Part, bytes: Buffer, authorization: Authorization): Promise<unknown>;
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
async function handle(req: IncomingMessage, routes: Routes) {
  if ((req.url === "/health" || (req.url === "/" && routes.health)) && req.method === "GET")
    return routes.health ? routes.health() : { status: "up" };
  if (req.url === "/internal/reconcile" && req.method === "GET" && routes.cron) {
    const auth = req.headers.authorization;
    requireThat(
      typeof auth === "string" &&
        routes.cron.secret.length >= 32 &&
        equalSecret(auth, "Bearer " + routes.cron.secret),
      "unauthorized",
      401,
    );
    await routes.cron.reconcile();
    return { ok: true };
  }
  if (req.method === "POST" && req.url === "/v1/github")
    return routes.webhook(
      header(req, "x-github-delivery"),
      header(req, "x-github-event"),
      header(req, "x-hub-signature-256"),
      await bytes(req, 25 * 1024 * 1024),
    );
  const part = req.headers["x-line-part"] === undefined ? undefined : parsePart(header(req, "x-line-part"));
  if (req.url === "/v1/commands" && req.method === "POST") {
    if (part) {
      requireThat(routes.commandPart, "unsupported-transfer", 400);
      const auth = parseAuthorization(header(req, "x-line-operator"));
      return routes.commandPart(part, await bytes(req, partBytes), auth);
    }
    return routes.command(parseJSON(await bytes(req, limits.commands)));
  }
  const preflight = /^\/v1\/observers\/(build|verify)\/preflight$/.exec(req.url ?? "");
  if (preflight && routes.preflight && req.method === "POST") {
    const token = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header(req, "authorization"))?.[1];
    requireThat(token, "invalid-authentication", 401);
    return routes.preflight(roleSchema.parse(preflight[1]), token);
  }
  const match = /^\/v1\/executions\/([a-f0-9]{48})\/(claim|results|artifact)$/.exec(req.url ?? "");
  requireThat(match && routes.records, "not-found", 404);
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
      post ? await bytes(req, part ? partBytes : limits.artifact) : undefined,
      header(req, "x-line-challenge"),
      part,
    );
  }
  requireThat(req.method === "POST", "method", 405);
  if (part) {
    requireThat(match[2] === "results", "unexpected-transfer", 400);
    return routes.records.request(
      execution,
      "results",
      token,
      roleSchema.parse(header(req, "x-line-role")),
      await bytes(req, partBytes),
      header(req, "x-line-challenge"),
      part,
    );
  }
  const value = parseJSON(await bytes(req, limits.results));
  const { role } = z.object({ role: roleSchema }).parse(value);
  return routes.records.request(execution, match[2] === "claim" ? "claim" : "results", token, role, value);
}
async function* chunks(content: Buffer) {
  for (let start = 0; start < content.length; start += 65536) yield content.subarray(start, start + 65536);
}
export function server(routes: Routes) {
  return createServer(
    { requestTimeout: 120_000, headersTimeout: 10_000, maxHeaderSize: 32768 },
    async (req, res) => {
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      try {
        const response = await handle(req, routes);
        const conflict =
          response && typeof response === "object" && "conflict" in response && response.conflict === true;
        const binary = Buffer.isBuffer(response);
        const content = binary ? response : Buffer.from(canonical(response ?? { ok: true }));
        res.writeHead(conflict ? 409 : 200, {
          "content-type": binary ? "application/octet-stream" : "application/json",
        });
        if (content.length > partBytes) await pipeline(Readable.from(chunks(content)), res);
        else res.end(content);
      } catch (err) {
        if (res.headersSent || res.destroyed) return;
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
