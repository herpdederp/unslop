import { runInNewContext } from "node:vm";

// The DOM members that the report's script uses, so it can run without a browser.
class Stub {
  textContent = "";
  children: Stub[] = [];
  style = {};
  className = "";
  open = false;
  ontoggle?: () => void;
  expand() {
    this.open = true;
    this.ontoggle!();
  }
  *descendants(): Generator<Stub> {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
  selectedIndex = 0;
  onchange?: () => void;
  oninput?: () => void;
  constructor(
    readonly id = "",
    public value = "",
  ) {}
  get selectedOptions() {
    return this.children;
  }
  append(...nodes: Stub[]) {
    this.children.push(...nodes);
  }
  prepend(...nodes: Stub[]) {
    this.children.unshift(...nodes);
  }
  replaceChildren(...nodes: Stub[]) {
    this.children = nodes;
  }
  setAttribute() {}
  addEventListener() {}
}

// Run the report's script and return the elements it looked up, by ID.
export function render(html: string) {
  const [, data, script] = /id="report">(.*?)<\/script>\s*<script>(.*)<\/script>/s.exec(html) ?? [];
  // A browser preselects the first signal. The other filters start on an empty value.
  const nodes = new Map([["factoryMetric", new Stub("factoryMetric", "blocked")]]);
  const document = {
    getElementById: (id: string) => nodes.get(id) ?? nodes.set(id, new Stub(id)).get(id),
    createElement: () => new Stub(),
  };
  document.getElementById("report")!.textContent = data!;
  runInNewContext(script!, { document });
  return nodes;
}
