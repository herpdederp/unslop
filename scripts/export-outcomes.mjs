// GitHub access is confined to this optional exporter. Audits consume local JSON.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { validHostname } from "../src/audit/github-host.ts";
import { threadSnapshot } from "./review-threads.mjs";

const usage =
  "node scripts/export-outcomes.mjs --repo OWNER/REPO --branch NAME --from YYYY-MM-DD --through UTC_TIMESTAMP --out NEW_DIR [--hostname HOST] [--include-private | --allow-private] [--progress] [--review-threads]";

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

function instant(value, end = false) {
  if (/^\d{4}-\d\d-\d\d$/.test(value)) value += end ? "T23:59:59Z" : "T00:00:00Z";
  const ms = Date.parse(value);
  requireThat(
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.000)?Z$/.test(value) &&
      Number.isFinite(ms) &&
      new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19),
    "Expected a UTC date or UTC timestamp with whole seconds and Z",
  );
  return ms;
}

function query(pr) {
  // A PR can merge long after creation. Read every page in creation order,
  // independent of later edits and the search API's result cap.
  const connection = pr ? "pullRequests(states:MERGED,baseRefName:$branch," : "issues(";
  const fields = pr
    ? `baseRefName mergedAt mergeCommit { oid } author { __typename login }
       labels(first:100) { totalCount nodes { name } }`
    : "createdAt";
  return `query($owner:String!, $name:String!, $ref:String!, $cursor:String ${pr ? ", $branch:String!" : ""}) {
    repository(owner:$owner,name:$name) {
      nameWithOwner visibility ref(qualifiedName:$ref) { name }
      records: ${connection}orderBy:{field:CREATED_AT,direction:DESC},first:100,after:$cursor) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { number title body lastEditedAt ${fields} }
      }
    }
  }`;
}

function github(document, variables, hostname) {
  try {
    const bytes = execFileSync("gh", ["api", "graphql", "--hostname", hostname, "--input", "-"], {
      input: JSON.stringify({ query: document, variables }),
      stdio: "pipe",
      timeout: 90000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return JSON.parse(bytes.toString());
  } catch {
    // Avoid printing untrusted issue text or credential-bearing diagnostics.
    throw new Error("GitHub request failed. Check gh auth status, rate limits and repository access.");
  }
}

function publisher(pr) {
  const { number, mergedAt, mergeCommit, author, labels } = pr;
  const login = author?.__typename === "Bot" ? "app/" + author.login : author?.login;
  requireThat(
    author === null || (author?.login && /^[a-z0-9][a-z0-9_./-]{0,95}(?:\[bot\])?$/i.test(login)),
    "Invalid author on PR #" + number,
  );
  requireThat(
    Array.isArray(labels?.nodes) &&
      labels.nodes.length === labels.totalCount &&
      labels.nodes.every(
        (l) =>
          typeof l?.name === "string" &&
          l.name.trim() === l.name &&
          l.name.length &&
          l.name.length <= 256 &&
          !/[\r\n\0]/.test(l.name),
      ),
    "Missing, truncated or invalid labels on PR #" + number,
  );
  return {
    number,
    mergedAt,
    mergeCommit,
    author: author === null ? null : { login },
    labels: labels.nodes,
  };
}

export function snapshot(
  {
    repo,
    branch,
    from,
    through,
    hostname = "github.com",
    "include-private": includePrivate,
    "allow-private": allowPrivate,
    progress,
    "review-threads": threads = false,
  },
  request = github,
) {
  requireThat(validHostname(hostname), "Expected a bare GitHub hostname");
  hostname = hostname.toLowerCase();
  requireThat(
    /^[a-z0-9][a-z0-9-]{0,99}\/[a-z0-9_.-]{1,100}$/i.test(repo) &&
      !/\/\.{1,2}$/.test(repo) &&
      branch &&
      branch.length <= 1024 &&
      !/[\x00-\x20\x7f]/.test(branch),
    usage,
  );
  const first = instant(from);
  const last = instant(through, true);
  requireThat(first <= last && last <= Date.now(), "Reversed or future observation window");
  const [owner, name] = repo.split("/");
  const numbers = new Set();
  const merges = new Map();
  const pullRequests = [],
    issues = [],
    attribution = [];
  for (const pr of [true, false]) {
    const document = query(pr);
    const cursors = new Set();
    let cursor = null,
      total,
      count = 0,
      previous = Infinity;
    for (;;) {
      const result = request(
        document,
        {
          owner,
          name,
          ref: "refs/heads/" + branch,
          ...(pr && { branch }),
          cursor,
        },
        hostname,
      );
      const source = result?.data?.repository;
      requireThat(
        !result?.errors?.length &&
          (source?.visibility === "PUBLIC" ||
            ((includePrivate === true || allowPrivate === true) &&
              ["PRIVATE", "INTERNAL"].includes(source?.visibility))) &&
          source.nameWithOwner.toLowerCase() === repo.toLowerCase() &&
          source.ref?.name === branch,
        "GitHub did not return the requested public repository and branch. For internal or private data, use --allow-private.",
      );
      const { totalCount, nodes, pageInfo } = source.records;
      total ??= totalCount;
      requireThat(Array.isArray(nodes), "Missing GitHub page");
      count += nodes.length;
      const more = count < total;
      requireThat(
        Number.isSafeInteger(total) &&
          totalCount === total &&
          count <= total &&
          (nodes.length > 0 || total === 0) &&
          pageInfo?.hasNextPage === more,
        "Incomplete or changing GitHub page. Retry the export.",
      );
      if (progress)
        console.error((pr ? "Pull requests" : "Issues") + " · " + count + "/" + total + " read");
      for (const item of nodes) {
        const { number, title, body, lastEditedAt } = item;
        requireThat(
          Number.isSafeInteger(number) && number > 0 && !numbers.has(number),
          "Invalid or repeated GitHub number",
        );
        numbers.add(number);
        const event = instant(pr ? item.mergedAt : item.createdAt);
        if (pr) requireThat(item.baseRefName === branch, "Unexpected GitHub PR branch");
        else {
          requireThat(event <= previous, "Unexpected GitHub issue order");
          previous = event;
        }
        if (event < first || event > last) continue;
        requireThat(
          typeof title === "string" &&
            title.length &&
            title.length <= 1024 &&
            !/[\r\n]/.test(title) &&
            (body === null || (typeof body === "string" && body.length <= 262144)),
          "Invalid GitHub text for #" + number,
        );
        if (lastEditedAt !== null) instant(lastEditedAt);
        const record = { number, title, body, lastEditedAt };
        if (pr) {
          const { mergeCommit, mergedAt, baseRefName } = item;
          const sha = mergeCommit?.oid;
          requireThat(/^[0-9a-f]{40}$/.test(sha), "Missing or invalid merge SHA on PR #" + number);
          requireThat(
            !merges.has(sha),
            `PRs #${merges.get(sha)} and #${number} share a merge SHA. Review the collision.`,
          );
          merges.set(sha, number);
          pullRequests.push({ ...record, mergedAt, baseRefName, mergeCommit });
          attribution.push(publisher(item));
        } else issues.push({ ...record, createdAt: item.createdAt });
      }
      if (!pageInfo.hasNextPage || (!pr && previous < first)) break;
      cursor = pageInfo.endCursor;
      requireThat(
        typeof cursor === "string" && cursor && !cursors.has(cursor),
        "Missing or repeated page cursor",
      );
      cursors.add(cursor);
    }
  }
  const byNumber = (a, b) => a.number - b.number;
  const outcomes = {
    hostname,
    repository: repo,
    branch,
    from: new Date(first).toISOString(),
    through: new Date(last).toISOString(),
    pullRequests: pullRequests.sort(byNumber),
    issues: issues.sort(byNumber),
  };
  return {
    outcomes,
    attribution: attribution.sort(byNumber),
    ...(threads === true && {
      reviewThreads: threadSnapshot(outcomes, request, includePrivate === true || allowPrivate === true),
    }),
  };
}

if (import.meta.main) {
  try {
    const str = { type: "string" };
    const { values } = parseArgs({
      options: {
        repo: str,
        branch: str,
        from: str,
        through: str,
        out: str,
        hostname: str,
        "allow-private": { type: "boolean" },
        "include-private": { type: "boolean" },
        progress: { type: "boolean" },
        "review-threads": { type: "boolean" },
      },
    });
    requireThat(values.repo && values.branch && values.from && values.through && values.out, usage);
    requireThat(!existsSync(values.out), "Choose a new output directory");
    const { outcomes, attribution, reviewThreads } = snapshot(values);
    mkdirSync(values.out, { mode: 0o700 });
    for (const [file, data] of [
      ["github-outcomes.json", outcomes],
      ["github-prs.json", attribution],
      ...(reviewThreads ? [["github-review-threads.json", reviewThreads]] : []),
    ])
      writeFileSync(join(values.out, file), JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600 });
    console.log(`Exported ${attribution.length} merged PRs and ${outcomes.issues.length} issues.`);
    if (reviewThreads) {
      const complete = reviewThreads.pullRequests.filter((pr) => pr.status === "complete").length;
      console.log(
        `Review threads at ${reviewThreads.capturedAt} · ${complete}/${attribution.length} PRs complete.`,
      );
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
