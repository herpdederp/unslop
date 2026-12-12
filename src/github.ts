import { createSign } from "node:crypto";
import { z } from "zod";
import { distinct, equalSecret, githubId, gitSha, LineError, mac, requireThat } from "./core.js";
import type { Observer, Policy } from "./policy.js";
import { attemptSchema, jobPage, type Actions, type Attempt } from "./records/identity.js";

export const apiVersion = "2026-03-10";
export const checkName = "anti-slop/verdict";
export type Repo = Pick<Observer, "id" | "name" | "installation">;
type Permissions = Record<string, "read" | "write">;
export type Request = (url: string, init: RequestInit) => Promise<Response>;
const apiOrigin = "https://api.github.com";
const headers = {
  Accept: "application/vnd.github+json",
  "Content-Type": "application/json",
  "X-GitHub-Api-Version": apiVersion,
  "User-Agent": "unslop/0.4.9",
};
export function authenticateWebhook(body: Uint8Array, signature: string | undefined, secret: string) {
  requireThat(
    secret.length >= 32 && !!signature && equalSecret("sha256=" + mac(secret, body), signature),
    "webhook-signature",
    401,
  );
}
function appToken(app: string, pem: string) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const body =
    encode({ alg: "RS256", typ: "JWT" }) + "." + encode({ iss: app, iat: now - 60, exp: now + 480 });
  return body + "." + createSign("RSA-SHA256").update(body).sign(pem, "base64url");
}
export interface Tokens {
  token(repo: Repo, scope: Permissions): Promise<string>;
}
export class Installation implements Tokens {
  private cache = new Map<string, { value: string; until: number }>();
  constructor(
    private app: string,
    private key: string,
    private request: Request = fetch,
  ) {}
  async token(repo: Repo, scope: Permissions) {
    const name = JSON.stringify([repo.id, repo.installation, scope]);
    const entry = this.cache.get(name);
    if (entry && entry.until > Date.now() + 60_000) return entry.value;
    const id = z.int().positive().parse(Number(repo.id));
    const response = await this.request(
      apiOrigin + "/app/installations/" + repo.installation + "/access_tokens",
      {
        method: "POST",
        headers: { ...headers, Authorization: "Bearer " + appToken(this.app, this.key) },
        body: JSON.stringify({ repository_ids: [id], permissions: scope }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      },
    );
    requireThat(response.status === 201, "installation-denied", 503);
    const result = z
      .object({ token: z.string().min(1), expires_at: z.string() })
      .parse(await response.json());
    this.cache.set(name, { value: result.token, until: Date.parse(result.expires_at) });
    return result.token;
  }
}
const numeric = z.int().positive().transform(String);
const pullSchema = z.object({
  state: z.literal("open"),
  number: z.int().positive(),
  draft: z.boolean(),
  title: z.string(),
  user: z.object({ id: numeric, type: z.string() }),
  head: z.object({ sha: gitSha, ref: z.string(), repo: z.object({ id: numeric }) }),
  base: z.object({ sha: gitSha, ref: z.string(), repo: z.object({ id: numeric }) }),
  mergeable: z.boolean().nullable(),
  merge_commit_sha: gitSha.nullable(),
});
export type Pull = z.infer<typeof pullSchema>;
const reviewSchema = z.object({
  id: numeric,
  user: z.object({ id: numeric, type: z.string() }),
  state: z.string(),
  commit_id: gitSha.nullable(),
  body: z.string().nullish(),
  submitted_at: z.string().nullish(),
});
export type Review = z.infer<typeof reviewSchema>;
const commitSchema = z.object({
  sha: gitSha,
  tree: z.object({ sha: gitSha }),
  parents: z.array(z.object({ sha: gitSha })),
  message: z.string(),
});
export type Commit = z.infer<typeof commitSchema>;
export class GitHub implements Actions {
  constructor(
    readonly tokens: Tokens,
    private request: Request = fetch,
  ) {}
  async call(
    repo: Repo,
    path: string,
    permissions: Permissions,
    method = "GET",
    body?: unknown,
    beforeSend?: () => void,
  ): Promise<unknown> {
    requireThat(
      (path === "" || path.startsWith("/")) && !path.split("/").includes("..") && !/[\\#]/.test(path),
      "api-path",
    );
    const token = await this.tokens.token(repo, permissions);
    beforeSend?.();
    const response = await this.request(apiOrigin + "/repos/" + repo.name + path, {
      method,
      headers: { ...headers, Authorization: "Bearer " + token },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new LineError("github-" + response.status, 503);
    if (response.status === 204) return undefined;
    return response.json();
  }
  async pages<T>(repo: Repo, path: string, scope: Permissions, schema: z.ZodType<T>) {
    const results: T[] = [];
    for (let page = 1; page <= 1000; page++) {
      const data = await this.call(
        repo,
        path + (path.includes("?") ? "&" : "?") + "per_page=100&page=" + page,
        scope,
      );
      const batch = z.array(schema).parse(data);
      results.push(...batch);
      if (batch.length < 100) return results;
    }
    throw new LineError("pagination-incomplete", 503);
  }
  async dispatch(observer: Observer, execution: string) {
    const file = observer.workflow.split("/").at(-1)!;
    const value = await this.call(
      observer,
      "/actions/workflows/" + file + "/dispatches",
      { actions: "write" },
      "POST",
      {
        ref: observer.ref.replace(/^refs\/(heads|tags)\//, ""),
        inputs: { execution },
      },
    );
    return z.object({ workflow_run_id: numeric }).safeParse(value).data?.workflow_run_id;
  }
  async attempt(observer: Observer, id: string): Promise<Attempt> {
    const path = "/actions/runs/" + githubId.parse(id) + "/attempts/1";
    const run = attemptSchema.parse(await this.call(observer, path, { actions: "read" }));
    const jobs: Attempt["jobs"] = [];
    let total: number | undefined;
    for (let page = 1; page <= 1000; page++) {
      const result = jobPage.parse(
        await this.call(observer, path + "/jobs?per_page=100&page=" + page, { actions: "read" }),
      );
      total ??= result.total_count;
      requireThat(total === result.total_count, "pagination-changed", 503);
      jobs.push(...result.jobs);
      if (jobs.length === total) break;
      requireThat(result.jobs.length > 0 && jobs.length < total, "pagination-incomplete", 503);
    }
    requireThat(jobs.length === total && distinct(jobs.map((j) => j.id)), "pagination-incomplete", 503);
    return { run, jobs };
  }
  async commit(repo: Repo, sha: string): Promise<Commit> {
    const result = commitSchema.parse(
      await this.call(repo, "/git/commits/" + gitSha.parse(sha), { contents: "read" }),
    );
    requireThat(result.sha === sha, "commit-mismatch");
    return result;
  }
  async ref(repo: Repo, ref: string) {
    requireThat(/^heads\/[a-zA-Z0-9/_-][a-zA-Z0-9_./-]*$/.test(ref), "bad-ref");
    const value = await this.call(repo, "/git/ref/" + ref, { contents: "read" });
    return z
      .object({
        ref: z.literal("refs/" + ref),
        object: z.object({ sha: gitSha, type: z.literal("commit") }),
      })
      .parse(value).object.sha;
  }
  async pull(repo: Policy["product"], pr: number) {
    const p = pullSchema.parse(
      await this.call(repo, "/pulls/" + z.int().positive().parse(pr), { pull_requests: "read" }),
    );
    requireThat(
      p.number === pr &&
        !p.draft &&
        p.base.repo.id === repo.id &&
        p.head.repo.id === repo.id &&
        p.base.ref === repo.branch,
      "wrong-product-or-fork",
    );
    return p;
  }
  async candidate(repo: Policy["product"], pr: number) {
    const pull = await this.pull(repo, pr);
    const [current, head, compare] = await Promise.all([
      this.ref(repo, "heads/" + repo.branch),
      this.commit(repo, pull.head.sha),
      this.call(repo, "/compare/" + pull.base.sha + "..." + pull.head.sha + "?per_page=1", {
        contents: "read",
      }),
    ]);
    const comparison = z
      .object({ status: z.literal("ahead"), merge_base_commit: z.object({ sha: gitSha }) })
      .parse(compare);
    requireThat(
      current === pull.base.sha && comparison.merge_base_commit.sha === current,
      "branch-out-of-date",
      409,
    );
    requireThat(pull.mergeable !== false, "unmergeable", 409);
    if (pull.merge_commit_sha && pull.mergeable) {
      const prospective = await this.commit(repo, pull.merge_commit_sha);
      requireThat(
        prospective.parents[0]?.sha === current &&
          prospective.parents[1]?.sha === head.sha &&
          prospective.tree.sha === head.tree.sha,
        "prospective-tree-mismatch",
        409,
      );
    } else throw new LineError("awaiting-merge-tree", 503);
    return { pull, base: current, head: head.sha, tree: head.tree.sha };
  }
  async reviews(repo: Repo, pr: number) {
    const reviews = await this.pages(
      repo,
      "/pulls/" + z.int().positive().parse(pr) + "/reviews",
      { pull_requests: "read" },
      reviewSchema,
    );
    requireThat(distinct(reviews.map((r) => r.id)), "reviews-changed", 503);
    return reviews;
  }
  async publish(
    policy: Policy,
    sha: string,
    execution: string,
    state: "pending" | "success" | "failure",
    previous?: string,
  ) {
    const path = "/check-runs" + (previous ? "/" + githubId.parse(previous) : "");
    const result = await this.call(policy.product, path, { checks: "write" }, previous ? "PATCH" : "POST", {
      name: checkName,
      ...(!previous ? { head_sha: gitSha.parse(sha) } : {}),
      external_id: execution,
      ...(state === "pending" ? { status: "in_progress" } : { status: "completed", conclusion: state }),
    });
    const run = z
      .object({
        id: numeric,
        app: z.object({ id: numeric }),
        head_sha: gitSha,
        external_id: z.string(),
        name: z.string(),
        status: z.literal(state === "pending" ? "in_progress" : "completed"),
        conclusion: state === "pending" ? z.nullish(z.literal(null)) : z.literal(state),
      })
      .parse(result);
    requireThat(
      run.app.id === policy.app &&
        run.name === checkName &&
        run.head_sha === sha &&
        run.external_id === execution &&
        (!previous || run.id === previous),
      "unexpected-check-source",
    );
    return run.id;
  }
  async squash(repo: Repo, pull: Pull, title: string, authorize: () => void) {
    requireThat(pull.title === title && !/[\r\n]/.test(title), "title-mismatch");
    const result = await this.call(
      repo,
      "/pulls/" + pull.number + "/merge",
      { contents: "write", pull_requests: "write" },
      "PUT",
      {
        sha: pull.head.sha,
        merge_method: "squash",
        commit_title: title,
        commit_message: "",
      },
      authorize,
    );
    return z.object({ merged: z.literal(true), sha: gitSha }).parse(result).sha;
  }
  async protections(policy: Policy) {
    const repo = policy.product;
    const project = z
      .object({
        id: numeric,
        private: z.literal(true),
        allow_squash_merge: z.literal(true),
        squash_merge_commit_title: z.literal("PR_TITLE"),
        squash_merge_commit_message: z.literal("BLANK"),
      })
      .parse(await this.call(repo, "", { metadata: "read" }));
    requireThat(project.id === repo.id, "repository-mismatch");
    const p = z
      .object({
        enforce_admins: z.object({ enabled: z.literal(true) }),
        allow_force_pushes: z.object({ enabled: z.literal(false) }),
        allow_deletions: z.object({ enabled: z.literal(false) }),
        restrictions: z.object({
          users: z.array(z.unknown()).length(0),
          teams: z.array(z.unknown()).length(0),
          apps: z.array(z.object({ id: numeric })).length(1),
        }),
        required_status_checks: z.object({
          strict: z.literal(true),
          checks: z.array(z.object({ context: z.string(), app_id: z.number().nullable() })),
        }),
      })
      .parse(
        await this.call(repo, "/branches/" + encodeURIComponent(repo.branch) + "/protection", {
          administration: "read",
        }),
      );
    const matches = p.required_status_checks.checks.filter((c) => c.context === checkName);
    requireThat(
      matches.length === 1 &&
        String(matches[0]!.app_id) === policy.app &&
        p.restrictions.apps[0]!.id === policy.app,
      "unprotected-source",
    );
  }
}
