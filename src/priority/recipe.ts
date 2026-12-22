import type { Group } from "./scorer.js";
import type { Recipe } from "./train.js";
import type { Evidence } from "../defect-model/evidence.js";

const fields = (group: Group, names: string) =>
  names
    .trim()
    .split(/\s+/)
    .map((name): [Group, string] => [group, name]);
const change = fields(
  "change",
  "lines added files title body existing.lines existing.del new.lines tests.lines tests.del support.lines support.del extra.lines extra.del existing.n new.n tests.n support.n extra.n existing.chars existing.left new.chars tests.chars tests.left " +
    "edit.replaced edit.changed edit.pure edit.touched file.config.n file.config.add file.config.rem file.common.n file.generated.add file.docs.n file.style.n file.resource.n file.edited file.removed file.root file.depth file.dir file.ext file.paths",
);
const volume = fields("volume", "existing.tokens existing.replaced new.tokens edit.words edit.source");
const message = fields(
  "message",
  "title.distinct body.distinct path.distinct path.body path.title " +
    "subject.cond subject.infra subject.deps subject.maintenance subject.bound subject.feature subject.tooling subject.ticket subject.code subject.follow subject.version subject.problem subject.num details.problem details.issue details.num details.cases details.code details.follow",
);
const relationships = fields("code", "note.distinct note.title note.body inTitle prod.title prod.body");
const code = fields(
  "code",
  "deltaAtoms deltaOps deltaShapes kind.branch kind.write kind.empty kind.compare kind.error kind.key existing.incoming existing.dropped new.incoming " +
    "prod.distinct del.distinct edit.active edit.acted edit.task edit.static add.names add.syntax add.operators add.guard add.shape add.roles add.sub add.effect",
);
const tests = fields(
  "tests",
  "inTests tests.distinct prod.tests tests.title tests.body note.tests test.expect test.suite test.mocks test.edge test.wasexpect test.wassuite test.wasmocks test.wasedge",
);

export function indicators(evidence: Evidence) {
  const counts: Record<string, number> = {
    "rule.blocking": evidence.blocking,
    "rule.total": evidence.total,
  };
  for (const flag of [...evidence.flags, ...evidence.kinds]) counts["rule." + flag] = 1;
  return counts;
}

export function recipes(findings: string[]) {
  const flags = findings.toSorted().map((key): [Group, string] => ["findings", key]);
  const counts = [...change, ...volume],
    language = [...counts, ...message];
  const tokenFields = [...language, ...code, ...tests, ...relationships];
  // Keep all message terms, tests, release notes and identifier overlap.
  // Remove only neighborhoods and operation counts derived from code.
  const lexical = tokenFields.filter(
    ([, k]) =>
      !code.some(([, name]) => name === k) ||
      ["deltaAtoms", "prod.distinct", "del.distinct", "add.names", "add.sub"].includes(k),
  );
  return {
    tokenRisk: { fields: tokenFields, words: true },
    tokenContext: { fields: language, words: true },
    tokenLexical: { fields: lexical, words: true },
    tokenControl: { fields: [...language, ...flags], words: true },
    tokenVolume: { fields: counts, words: false },
    tokenSize: { fields: change, words: false },
    tokenRules: { fields: flags, words: false },
    tokenBaseline: { fields: [...counts, ...flags], words: false },
    tokenCombined: { fields: [...tokenFields, ...flags], words: true },
    tokenCode: {
      fields: [
        ...counts,
        ...code,
        ...tests.filter(([, k]) => !["tests.title", "tests.body", "note.tests"].includes(k)),
      ],
      words: false,
    },
  } satisfies Record<string, Recipe>;
}
export type Variant = keyof ReturnType<typeof recipes>;
