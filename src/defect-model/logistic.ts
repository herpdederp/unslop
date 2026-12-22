// CPU-only ridge logistic regression. The objective is the sum of Bernoulli
// log losses plus lambda / 2 * ||w||², with the intercept left unpenalized.
// Keep features sparse and share matrices between model ablations.
export type Vector = { index: Uint32Array; value: Float64Array };
export type Block = { width: number; rows: Vector[] };
export const lambda = 2;

function dot(x: Float64Array, y: Float64Array) {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i]! * y[i]!;
  return sum;
}
function add(x: Float64Array, y: Float64Array, factor: number) {
  for (let i = 0; i < x.length; i++) x[i] = x[i]! + factor * y[i]!;
}
export function predictRow(blocks: Block[], row: number, w: Float64Array) {
  let score = w[0]!,
    offset = 1;
  for (const { width, rows } of blocks) {
    const { index, value } = rows[row]!;
    for (let j = 0; j < index.length; j++) score += value[j]! * w[offset + index[j]!]!;
    offset += width;
  }
  return 1 / (1 + Math.exp(-score));
}

export function logistic(blocks: Block[], targets: number[]) {
  const n = targets.length,
    positives = targets.reduce((sum, y) => sum + y, 0);
  if (positives === 0 || positives === n) throw new Error("Training requires both outcomes");
  const width = 1 + blocks.reduce((sum, b) => sum + b.width, 0);
  const prior = positives / n;
  // Diagonal of the Hessian at the constant fit as a fixed preconditioner.
  const scale = new Float64Array(width);
  scale[0] = n;
  let offset = 1;
  for (const block of blocks) {
    for (let i = 0; i < n; i++) {
      const { index, value } = block.rows[i]!;
      for (let j = 0; j < index.length; j++) {
        const k = offset + index[j]!;
        scale[k] = scale[k]! + value[j]! ** 2;
      }
    }
    offset += block.width;
  }
  for (let k = 0; k < width; k++)
    scale[k] = 1 / Math.sqrt((k === 0 ? 0 : lambda) + prior * (1 - prior) * scale[k]!);
  function evaluate(x: Float64Array) {
    const w = new Float64Array(width);
    for (let i = 0; i < width; i++) w[i] = x[i]! * scale[i]!;
    const grad = new Float64Array(width);
    let loss = 0;
    for (let j = 1; j < width; j++) {
      grad[j] = lambda * w[j]!;
      loss += (lambda / 2) * w[j]! ** 2;
    }
    // Near the optimum a small improvement can disappear when tens of
    // thousands of terms are added to the loss. Compensated summation
    // keeps the Armijo comparison useful without loosening convergence.
    let correction = 0;
    for (let i = 0; i < n; i++) {
      let z = w[0]!,
        start = 1;
      for (const block of blocks) {
        const { index, value } = block.rows[i]!;
        for (let k = 0; k < index.length; k++) z += w[start + index[k]!]! * value[k]!;
        start += block.width;
      }
      const residual = 1 / (1 + Math.exp(-z)) - targets[i]!;
      const term = Math.max(z, 0) - z * targets[i]! + Math.log1p(Math.exp(-Math.abs(z))) - correction;
      const next = loss + term;
      correction = next - loss - term;
      loss = next;
      grad[0] = grad[0]! + residual;
      start = 1;
      for (const block of blocks) {
        const { index, value } = block.rows[i]!;
        for (let k = 0; k < index.length; k++) {
          const j = start + index[k]!;
          grad[j] = grad[j]! + residual * value[k]!;
        }
        start += block.width;
      }
    }
    for (let j = 0; j < width; j++) grad[j] = grad[j]! * scale[j]!;
    return { x, w, grad, loss };
  }
  const initial = new Float64Array(width);
  initial[0] = Math.log(positives / (n - positives)) / scale[0]!;
  let current = evaluate(initial);
  // Limited-memory BFGS, two-loop recursion and Armijo backtracking.
  const history: { s: Float64Array; y: Float64Array; sy: number; alpha: number }[] = [];
  for (let step = 0; step < 600; step++) {
    const { x, w, grad, loss } = current;
    if (dot(grad, grad) < 1e-9) return { weights: w, loss, steps: step };
    const d = grad.slice();
    for (let i = history.length - 1; i >= 0; i--) {
      const pair = history[i]!;
      pair.alpha = dot(pair.s, d) / pair.sy;
      add(d, pair.y, -pair.alpha);
    }
    const last = history.at(-1);
    if (last) {
      const gamma = last.sy / dot(last.y, last.y);
      for (let j = 0; j < width; j++) d[j] = d[j]! * gamma;
    }
    for (const p of history) add(d, p.s, p.alpha - dot(p.y, d) / p.sy);
    const slope = dot(grad, d);
    if (!(slope > 0)) throw new Error("Invalid logistic search direction");
    let rate = 1;
    for (;;) {
      const trial = x.slice();
      add(trial, d, -rate);
      current = evaluate(trial);
      if (current.loss <= loss - 1e-4 * rate * slope) break;
      rate *= 0.5;
      if (rate < 1e-12) throw new Error("Logistic line search failed");
    }
    const s = current.x.slice(),
      y = current.grad.slice();
    add(s, x, -1);
    add(y, grad, -1);
    const sy = dot(s, y);
    if (sy > 1e-14) {
      history.push({ s, y, sy, alpha: 0 });
      if (history.length > 12) history.shift();
    }
  }
  throw new Error("Logistic fit did not converge");
}
