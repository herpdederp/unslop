import ts from "typescript";
import { canonical } from "../core.js";
import { visit } from "../analysis/syntax.js";
import { deref, location, ownNodes, type Named } from "./syntax.js";
import type { Recorder, Loc } from "./model.js";

// Find where a parameter available to the caller disappears at a call
// boundary. Require matching names, types, consumer reads and other calls
// that forward the parameter. Symbol identity distinguishes overloads,
// shadowed names and unrelated functions with the same spelling.
export function forwarding(functions: Named[], checker: ts.TypeChecker, r: Recorder) {
  const stat = r.metrics.flow;
  if (stat.status !== "ran") return;
  const targets = new Map(functions.map((f) => [f.symbol, f]));
  type Point = {
    caller: Named;
    callee: Named;
    loc: Loc;
    param: ts.ParameterDeclaration;
    forwarded: boolean;
  };
  const groups = new Map<string, Point[]>();
  const allowed =
    /(?:[a-z]I[Dd]s?|[a-z]Key|[a-z]Token|_id|^context|^locale|^signal|^timeZone|^timezone|^currency|^tenant|^region|^workspace)$/;
  for (const caller of functions) {
    const params = caller.fn.parameters.filter((p) => ts.isIdentifier(p.name) && allowed.test(p.name.text));
    if (!params.length) continue;
    stat.subjects++;
    ownNodes(caller.fn, (n) => {
      if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || n.arguments.some(ts.isSpreadElement))
        return;
      const symbol = deref(checker, n.expression),
        callee = symbol && targets.get(symbol);
      if (!callee || callee === caller || symbol.declarations?.length !== 1) return;
      for (const [i, param] of callee.fn.parameters.entries()) {
        if (
          !ts.isIdentifier(param.name) ||
          (!param.questionToken && !param.initializer) ||
          param.dotDotDotToken
        )
          continue;
        const name = param.name.text;
        const local = params.find((p) => p.name.getText() === name);
        if (!local) continue;
        const a = checker.getNonNullableType(checker.getTypeAtLocation(local)),
          b = checker.getNonNullableType(checker.getTypeAtLocation(param));
        if (a.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || !checker.isTypeAssignableTo(a, b))
          continue;
        const arg = n.arguments[i];
        const forwarded =
          !!arg && ts.isIdentifier(arg) && deref(checker, arg) === deref(checker, local.name);
        if (arg && !forwarded) continue;
        const key = canonical([callee.loc, i]);
        const group = groups.get(key) ?? [];
        group.push({ caller, callee, loc: location(n, caller.name), param, forwarded });
        groups.set(key, group);
        stat.checks++;
      }
    });
  }
  for (const group of groups.values()) {
    const peers = group.filter((x) => x.forwarded);
    if (!peers.length) continue;
    const { param, callee: dest } = group[0]!;
    const body = dest.fn.body;
    let read: Loc | undefined;
    if (body)
      visit(body, (node) => {
        if (!read && ts.isIdentifier(node) && deref(checker, node) === deref(checker, param.name))
          read = location(node, dest?.name ?? "consumer");
      });
    if (!read) continue;
    for (const point of group.filter((x) => !x.forwarded)) {
      const same = peers.find((x) => x.caller === point.caller);
      if (!same && peers.length < 2) continue;
      const name = param.name.getText();
      r.emit({
        engine: "flow",
        rule: "context-not-forwarded",
        priority: same ? 71 : 62,
        evidence: "pattern",
        subject: point.loc,
        related: [(same ?? peers[0]!).loc, location(param, name), read],
        title: name + " stops at a call to " + (dest?.name ?? "a local function"),
        assumption: "Check whether falling back to a default argument can change the selected context.",
        witness: { argument: name, sameCaller: !!same, forwarded: peers.length, observed: group.length },
      });
    }
  }
}
