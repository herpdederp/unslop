import { hostPattern } from "./github-host.js";

const uncertain =
  /\b(?:not|never|no|without|example|sample|unrelated|unconfirmed|hypothetical|pre[- ]?existing|predates?|before|already|possible|possibly|might|could|would|if|suspect(?:ed)?|ruled out|unlikely|unaffected|maybe|perhaps)\b/i;

// Keep prose around inline identifiers. Never search inside code, link text
// or an arbitrary URL for otherwise plausible references. For a Markdown
// link the destination must identify the same PR as any number in its label.
export function linksFor(hostname = "github.com") {
  return {
    root: "https://" + hostname,
    reference: hostPattern(reference, hostname),
    markdown: hostPattern(
      /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull\/[1-9]\d{0,14}|commit\/[a-f0-9]{40})$/i,
      hostname,
    ),
    angle: hostPattern(/<(https:\/\/github\.com\/[^\s<>]+)>/gi, hostname),
    closing: hostPattern(
      /^(?:[-*] )?(?:fix(?:es|ed)?|clos(?:e|es|ed)|resolv(?:e|es|ed))[: ]+(?:(?:([\w.-]+\/[\w.-]+))?#|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/)([1-9]\d{0,14})[.!]?$/i,
      hostname,
    ),
  };
}
type Links = ReturnType<typeof linksFor>;

function prose(line: string, links: Links) {
  return line
    .replace(/(?<!\x60)(\x60{1,2})(?!\x60)[^\x60]+\1(?!\x60)/g, "…")
    .replace(/\[([^\]\[]*)\]\(([^()\s]+)\)/g, (_, label: string, href: string) => {
      const url = href.startsWith("/") ? links.root + href : href;
      const local = links.markdown.exec(url);
      if (!local || uncertain.test(label) || /["“”‘’'…?/]|\b(?:issue|ticket)\b/i.test(label)) return "…";
      for (const id of label.matchAll(/(?:#|\b(?:PR|pull request) |^)(\d+)/gi)) {
        if (local[1] !== "pull/" + id[1]) return "…";
      }
      return url;
    })
    .replace(links.angle, "$1")
    .replace(/(?<=\w)['’]s\b/g, "s")
    .replace(/\b(PR|pull request) ([1-9]\d{0,14})(?=$|[\s.,;:!)])/gi, "$1 #$2");
}

// Inspect only short, unquoted prose. Templates, copied text and speculative
// references are particularly noisy in both issue and pull request bodies.
export function* claims(
  record: { title: string; body?: string | null },
  links: Links = linksFor(),
  closure = false,
) {
  const lines = [record.title, ...(record.body ?? "").split(/\r?\n/)];
  let fence = "";
  let comment = false;
  let quoted = false;
  for (const line of lines) {
    if (comment || line.includes("<!--")) {
      comment = line.lastIndexOf("-->") < line.lastIndexOf("<!--") || !line.includes("-->");
      continue;
    }
    const delimiter = /^\s*(~{3,}|\x60{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter.startsWith(fence)) fence = "";
      continue;
    }
    if (fence || /^(?:\s*>|\s{4}|\t)/.test(line) || line.length > 1024) continue;
    if (quoted || /<(?:pre|blockquote|code)\b/i.test(line)) {
      quoted = !/<\/(?:pre|blockquote|code)>/i.test(line);
      continue;
    }
    if (/\x60\s*(?:not|never|no|without|unrelated)\s*\x60/i.test(line)) continue;
    const text = prose(line.trim(), links);
    if (/["“”‘’'\x60?]|\]\(/.test(text)) continue;
    // The closure parser accepts only a complete closing directive. A word such
    // as "example" in the owner of an issue URL is not a qualification.
    if (!closure && uncertain.test(text.replace(links.reference, ""))) continue;
    yield text;
  }
}

// Require the entire reference, including repository on qualified links.
// A bare SHA must contain all 40 hex digits. Never match a fragment of a
// different URL, foreign owner/repo#N, or abbreviated hash.
export const reference =
  /(?<![\w/.:#-])(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull\/([1-9]\d{0,14})|commit\/([a-f0-9]{40}))|(?:([\w.-]+\/[\w.-]+))?#([1-9]\d{0,14})|([a-f0-9]{40}))(?=$|[\s.,;:!)])/gi;
