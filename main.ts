// Nonogram solver for make.fun's nonogram-solver-01 bounty, written for this entry.
//
// The puzzles are planted at random and filtered so that line solving alone cannot finish them:
// on the big tiers a line DP settles almost no cell, so this solver searches instead. Each row
// and column clue is compiled to a small automaton (state = which block we are in and how much
// of it is placed). A backward DP over the automaton gives, for every state, whether the line
// can still be completed in the cells that remain. The search then walks the grid in row-major
// order, cell by cell, keeping every row and column automaton on a completable state, and tries
// first the value that keeps the column's filled-so-far count closest to the share of its
// target total implied by the rows done so far (the planted grids are uniform random, so a
// solution's prefixes track those proportions). All budgets are counted in search nodes, never
// in wall-clock time, and nothing here reads the clock, so two runs on the same input produce
// byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// One clue's automaton. State ids are offset[j] + r for block j with r cells
// placed (offset[j] = sum of (clue[t] + 1) for t < j), plus one final state
// offset[k] for "all blocks placed". From (j, 0) an empty cell stays and a
// filled cell starts block j; inside a block only filled cells advance; the
// state (j, clue[j]) accepts only the gap cell, moving to (j + 1, 0).
// ---------------------------------------------------------------------------
interface Auto {
  S: number;
  nextF: Int32Array;
  nextE: Int32Array;
  can: Uint8Array; // can[state * (maxRem + 1) + rem]: completable with rem cells left
  stride: number;
}

function buildAuto(clue: number[], maxRem: number): Auto {
  const k = clue.length;
  const offset = new Int32Array(k + 1);
  for (let j = 0; j < k; j++) offset[j + 1] = offset[j] + clue[j] + 1;
  const S = offset[k] + 1;
  const FIN = offset[k];
  const nextF = new Int32Array(S).fill(-1);
  const nextE = new Int32Array(S).fill(-1);
  for (let s = 0; s < S; s++) {
    if (s === FIN) {
      nextE[s] = FIN;
      continue;
    }
    let j = 0;
    while (j < k && s >= offset[j + 1]) j++;
    if (j >= k) continue;
    const r = s - offset[j];
    if (r === 0) {
      nextE[s] = s;
      nextF[s] = s + 1;
    } else if (r < clue[j]) {
      nextF[s] = s + 1;
    } else {
      nextE[s] = offset[j + 1];
    }
  }
  const accepting = (s: number): boolean => s === FIN || (k > 0 && s === offset[k - 1] + clue[k - 1]);
  const stride = maxRem + 1;
  const can = new Uint8Array(S * stride);
  for (let s = 0; s < S; s++) can[s * stride] = accepting(s) ? 1 : 0;
  for (let rem = 1; rem <= maxRem; rem++) {
    for (let s = 0; s < S; s++) {
      let ok = 0;
      const tf = nextF[s];
      const te = nextE[s];
      if (tf >= 0 && can[tf * stride + rem - 1]) ok = 1;
      if (!ok && te >= 0 && can[te * stride + rem - 1]) ok = 1;
      can[s * stride + rem] = ok;
    }
  }
  return { S, nextF, nextE, can, stride };
}

// ---------------------------------------------------------------------------
// The search: row-major cell DFS over the automata, with the density-tracking
// value order. `budget` counts visited cells; when it runs out the puzzle is
// left unsolved and the caller answers an empty grid for it. The number of
// nodes actually used is reported back so the caller can hold the whole set
// to one global budget (see GLOBAL_BUDGET below).
// ---------------------------------------------------------------------------
function solvePuzzle(w: number, h: number, rows: number[][], cols: number[][], budget: number): { grid: Int8Array | null; nodes: number } {
  const rowAutos = rows.map((c) => buildAuto(c, w));
  const colAutos = cols.map((c) => buildAuto(c, h));
  const colTarget = cols.map((c) => c.reduce((a, b) => a + b, 0));
  const grid = new Int8Array(w * h);
  const colState = new Int32Array(w);
  const colFilled = new Int32Array(w);
  let nodes = 0;

  const dfs = (idx: number, rowState: number): boolean => {
    if (idx === w * h) return true;
    if (++nodes > budget) return false;
    const x = idx % w;
    const y = (idx / w) | 0;
    const ra = rowAutos[y];
    const ca = colAutos[x];
    const remRow = w - x - 1;
    const remCol = h - y - 1;
    const expected = (colTarget[x] * (y + 1)) / h;
    const dF = Math.abs(colFilled[x] + 1 - expected);
    const dE = Math.abs(colFilled[x] - expected);
    const first = dF <= dE ? FILLED : EMPTY;
    for (const v of [first, first === FILLED ? EMPTY : FILLED]) {
      const nr = v === FILLED ? ra.nextF[rowState] : ra.nextE[rowState];
      if (nr < 0 || !ra.can[nr * ra.stride + remRow]) continue;
      const cs = colState[x];
      const nc = v === FILLED ? ca.nextF[cs] : ca.nextE[cs];
      if (nc < 0 || !ca.can[nc * ca.stride + remCol]) continue;
      grid[idx] = v;
      colState[x] = nc;
      if (v === FILLED) colFilled[x]++;
      if (dfs(idx + 1, x === w - 1 ? 0 : nr)) return true;
      if (v === FILLED) colFilled[x]--;
      colState[x] = cs;
      grid[idx] = 0;
      if (nodes > budget) return false;
    }
    return false;
  };

  const ok = dfs(0, 0);
  return { grid: ok ? grid : null, nodes };
}

// Deterministic per-puzzle work budget, by grid size (search nodes), plus one
// global budget for the whole set. The grader's wall is 60 s for all ten
// puzzles on a shared sandbox CPU that runs this code several times slower
// than a desktop; an earlier version with larger budgets (150M for the
// 40-50 tier, 60M for the 60-70 tier) graded as a timeout there, which scores
// nothing at all. These caps keep the worst case — every puzzle burning its
// full budget — at about 260M nodes in total, while staying above what the
// solvable practice puzzles actually needed (the 40-50 practice solve took
// 126M nodes; the four 60-70 practice puzzles never solved even at 60M, so
// their cap is small: the set's time is worth more spent on the mid tier).
const GLOBAL_BUDGET = 260_000_000;
function budgetFor(cells: number): number {
  if (cells <= 1000) return 3_000_000;
  if (cells <= 2600) return 130_000_000;
  return 2_500_000;
}

function parsePuzzle(text: string): { w: number; h: number; rows: number[][]; cols: number[][] } {
  const lines = text.split('\n');
  const [w, h] = lines[0]!.trim().split(/\s+/).map(Number) as [number, number];
  const clue = (s: string): number[] => {
    const t = (s ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < h; y++) rows.push(clue(lines[1 + y]!));
  for (let x = 0; x < w; x++) cols.push(clue(lines[1 + h + x]!));
  return { w, h, rows, cols };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
let globalLeft = GLOBAL_BUDGET;
for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
  const { w, h, rows, cols } = parsePuzzle(text);
  const budget = Math.max(0, Math.min(budgetFor(w * h), globalLeft));
  const { grid: solved, nodes } = solvePuzzle(w, h, rows, cols, budget);
  globalLeft -= nodes;
  const out: string[] = [];
  for (let y = 0; y < h; y++) {
    let line = '';
    for (let x = 0; x < w; x++) line += solved !== null && solved[y * w + x] === FILLED ? '#' : '.';
    out.push(line);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), out.join('\n') + '\n');
}
