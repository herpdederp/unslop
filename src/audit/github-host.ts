// This module also runs directly in the dependency-free Node 24 exporter.
export function validHostname(value: string) {
  return (
    typeof value === "string" &&
    value.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(value)
  );
}

export function githubSource(feed: { hostname?: string; repository: string }, number: number) {
  const host = feed.hostname?.toLowerCase();
  const prefix = host && host !== "github.com" ? host + "/" : "";
  return "github:" + prefix + feed.repository + "#" + number;
}

// Match full URLs for this server only. A foreign URL must never be
// reinterpreted as a local short reference.
export function hostPattern(pattern: RegExp, hostname = "github.com") {
  if (!validHostname(hostname)) throw new Error("Invalid GitHub hostname");
  return new RegExp(
    pattern.source.replaceAll("github\\.com", hostname.replaceAll(".", "\\.")),
    pattern.flags,
  );
}
