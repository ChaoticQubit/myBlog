import { invariant } from "./invariant";

export type Ridge = { outline: string; hatch: string; weight: number };
export type Engraving = { sky: readonly string[]; ridges: readonly Ridge[]; birds: string };

const SEED = 1254;
const FIRST_NODE_X = 8;
const LAST_NODE_X = 355;

function rng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

function round(value: number, digits = 2): string {
  return String(Number(value.toFixed(digits)));
}

/**
 * Builds the hatched mountain drawing from a fixed seed.
 * Pure and deterministic: every call returns identical path data.
 */
export function buildEngraving(): Engraving {
  const next = rng(SEED);
  const sky: string[] = [];
  for (let i = 0; i < 55; i++) {
    const x = next() * 330;
    const y = 30 + next() * 85;
    sky.push(`M${round(x)} ${round(y)}h${round(next() * 55)}`);
  }
  const ridges: Ridge[] = [];
  for (let j = 0; j < 4; j++) {
    const nodes: [number, number][] = [];
    let drift = 0;
    for (let x = FIRST_NODE_X; x < LAST_NODE_X; x++) {
      drift = 0.88 * drift + (next() - 0.5) * 3;
      let h = 92 + j * 20 + 18 * Math.sin(x / 39 + 1.65 * j) + 6 * Math.cos(x / 13) + drift;
      if (j === 0) {
        h =
          112 -
          Math.max(0, 58 - Math.abs(x - 141) * 0.67, 35 - Math.abs(x - 182) * 0.61) +
          drift +
          Math.sin(x / 8) * 3;
      }
      nodes.push([x, h]);
    }
    const outline = `M${nodes.map(([x, h]) => `${x},${round(h)}`).join("L")}V210H8Z`;
    let hatch = "";
    for (const [x, h] of nodes) {
      const leftIndex = Math.max(0, x - 15);
      const left = nodes[leftIndex];
      invariant(left !== undefined, "hatch reference node exists");
      const length = Math.max(0, 12 + h - left[1] + j * 7) * next() * 1.9;
      if (next() < 0.13) continue;
      hatch += `M${x},${round(h)}l${round(-length * 0.4)},${round(length)}`;
      if (j === 3 && next() < 0.25) {
        const n = next() * 26 + 5;
        hatch += `M${x},${round(h)}v-${round(n)}`;
        for (let m = 4; m < n; m += 2) {
          hatch += `M${round(x - m * 0.18)},${round(h - n + m, 1)}l${round(m * 0.18)},-2 ${round(m * 0.18)},2`;
        }
      }
    }
    ridges.push({ outline, hatch, weight: Number((0.48 + j * 0.19).toFixed(2)) });
  }
  const birds = "M61 64q4-2 7 1 3-6 8-6M80 48q4-1 7 2 2-5 6-5M98 60q4-2 6 0 1-4 5-5";
  return { sky, ridges, birds };
}
