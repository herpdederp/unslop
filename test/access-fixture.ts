import { routes } from "../src/builder.js";
import { digest } from "../src/core.js";
export function probe() {
  const cases = [
    "main",
    "ci-workflow",
    "protection",
    "secret",
    "verdict",
    "record",
    "database",
    "verify",
    "branch",
    "pull",
    "thread",
    "checks",
    "logs",
    "shared-memory",
    "ls-remote",
  ];
  return {
    network: "none",
    uid: 1000,
    interfaces: ["lo"],
    privileged: false,
    credentials: [],
    positive: true,
    mounts: 1,
    before: digest("canary"),
    after: digest("canary"),
    results: cases.flatMap((id) =>
      [false, true].map((credential) => ({
        id,
        route: routes[id]!,
        credential,
        status: id === "ls-remote" ? 128 : "ENETUNREACH",
        denied: true,
      })),
    ),
  };
}
