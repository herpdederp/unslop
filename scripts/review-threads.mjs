// Only metadata from the first comment is needed to build a discussion link.
// Keep author names, comment text, diffs and review decisions out of this query.
const query = `query($owner:String!, $name:String!, $number:Int!, $cursor:String) {
  repository(owner:$owner,name:$name) {
    nameWithOwner visibility
    pullRequest(number:$number) {
      number baseRefName mergeCommit { oid }
      reviewThreads(first:100,after:$cursor) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { id path isResolved isOutdated comments(first:1) { nodes { fullDatabaseId } } }
      }
    }
  }
}`;

function collect(pr, scope, request, allowPrivate) {
  const { hostname, repository, branch } = scope;
  const [owner, name] = repository.split("/");
  const {
    number,
    mergedAt,
    mergeCommit: { oid },
  } = pr;
  const seen = new Set(),
    cursors = new Set(),
    ids = new Set(),
    unresolved = [];
  let total = null,
    cursor = null,
    observed = 0;
  const result = (status) => ({ number, mergedAt, oid, status, observed, total, unresolved });
  // Ten pages bound the optional cost per landing. Never report a partial
  // observation as a PR without unresolved discussion.
  for (let page = 0; page < 10; page++) {
    let response;
    try {
      response = request(query, { owner, name, number, cursor }, hostname);
    } catch {
      break;
    }
    const repo = response?.data?.repository;
    const current = repo?.pullRequest,
      group = current?.reviewThreads;
    if (
      response?.errors?.length ||
      typeof repo?.nameWithOwner !== "string" ||
      repo.nameWithOwner.toLowerCase() !== repository.toLowerCase() ||
      !(
        repo.visibility === "PUBLIC" ||
        (allowPrivate === true && ["PRIVATE", "INTERNAL"].includes(repo.visibility))
      ) ||
      current?.number !== number ||
      current.baseRefName !== branch ||
      current.mergeCommit?.oid !== oid ||
      !Array.isArray(group?.nodes) ||
      group.nodes.length > 100 ||
      !Number.isSafeInteger(group.totalCount) ||
      group.totalCount < 0 ||
      (total !== null && total !== group.totalCount)
    )
      break;
    total = group.totalCount;
    const more = observed + group.nodes.length < total;
    if (
      observed + group.nodes.length > total ||
      more !== group.pageInfo?.hasNextPage ||
      (more && !group.nodes.length)
    )
      break;
    for (const thread of group.nodes) {
      if (
        typeof thread?.id !== "string" ||
        !thread.id ||
        seen.has(thread.id) ||
        typeof thread.isResolved !== "boolean"
      )
        return result("partial");
      seen.add(thread.id);
      if (!thread.isResolved) {
        const value = thread.comments?.nodes?.[0]?.fullDatabaseId;
        const comment = Number.isSafeInteger(value) ? String(value) : value;
        if (
          typeof comment !== "string" ||
          !/^[1-9]\d{0,18}$/.test(comment) ||
          ids.has(comment) ||
          typeof thread.path !== "string" ||
          !thread.path ||
          thread.path.length > 4096 ||
          /[\x00-\x1f]/.test(thread.path) ||
          typeof thread.isOutdated !== "boolean"
        )
          return result("partial");
        ids.add(comment);
        unresolved.push({ path: thread.path, comment, outdated: thread.isOutdated });
      }
      observed++;
    }
    if (!more) return result("complete");
    cursor = group.pageInfo.endCursor;
    if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
  }
  return result(total === null ? "unavailable" : "partial");
}

export function threadSnapshot(outcomes, request, allowPrivate) {
  const { repository, hostname = "github.com", branch, from, through } = outcomes;
  const scope = { repository, hostname, branch, from, through };
  const pullRequests = outcomes.pullRequests.map((pr) => collect(pr, scope, request, allowPrivate));
  return { version: 1, ...scope, capturedAt: new Date().toISOString(), pullRequests };
}
