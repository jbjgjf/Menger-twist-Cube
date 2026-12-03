import type { Cubie, MengerPuzzleState } from '@menger/engine';
import type { Vector3Tuple } from 'three';
import type { SolverAlgorithm, SolverExplanationStep, SolverMove, SolverProgress, SolverRecursionLevel, SolverRunResult } from '../algorithm/types';
import type { PuzzleModel } from '../model/puzzleModel';
import { emitSolverDebug } from '../debug';
import { allBlockRotations, applyMatrixToVector } from './blockRotations';
import { liftAndCheckMacroAtom } from './higherBlockRestorationSolver';
import { shortenLevel2Word } from './level2BlockRestorationSolver';
import { level1QuotientAlgorithm } from './level1QuotientSolver';
import { progressForCubies, stateKey } from './level1State';
import { level4SliceReductionAlgorithm, primeLevel4StateLegality } from './level4SliceReductionSolver';
import { blockGeometry } from './mengerBlockRestoration';
import { rawReplay, sparseStateOf, type SparsePuzzleState } from './mengerCertifiedReduction';
import { greedyThreeCycles, MengerPairTransport } from './mengerPairTransport';
import {
  actionOver, getCachedSparseGroup, inverseWord, orientationFrames, parityBasis, parityVector,
  ROT_ID, rotInv, rotMul, type OrbitFrame, type SparseAtom, type SparseGroup,
} from './mengerSparseGroup';
import { recursiveFractalPrimitives, type PrimitiveLibrary } from './recursiveFractalTools';
import { reduceInnerSquareSparse, type InnerSquareData } from './mengerInnerSquareReduction';
import { level3InnerSquareCertifiedAlgorithm, level4InnerSquareCertifiedAlgorithm, primeExpandedLegality } from './innerSquareCertifiedSolver';
import { innerSquareCosetOf } from './level2InnerSquareCosetSolver';
import innerSquareToolData from './innerSquareTools.json';

/**
 * Recursive fractal reduction.
 *
 * A Level n sponge is a Level n-1 sponge whose cells are 3x3x3 leaf blocks.
 * Coarse moves (every frame of scale >= 3 and every block extension above the
 * leaf scale) carry leaf blocks rigidly, so they act on the block arrangement
 * exactly as the corresponding Level n-1 move acts on cells. Only scale-1
 * slices and leaf-block slabs TEAR blocks.
 *
 * The solver therefore splits a state into the part the self-similar structure
 * explains and the part it does not:
 *
 *   1. Pick the cheapest VALID rigid placement Q of the leaf blocks: each block
 *      votes for (destination, rotation) with the cells that already agree,
 *      and Q is then repaired until it satisfies every reachability invariant
 *      of Level n-1 (orbit, orientation freedom, C3 twist sum, D4 flip parity,
 *      parity vector in the parity-basis span).
 *   2. Re-seat only the cells that disagree with Q ("tears"), with pure 3-cycles.
 *   3. Solve Q itself as a Level n-1 puzzle by calling this same algorithm one
 *      level down (Level 1 is the base case) and lift every macro move to the
 *      3x larger Level n move that carries whole blocks.
 *   4. Clear the cell orientations, then replay the whole word from the input.
 *
 * Every step is constructive: no beam search, no budget, no fallback to
 * another full-state solver. Completeness follows by induction on the level.
 */

const ROTATIONS = allBlockRotations.map((r) => r.matrix);
/** Appends without spreading: Level 3-4 words exceed the engine's argument limit. */
const pushAll = <T>(out: T[], items: readonly T[]): void => { for (const item of items) out.push(item); };
const key = (p: readonly number[]): string => p.join(',');

/** The 20 offsets of a Level 1 shape inside its 3x3x3 block, and rotation matches between them. */
const localOffsets: Vector3Tuple[] = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1]
  .filter((z) => [x, y, z].filter((v) => v === 0).length <= 1).map((z) => [x, y, z] as Vector3Tuple)));
const localIndex = new Map(localOffsets.map((p, i) => [key(p), i]));
/** match[a][b] = rotations R with R * offset[a] = offset[b]. */
const match: number[][][] = localOffsets.map((p) => localOffsets.map((q) =>
  ROTATIONS.flatMap((m, r) => key(applyMatrixToVector(m, p)) === key(q) ? [r] : [])));

export interface LevelContext {
  group: SparseGroup;
  macro: SparseGroup;
  /** Leaf block of each site, and the site's offset index inside that block. */
  region: Int32Array;
  offset: Int8Array;
  blocks: Vector3Tuple[];
  /** Macro site index of each leaf block, and its inverse. */
  macroSiteOfBlock: Int32Array;
  blockOfMacroSite: Int32Array;
  macroFrames: OrbitFrame[];
  macroBasis: ReturnType<typeof parityBasis>;
  basis: ReturnType<typeof parityBasis>;
  primitives: PrimitiveLibrary;
  frames: OrbitFrame[];
  rolls: Map<number, SparseAtom[]>;
}
const contexts = new Map<number, LevelContext>();
export const recursiveFractalContext = (level: number): LevelContext => {
  const cached = contexts.get(level);
  if (cached) return cached;
  const group = getCachedSparseGroup(level);
  const macro = getCachedSparseGroup(level - 1);
  const geometry = blockGeometry(group);
  const offset = new Int8Array(group.N);
  group.sites.forEach((p, s) => {
    const b = geometry.blocks[geometry.region[s]!]!;
    offset[s] = localIndex.get(key(p.map((v, i) => v - 3 * b[i]!)))!;
  });
  const macroSiteOfBlock = Int32Array.from(geometry.blocks, (b) => macro.siteAt(b));
  const blockOfMacroSite = new Int32Array(macro.N).fill(-1);
  macroSiteOfBlock.forEach((m, b) => { blockOfMacroSite[m] = b; });
  if (blockOfMacroSite.some((b) => b < 0)) throw new Error(`Level ${level} leaf blocks do not match the Level ${level - 1} sites`);
  const primitives = recursiveFractalPrimitives(group);
  const rolls = new Map<number, SparseAtom[]>();
  for (const a of group.atoms) if (a.map.size === 1) {
    const [s, to] = a.map.entries().next().value!;
    if (s !== to) continue;
    const list = rolls.get(s) ?? []; list.push(a); rolls.set(s, list);
  }
  const context: LevelContext = {
    group, macro, region: geometry.region, offset, blocks: geometry.blocks, macroSiteOfBlock, blockOfMacroSite,
    macroFrames: orientationFrames(macro), macroBasis: parityBasis(macro), basis: parityBasis(group), primitives, frames: orientationFrames(group), rolls,
  };
  contexts.set(level, context);
  return context;
};

const highBit = (v: bigint): number => v.toString(2).length - 1;
/** Clears every pivot bit; whatever survives lies outside the span. */
const reduceAgainst = (basis: ReturnType<typeof parityBasis>, vector: bigint): { residue: bigint; word: SparseAtom[] } => {
  const word: SparseAtom[] = [];
  for (const row of basis) if ((vector >> BigInt(highBit(row.vector))) & 1n) { vector ^= row.vector; word.push(...row.word); }
  return { residue: vector, word };
};
const rotationOrder = (r: number): number => { let n = 1; let t = r; while (t !== ROT_ID) { t = rotMul[r]![t]!; n++; } return n; };

const tearingCache = new WeakMap<SparseGroup, SparseAtom[]>();
/**
 * Atoms that can change leaf-block rigidity. An atom that carries every leaf
 * block it touches as one rigid unit (all 20 cells, one common rotation)
 * cannot change any block's best agreement, so it is never a peeling candidate.
 */
const tearingAtoms = (group: SparseGroup): SparseAtom[] => {
  const cached = tearingCache.get(group);
  if (cached) return cached;
  const geometry = blockGeometry(group);
  const counts = new Map<number, { n: number; dest: number; ok: boolean }>();
  const out = group.atoms.filter((atom) => {
    counts.clear(); let moved = false;
    for (const [s, t] of atom.map) {
      if (s !== t) moved = true;
      const home = geometry.region[s]!;
      const c = counts.get(home) ?? { n: 0, dest: geometry.region[t]!, ok: true };
      c.n++;
      if (c.dest !== geometry.region[t] || !match[localOffsetIndex(group, s)]![localOffsetIndex(group, t)]!.includes(atom.rot)) c.ok = false;
      counts.set(home, c);
    }
    return moved && [...counts.values()].some((c) => c.n !== 20 || !c.ok);
  });
  tearingCache.set(group, out);
  return out;
};
const offsetCache = new WeakMap<SparseGroup, Int8Array>();
const localOffsetIndex = (group: SparseGroup, site: number): number => {
  let table = offsetCache.get(group);
  if (!table) {
    const geometry = blockGeometry(group);
    table = new Int8Array(group.N);
    group.sites.forEach((p, s) => {
      const b = geometry.blocks[geometry.region[s]!]!;
      table![s] = localIndex.get(key(p.map((v, i) => v - 3 * b[i]!)))!;
    });
    offsetCache.set(group, table);
  }
  return table[site]!;
};

/**
 * Phase 0, "peeling": while some single tearing atom increases the total rigid
 * agreement of the leaf blocks, apply the best one. A torn layer that is still
 * aligned with a legal slice or slab costs one move here instead of a handful
 * of transported 3-cycles later. Purely an optimization: the later phases
 * solve whatever this leaves, so it cannot affect completeness.
 */
export const peelTears = (group: SparseGroup, state: SparsePuzzleState, maxSteps = 64): { word: SparseAtom[]; gained: number } => {
  const geometry = blockGeometry(group);
  const agreements = geometry.agreements(state.siteOf);
  const candidates = tearingAtoms(group);
  const bySite = candidateIndex(group, candidates);
  const stamps = new Int32Array(geometry.members.length); let stamp = 0;
  const delta = new Int32Array(candidates.length);
  // A candidate can only raise agreement through a block that is not yet rigid.
  const evaluate = (ci: number): void => {
    const atom = candidates[ci]!;
    stamp++;
    let torn = false; const blocks: number[] = [];
    for (const [s, t] of atom.map) {
      if (s === t) continue;
      const home = geometry.region[state.pieceAt[s]!]!;
      if (stamps[home] !== stamp) { stamps[home] = stamp; blocks.push(home); if (agreements[home]! < 20) torn = true; }
    }
    if (!torn) { delta[ci] = -1; return; }
    let d = 0;
    for (const home of blocks) d += geometry.agreement(state.siteOf, home, atom) - agreements[home]!;
    delta[ci] = d;
  };
  for (let ci = 0; ci < candidates.length; ci++) evaluate(ci);
  const word: SparseAtom[] = []; let gained = 0;
  const marks = new Uint8Array(candidates.length);
  for (let step = 0; step < maxSteps; step++) {
    let best = -1;
    for (let ci = 0; ci < candidates.length; ci++) if (delta[ci]! > 0 && (best < 0 || delta[ci]! > delta[best]!)) best = ci;
    if (best < 0) break;
    const atom = candidates[best]!;
    const moved: Array<[number, number]> = [];
    for (const [s, t] of atom.map) moved.push([state.pieceAt[s]!, t]);
    const changed = new Set<number>();
    for (const [piece, t] of moved) {
      state.siteOf[piece] = t; state.pieceAt[t] = piece; state.rotation[piece] = rotMul[atom.rot]![state.rotation[piece]!]!;
      changed.add(geometry.region[piece]!);
    }
    let gain = 0;
    for (const home of changed) { const v = geometry.agreement(state.siteOf, home); gain += v - agreements[home]!; agreements[home] = v; }
    word.push(atom); gained += gain;
    // Re-evaluate exactly the candidates that see a changed block or a moved site.
    marks.fill(0);
    const dirty: number[] = [];
    const touch = (site: number): void => { for (const ci of bySite[site]!) if (!marks[ci]) { marks[ci] = 1; dirty.push(ci); } };
    for (const s of atom.map.keys()) touch(s);
    for (const home of changed) for (const piece of geometry.members[home]!) touch(state.siteOf[piece]!);
    for (const ci of dirty) evaluate(ci);
  }
  return { word, gained };
};
const candidateIndexCache = new WeakMap<SparseAtom[], number[][]>();
const candidateIndex = (group: SparseGroup, candidates: SparseAtom[]): number[][] => {
  let index = candidateIndexCache.get(candidates);
  if (!index) {
    index = Array.from({ length: group.N }, () => []);
    candidates.forEach((a, ci) => { for (const [s, t] of a.map) if (s !== t) index![s]!.push(ci); });
    candidateIndexCache.set(candidates, index);
  }
  return index;
};

export interface MacroTarget {
  /** Destination leaf block and macro orientation-freedom element of each home leaf block. */
  dest: Int32Array;
  freedom: Uint8Array;
  rotation: Uint8Array;
  agreeing: number;
  repairs: { parity: number; twist: number; flip: number };
}

/**
 * Step 1. The vote of a cell is every rigid placement of its home block that
 * puts the cell where it is now. The chosen placement must be a REACHABLE
 * Level n-1 state, otherwise the recursive call could not solve it; each macro
 * cell's rotation is therefore parametrized by its orbit-freedom element
 * f = ref[d]^-1 R ref[h], and the global C3/D4/parity invariants are repaired
 * at minimum vote loss.
 */
export const chooseMacroTarget = (ctx: LevelContext, state: SparsePuzzleState): MacroTarget => {
  const { group, macro, macroFrames: frames } = ctx;
  const B = ctx.blocks.length;
  const votes: Map<number, number>[] = Array.from({ length: B }, () => new Map());
  for (let piece = 0; piece < group.N; piece++) {
    const site = state.siteOf[piece]!;
    const v = votes[ctx.region[piece]!]!; const dest = ctx.region[site]!;
    for (const r of match[ctx.offset[piece]!]![ctx.offset[site]!]!) { const k = dest * 24 + r; v.set(k, (v.get(k) ?? 0) + 1); }
  }
  const ms = ctx.macroSiteOfBlock;
  const rotationOf = (h: number, d: number, f: number): number => {
    const ref = frames[macro.orbitOf[ms[d]!]!]!.ref;
    return rotMul[rotMul[ref[ms[d]!]!]![f]!]![rotInv[ref[ms[h]!]!]!]!;
  };
  const freedomOf = (h: number, d: number, r: number): number => {
    const ref = frames[macro.orbitOf[ms[d]!]!]!.ref;
    return rotMul[rotInv[ref[ms[d]!]!]!]![rotMul[r]![ref[ms[h]!]!]!]!;
  };
  const vote = (h: number, d: number, f: number): number => votes[h]!.get(d * 24 + rotationOf(h, d, f)) ?? 0;

  type Candidate = { h: number; d: number; f: number; n: number };
  const candidates: Candidate[] = [];
  votes.forEach((v, h) => {
    const orbit = macro.orbitOf[ms[h]!]!; const allowed = frames[orbit]!.freedom;
    for (const [k, n] of v) {
      const d = Math.floor(k / 24); const r = k % 24;
      if (macro.orbitOf[ms[d]!] !== orbit) continue;
      const f = freedomOf(h, d, r);
      if (allowed.includes(f)) candidates.push({ h, d, f, n });
    }
  });
  // Most agreeing cells first; ties keep a block at home, unrotated.
  candidates.sort((a, b) => b.n - a.n || Number(b.d === b.h) - Number(a.d === a.h) || a.f - b.f || a.h - b.h || a.d - b.d);
  const dest = new Int32Array(B).fill(-1); const freedom = new Uint8Array(B); const taken = new Uint8Array(B);
  for (const c of candidates) {
    if (dest[c.h] !== -1 || taken[c.d]) continue;
    dest[c.h] = c.d; freedom[c.h] = c.f; taken[c.d] = 1;
  }
  // Blocks with no usable vote take any free region of their macro orbit, preferring home.
  macro.orbits.forEach((sites) => {
    const free = sites.map((m) => ctx.blockOfMacroSite[m]!).filter((b) => !taken[b]);
    for (const m of sites) {
      const h = ctx.blockOfMacroSite[m]!;
      if (dest[h] !== -1) continue;
      const i = free.includes(h) ? free.indexOf(h) : 0;
      const d = free.splice(i, 1)[0]!;
      dest[h] = d; taken[d] = 1; freedom[h] = ROT_ID;
    }
  });
  const repairs = { parity: 0, twist: 0, flip: 0 };
  // Orientation invariants, orbit by orbit.
  macro.orbits.forEach((sites, orbit) => {
    const allowed = frames[orbit]!.freedom;
    const members = sites.map((m) => ctx.blockOfMacroSite[m]!);
    const cheapest = (options: (h: number) => number[]): void => {
      let best: { h: number; f: number; loss: number } | undefined;
      for (const h of members) for (const f of options(h)) {
        const loss = vote(h, dest[h]!, freedom[h]!) - vote(h, dest[h]!, f);
        if (!best || loss < best.loss) best = { h, f, loss };
      }
      freedom[best!.h] = best!.f;
    };
    if (allowed.length === 3) {
      const q = allowed.find((r) => r !== ROT_ID)!;
      const log = new Map([[ROT_ID, 0], [q, 1], [rotMul[q]![q]!, 2]]);
      const sum = members.reduce((s, h) => s + log.get(freedom[h]!)!, 0) % 3;
      if (sum) {
        const step = sum === 1 ? rotMul[q]![q]! : q;
        cheapest((h) => [rotMul[freedom[h]!]![step]!]); repairs.twist++;
      }
    } else if (allowed.length === 8) {
      const q = allowed.find((r) => rotationOrder(r) === 4)!;
      const cyclic = new Set([ROT_ID, q, rotMul[q]![q]!, rotInv[q]!]);
      const flips = allowed.filter((r) => !cyclic.has(r));
      if (members.filter((h) => !cyclic.has(freedom[h]!)).length % 2) {
        cheapest((h) => flips.map((x) => rotMul[freedom[h]!]![x]!)); repairs.flip++;
      }
    } else if (allowed.length !== 1 && allowed.length !== 4) throw new Error(`Unsupported macro orientation freedom ${allowed.length}`);
  });
  // Parity: the macro permutation's orbit-sign vector must lie in the span.
  const macroMap = new Map<number, number>();
  for (let h = 0; h < B; h++) macroMap.set(ms[h]!, ms[dest[h]!]!);
  let residue = reduceAgainst(ctx.macroBasis, parityVector(macro, macroMap)).residue;
  while (residue) {
    const orbit = highBit(residue);
    const members = macro.orbits[orbit]!.map((m) => ctx.blockOfMacroSite[m]!);
    if (members.length < 2) throw new Error(`Macro orbit ${orbit} cannot absorb a parity bit`);
    let best: { a: number; b: number; loss: number } | undefined;
    for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
      const a = members[i]!; const b = members[j]!;
      const loss = vote(a, dest[a]!, freedom[a]!) + vote(b, dest[b]!, freedom[b]!) - vote(a, dest[b]!, freedom[a]!) - vote(b, dest[a]!, freedom[b]!);
      if (!best || loss < best.loss) best = { a, b, loss };
    }
    const t = dest[best!.a]!; dest[best!.a] = dest[best!.b]!; dest[best!.b] = t;
    residue ^= 1n << BigInt(orbit); repairs.parity++;
    // A transposition changes exactly this orbit's sign; re-reduce to clear pivots it may expose.
    residue = reduceAgainst(ctx.macroBasis, residue).residue;
  }
  const rotation = Uint8Array.from({ length: B }, (_, h) => rotationOf(h, dest[h]!, freedom[h]!));
  let agreeing = 0;
  for (let h = 0; h < B; h++) agreeing += votes[h]!.get(dest[h]! * 24 + rotation[h]!) ?? 0;
  return { dest, freedom, rotation, agreeing, repairs };
};

/** The Level n site at which each cell must sit for the leaf blocks to realize the macro target. */
const cellTargets = (ctx: LevelContext, target: MacroTarget): Int32Array => {
  const { group } = ctx;
  const out = new Int32Array(group.N);
  for (let piece = 0; piece < group.N; piece++) {
    const h = ctx.region[piece]!; const d = target.dest[h]!;
    const moved = applyMatrixToVector(ROTATIONS[target.rotation[h]!]!, localOffsets[ctx.offset[piece]!]!);
    const site = group.siteAt(ctx.blocks[d]!.map((v, i) => 3 * v + moved[i]!) as Vector3Tuple);
    if (site < 0 || group.orbitOf[site] !== group.orbitOf[piece]) throw new Error(`Macro target sends cell ${piece} outside its orbit`);
    out[piece] = site;
  }
  return out;
};

const lookupAtom = (group: SparseGroup, move: SolverMove): SparseAtom => {
  const atom = group.atomById.get(`${move.targetKind === 'frame' ? 'f' : 'e'}:${move.frameId ?? move.extensionTargetId}:${move.angle}`);
  if (!atom) throw new Error(`Macro solution uses an atom that is not legal at Level ${group.level}: ${move.notation}`);
  return atom;
};

export interface RecursiveFractalReport {
  level: number;
  blocks: number;
  agreeingCells: number;
  tornCells: number;
  peeledAtoms: number;
  peelGain: number;
  repairs: MacroTarget['repairs'];
  parityAtoms: number;
  placements: number;
  tearAtoms: number;
  macroMoves: number;
  liftedAtoms: number;
  orientationAtoms: number;
  setupSearchNodes: number;
  timings: Record<string, number>;
  /** Cells home / fully solved at this level after each phase. */
  snapshots: Record<string, { home: number; solved: number }>;
  /** Move system of this level's own moves; macro levels are always standard. */
  moveSystem?: 'standard' | 'inner-square';
  macro?: RecursiveFractalReport;
}

/**
 * Solves a sparse Level n state and returns the full atom word. Recursion is
 * on the macro state only; it never sees the Level n cells.
 */
export async function solveRecursiveFractal(
  level: number, input: SparsePuzzleState, model: PuzzleModel<MengerPuzzleState, SolverMove>, log: (message: string) => void,
): Promise<{ atoms: SparseAtom[]; report: RecursiveFractalReport; macroExplanation: SolverExplanationStep[] }> {
  const ctx = recursiveFractalContext(level);
  const { group } = ctx;
  const state: SparsePuzzleState = { pieceAt: input.pieceAt.slice(), siteOf: input.siteOf.slice(), rotation: input.rotation.slice() };
  const atoms: SparseAtom[] = [];
  const raw = (word: SparseAtom[]): void => {
    if (!word.length) return;
    const replay = rawReplay(group, state, word).state;
    state.pieceAt.set(replay.pieceAt); state.siteOf.set(replay.siteOf); state.rotation.set(replay.rotation);
    pushAll(atoms, word);
  };

  const timings: Record<string, number> = {};
  let clock = performance.now();
  const snapshots: Record<string, { home: number; solved: number }> = {};
  const lap = (name: string): void => {
    const now = performance.now(); timings[name] = Math.round(now - clock);
    let home = 0; let solved = 0;
    for (let p = 0; p < group.N; p++) if (state.siteOf[p] === p) { home++; if (state.rotation[p] === ROT_ID) solved++; }
    snapshots[name] = { home, solved };
    clock = performance.now();
  };
  {
    let home = 0; let solved = 0;
    for (let p = 0; p < group.N; p++) if (state.siteOf[p] === p) { home++; if (state.rotation[p] === ROT_ID) solved++; }
    snapshots.input = { home, solved };
  }
  // 0. Peel tears that a single legal fine move still undoes.
  const peel = peelTears(group, state);
  lap('peel');
  pushAll(atoms, peel.word);
  if (peel.word.length) log(`L${level}: peeled ${peel.word.length} fine moves, +${peel.gained} rigid-agreeing cells`);

  // 1. Cheapest valid macro target.
  const target = chooseMacroTarget(ctx, state);
  let targets = cellTargets(ctx, target);
  const tornCells = targets.reduce((n, t, piece) => n + Number(state.siteOf[piece] !== t), 0);
  lap('target');
  log(`L${level}: ${ctx.blocks.length} leaf blocks; ${target.agreeing}/${group.N} cells agree with the chosen placement, ${tornCells} torn; repairs ${JSON.stringify(target.repairs)}`);

  // 2. Parity alignment: afterwards every orbit's residual permutation is even.
  const required = (): Map<number, number> => {
    const map = new Map<number, number>();
    for (let piece = 0; piece < group.N; piece++) if (state.siteOf[piece] !== targets[piece]) map.set(state.siteOf[piece]!, targets[piece]!);
    return map;
  };
  const parity = reduceAgainst(ctx.basis, parityVector(group, required()));
  if (parity.residue) throw new Error('Input and macro target differ by a parity outside the reachable span');
  raw(parity.word);
  const parityAtoms = parity.word.length;
  if (parityAtoms && parityVector(group, required()) !== 0n) throw new Error('Parity alignment did not clear every orbit sign');
  // Parity words move other cells; the macro target is unchanged, so targets stay valid.
  targets = cellTargets(ctx, target);

  // 3. Tear repair with pure 3-cycles, orbit by orbit. Cells that already agree are never touched.
  let placements = 0; let setupSearchNodes = 0;
  const tearStart = atoms.length;
  for (let orbit = 0; orbit < group.orbits.length; orbit++) {
    const sites = group.orbits[orbit]!;
    if (sites.every((s) => targets[state.pieceAt[s]!] === s)) continue;
    const tool = ctx.primitives.cycle(orbit);
    const transport = new MengerPairTransport(group, orbit, tool.cycle, tool.word, true);
    const place = (cycle: [number, number, number]): void => {
      const [a, b, c] = cycle;
      const first = transport.cycleForEdge([a, b], new Set());
      let word: SparseAtom[];
      if (first.action.has(c)) word = first.word;
      else {
        const extra = [...first.action.keys()].find((s) => s !== a && s !== b)!;
        const second = transport.cycleForEdge([c, b], new Set([a, extra]));
        word = [...first.word, ...second.word, ...inverseWord(group, first.word), ...inverseWord(group, second.word)];
      }
      apply(word, cycle);
    };
    function apply(word: SparseAtom[], cycle: [number, number, number]): void {
      const action = actionOver(word, cycle);
      if (cycle.some((s, i) => action.get(s)?.[0] !== cycle[(i + 1) % 3])) throw new Error('Transported 3-cycle has the wrong action');
      const pieces = cycle.map((s) => state.pieceAt[s]!);
      cycle.forEach((s, i) => {
        const [to, r] = action.get(s)!; const piece = pieces[i]!;
        state.siteOf[piece] = to; state.pieceAt[to] = piece; state.rotation[piece] = rotMul[r]![state.rotation[piece]!]!;
      });
      pushAll(atoms, word); placements++;
    }
    // Scored greedy placement; the two-cycle commutator only when nothing scores.
    greedyThreeCycles(transport, sites, (site) => targets[state.pieceAt[site]!]!, apply, place);
    setupSearchNodes += transport.visitedStates;
  }
  const tearAtoms = atoms.length - tearStart;
  lap('tears');
  if (state.siteOf.some((s, piece) => s !== targets[piece])) throw new Error('Tear repair did not realize the macro target');
  log(`L${level}: ${placements} pure 3-cycles re-seated the torn cells (${tearAtoms} atoms); recursing on the Level ${level - 1} block arrangement`);

  // 4. Recursive macro solve, lifted 3x.
  const { macroMoves, macroReport, macroExplanation, lifted } = await solveMacro(ctx, target, model, log);
  raw(lifted);
  if (state.siteOf.some((s, piece) => s !== piece)) throw new Error('Lifted macro solution did not bring every block home');
  lap('macro');

  // 5. Orientation: single-cell rolls first, then transported pure pair tools where a joint invariant needs them.
  const orientationStart = atoms.length;
  const rolls: SparseAtom[] = [];
  state.rotation.forEach((r, piece) => {
    if (r === ROT_ID) return;
    const roll = ctx.rolls.get(piece)?.find((a) => rotMul[a.rot]![r] === ROT_ID);
    if (roll) rolls.push(roll);
  });
  raw(rolls);
  // Joint constraints (C3 twist sum, D4 flip parity) pair the remaining residues off.
  for (let orbit = 0; orbit < group.orbits.length; orbit++) {
    const sites = group.orbits[orbit]!;
    if (sites.every((s) => state.rotation[s] === ROT_ID)) continue;
    const frame = ctx.frames[orbit]!; const order = frame.freedom.length;
    if (order !== 3 && order !== 8) throw new Error(`Orbit ${orbit} (freedom ${order}) keeps a residue no roll clears`);
    const tool = ctx.primitives.pair(orbit);
    if (!tool) throw new Error(`No pure pair re-orientation for orbit ${orbit}`);
    const transport = new MengerPairTransport(group, orbit, tool.pair, tool.word, false);
    const emit = (word: SparseAtom[], pair: number[]): void => {
      const action = actionOver(word, pair);
      if ([...action].some(([s, [t]]) => s !== t)) throw new Error('Transported pair tool moves a position');
      for (const [s, [, r]] of action) state.rotation[s] = rotMul[r]![state.rotation[s]!]!;
      pushAll(atoms, word);
    };
    const clearRoll = (site: number): void => {
      const r = state.rotation[site]!;
      if (r === ROT_ID) return;
      const roll = ctx.rolls.get(site)?.find((a) => rotMul[a.rot]![r] === ROT_ID);
      if (roll) { state.rotation[site] = ROT_ID; atoms.push(roll); }
    };
    for (let guard = 0; ; guard++) {
      if (guard > 4 * sites.length) throw new Error(`Orbit ${orbit}: orientation pairing did not converge`);
      sites.forEach(clearRoll);
      const unsolved = sites.filter((s) => state.rotation[s] !== ROT_ID);
      if (!unsolved.length) break;
      if (unsolved.length < 2) throw new Error(`Orbit ${orbit}: a single orientation defect violates the joint invariant`);
      const pair = unsolved.slice(0, 2); const word = transport.wordFor(pair);
      if (order === 3) {
        const delta = actionOver(word, pair).get(pair[0]!)?.[1];
        if (delta === undefined) throw new Error('Pair word does not twist the first cell');
        let r = state.rotation[pair[0]!]!; let repetitions = 0;
        do { r = rotMul[delta]![r]!; repetitions++; } while (r !== ROT_ID && repetitions < 3);
        if (r !== ROT_ID) throw new Error('C3 pair word cannot clear its first cell');
        for (let i = 0; i < repetitions; i++) emit(word, pair);
      } else emit(word, pair);
    }
    setupSearchNodes += transport.visitedStates;
  }
  const orientationAtoms = atoms.length - orientationStart;
  lap('orientation');
  if (state.siteOf.some((s, p) => s !== p) || state.rotation.some((r) => r !== ROT_ID)) throw new Error(`Level ${level} reduction did not finish`);
  log(`L${level}: lifted ${macroMoves.length} macro moves; ${orientationAtoms} orientation atoms; phase ms ${JSON.stringify(timings)}`);

  return {
    atoms,
    report: {
      level, blocks: ctx.blocks.length, agreeingCells: target.agreeing, tornCells, peeledAtoms: peel.word.length, peelGain: peel.gained, repairs: target.repairs, parityAtoms,
      placements, tearAtoms, macroMoves: macroMoves.length, liftedAtoms: lifted.length, orientationAtoms, setupSearchNodes, timings, snapshots,
      ...(macroReport ? { macro: macroReport } : {}),
    },
    macroExplanation,
  };
}

/**
 * Solves the block arrangement of a macro target as a Level n-1 puzzle (always
 * in the standard system: coarse moves are the same in both systems) and lifts
 * every macro move to the Level n move that carries whole leaf blocks.
 */
async function solveMacro(
  ctx: LevelContext, target: MacroTarget, model: PuzzleModel<MengerPuzzleState, SolverMove>, log: (message: string) => void,
): Promise<{ macroMoves: SolverMove[]; macroReport?: RecursiveFractalReport; macroExplanation: SolverExplanationStep[]; lifted: SparseAtom[] }> {
  const { group, macro } = ctx;
  const macroCubies = macro.canonical.cubies.map((c): Cubie => {
    const h = ctx.blockOfMacroSite[macro.siteAt(c.homePosition)]!;
    return { ...c, currentPosition: [...ctx.blocks[target.dest[h]!]!] as Vector3Tuple, orientation: allBlockRotations[target.rotation[h]!]!.quaternion.clone() };
  });
  let macroMoves: SolverMove[]; let macroReport: RecursiveFractalReport | undefined; let macroExplanation: SolverExplanationStep[] = [];
  if (macro.level === 1) {
    const macroState: MengerPuzzleState = { ...macro.canonical, cubies: macroCubies };
    const result = await level1QuotientAlgorithm.solve(model, macroState);
    if (!result.success) throw new Error(`Level 1 base case rejected the macro state: ${result.notes}`);
    macroMoves = result.output_moves;
    macroExplanation = result.explanation.map((s) => ({ ...s, phase: `L1 · ${s.phase}` }));
  } else {
    const nested = await solveRecursiveFractal(macro.level, sparseStateOf(macro, macroCubies), model, log);
    macroMoves = nested.atoms.map((a) => a.move);
    macroReport = nested.report;
    macroExplanation = nested.macroExplanation;
  }
  const liftCache = new Map<string, SparseAtom>();
  const lifted = macroMoves.map((m) => {
    const atom = lookupAtom(macro, m);
    let lift = liftCache.get(atom.id);
    if (!lift) { lift = liftAndCheckMacroAtom(group, macro, atom); liftCache.set(atom.id, lift); }
    return lift;
  });
  return { macroMoves, ...(macroReport ? { macroReport } : {}), macroExplanation, lifted };
}

const innerSquareTools = (level: number): InnerSquareData => {
  const tools = (innerSquareToolData as unknown as Record<number, InnerSquareData>)[level];
  if (!tools) throw new Error(`No certified inner-square tools for Level ${level}`);
  return tools;
};

/**
 * Inner-square variant (Levels 3 and 4). Coarse moves are identical in both
 * systems and every ring turns a single layer, so rings always tear leaf
 * blocks: the block arrangement is still a STANDARD Level n-1 puzzle. The
 * order of the two halves is swapped relative to the standard variant:
 *
 *   0. peel     greedy tearing moves, rings included
 *   1. place    reachable rigid placement Q (same voting and repairs)
 *   2. recurse  solve Q in the standard Level n-1 system, lift x3, apply:
 *               every cell that agreed with Q is now home
 *   3. residual only the remaining cells, with the certified inner-square
 *               reduction: joint Z4/Z3 signature normalization, pure 3-cycles
 *               on the merged orbits, C3/C4/D4 pair tools
 *
 * Step 3 is the certified expanded reduction restricted to what the recursion
 * left, so completeness follows from its proof (docs/proofs/inner-square-completeness.md)
 * and the standard recursion.
 */
export async function solveInnerSquareRecursiveFractal(
  level: number, input: SparsePuzzleState, model: PuzzleModel<MengerPuzzleState, SolverMove>, log: (message: string) => void,
): Promise<{ atoms: SparseAtom[]; report: RecursiveFractalReport; macroExplanation: SolverExplanationStep[] }> {
  const ctx = recursiveFractalContext(level);
  const group = getCachedSparseGroup(level, 'inner-square');
  const state: SparsePuzzleState = { pieceAt: input.pieceAt.slice(), siteOf: input.siteOf.slice(), rotation: input.rotation.slice() };
  const atoms: SparseAtom[] = [];
  const timings: Record<string, number> = {};
  const snapshots: Record<string, { home: number; solved: number }> = {};
  let clock = performance.now();
  const count = (): { home: number; solved: number } => {
    let home = 0; let solved = 0;
    for (let p = 0; p < group.N; p++) if (state.siteOf[p] === p) { home++; if (state.rotation[p] === ROT_ID) solved++; }
    return { home, solved };
  };
  const lap = (name: string): void => { timings[name] = Math.round(performance.now() - clock); snapshots[name] = count(); clock = performance.now(); };
  snapshots.input = count();

  const peel = peelTears(group, state);
  pushAll(atoms, peel.word);
  lap('peel');
  if (peel.word.length) log(`L${level}: peeled ${peel.word.length} fine moves (rings included), +${peel.gained} rigid-agreeing cells`);

  const target = chooseMacroTarget(ctx, state);
  const targets = cellTargets(ctx, target);
  const tornCells = targets.reduce((n, t, piece) => n + Number(state.siteOf[piece] !== t), 0);
  lap('target');
  log(`L${level}: ${ctx.blocks.length} leaf blocks; ${target.agreeing}/${group.N} cells agree with the chosen placement, ${tornCells} torn; repairs ${JSON.stringify(target.repairs)}`);

  const { macroMoves, macroReport, macroExplanation, lifted } = await solveMacro(ctx, target, model, log);
  if (lifted.length) {
    const replay = rawReplay(group, state, lifted).state;
    state.pieceAt.set(replay.pieceAt); state.siteOf.set(replay.siteOf); state.rotation.set(replay.rotation);
    pushAll(atoms, lifted);
  }
  lap('macro');
  log(`L${level}: lifted ${macroMoves.length} standard Level ${level - 1} moves; ${group.N - snapshots.macro!.home} cells left for the inner-square residual`);

  const residual = reduceInnerSquareSparse(group, getCachedSparseGroup(level), innerSquareTools(level), state, (m) => log(`L${level} residual: ${m}`), { scored: true });
  pushAll(atoms, residual.atoms);
  timings.residual = Math.round(performance.now() - clock);
  snapshots.tears = { home: group.N, solved: 0 };
  snapshots.orientation = { home: group.N, solved: group.N };
  log(`L${level}: residual ${JSON.stringify(residual.phases)} atoms, ${residual.placements} 3-cycles; phase ms ${JSON.stringify(timings)}`);

  return {
    atoms,
    report: {
      level, blocks: ctx.blocks.length, agreeingCells: target.agreeing, tornCells, peeledAtoms: peel.word.length, peelGain: peel.gained, repairs: target.repairs,
      parityAtoms: residual.phases.signature, placements: residual.placements, tearAtoms: residual.phases.cycles, macroMoves: macroMoves.length,
      liftedAtoms: lifted.length, orientationAtoms: residual.phases.orientation, setupSearchNodes: residual.setupNodes, timings, snapshots,
      moveSystem: 'inner-square',
      ...(macroReport ? { macro: macroReport } : {}),
    },
    macroExplanation,
  };
}

const merge = (group: SparseGroup, word: readonly SparseAtom[]): SparseAtom[] => {
  const out: SparseAtom[] = [];
  for (const a of word) {
    const prev = out[out.length - 1];
    if (!prev || prev.kind !== a.kind || prev.refId !== a.refId) { out.push(a); continue; }
    out.pop();
    const q = ((prev.angle + a.angle) / 90 + 8) % 4;
    if (q) out.push(group.atomById.get(`${a.kind === 'frame' ? 'f' : 'e'}:${a.refId}:${q === 3 ? -90 : q === 2 ? 180 : 90}`)!);
  }
  return out;
};

const describeReport = (r: RecursiveFractalReport): string =>
  `L${r.level}${r.moveSystem === 'inner-square' ? ' (inner-square)' : ''}: ${r.peeledAtoms} peeling moves; ${r.agreeingCells}/${r.agreeingCells + r.tornCells} cells kept by the block placement, ${r.tornCells} torn → `
  + (r.moveSystem === 'inner-square'
    ? `${r.macroMoves} macro moves lifted, then residual: ${r.parityAtoms} signature atoms, ${r.placements} 3-cycles (${r.tearAtoms} atoms), ${r.orientationAtoms} orientation atoms`
    : `${r.placements} 3-cycles (${r.tearAtoms} atoms), ${r.macroMoves} macro moves lifted, ${r.orientationAtoms} orientation atoms`)
  + (r.macro ? `; ${describeReport(r.macro)}` : '');

export function createRecursiveFractalAlgorithm(level: 2 | 3 | 4): SolverAlgorithm<MengerPuzzleState, SolverMove> {
  const id = `level${level}-recursive-fractal`;
  return {
    id,
    name: `Level ${level} recursive fractal reduction`,
    version: '0.2.0',
    levelsSupported: [level],
    moveSystemsSupported: ['standard', 'inner-square'],
    // Constructive at every level, with Level 1 quotient (complete) as the base case.
    // Inner-square: Level 2 by the [H:G] = 2 coset step, Levels 3-4 by the certified expanded residual.
    completeIn: ['standard', 'inner-square'],
    scrambleMovePool(model, state) {
      if (state.moveSystem === 'inner-square') {
        if (level === 3) return level3InnerSquareCertifiedAlgorithm.scrambleMovePool!(model, state);
        if (level === 4) return level4InnerSquareCertifiedAlgorithm.scrambleMovePool!(model, state);
        return model.legalMoves(state);
      }
      return level === 4 ? level4SliceReductionAlgorithm.scrambleMovePool!(model, state) : model.legalMoves(state);
    },
    async solve(model, puzzle): Promise<SolverRunResult> {
      const start = performance.now();
      const inputProgress = progressForCubies(puzzle.cubies);
      const inputState = { level: puzzle.level, cubieCount: puzzle.cubies.length, stateKey: stateKey(puzzle.cubies, false), progress: inputProgress };
      const base = {
        name: this.name, version: this.version, level_supported: [level], input_state: inputState,
        complexity_estimate: 'O(N) voting and target construction per level; pure 3-cycles only for torn cells; recursion depth n-1 down to the Level 1 quotient.',
      };
      const explanation: SolverExplanationStep[] = [{
        phase: 'state inspection', objective: 'Read the current cells; no move history is used.',
        observation: `${puzzle.cubies.length} cells at Level ${puzzle.level}.`, progress: inputProgress,
      }];
      const failure = (notes: string): SolverRunResult => ({
        ...base, output_moves: [], runtime_ms: performance.now() - start, move_count: 0, success: false, explanation,
        final_strategy: 'Recursive fractal reduction could not accept the state.', notes,
      });
      if (puzzle.level !== level) return failure(`This solver is for Level ${level}.`);
      const system = puzzle.moveSystem ?? 'standard';
      if (system !== 'standard' && system !== 'inner-square') return failure(`Unsupported move system ${system}.`);
      const expanded = system === 'inner-square';
      try {
        // All output atoms are looked up in the group of the puzzle's own move system.
        const group = getCachedSparseGroup(level, system);
        const input = sparseStateOf(group, puzzle.cubies);
        if (input.siteOf.every((s, p) => s === p) && input.rotation.every((r) => r === ROT_ID)) {
          return { ...base, output_moves: [], runtime_ms: performance.now() - start, move_count: 0, success: true, explanation,
            final_strategy: 'The input is already exactly solved.', notes: 'No moves required.' };
        }
        const log = (message: string): void => emitSolverDebug(id, message);
        // Level 2 inner-square: H = G ∪ rG. At most one ring quarter turn moves the
        // state into the standard group G, which the standard recursion solves.
        const prefix: SparseAtom[] = [];
        let solved: Awaited<ReturnType<typeof solveRecursiveFractal>>;
        if (expanded && level === 2) {
          const coset = innerSquareCosetOf(puzzle.cubies);
          if (coset === null) return failure('A cell has left its site orbit; the state is unreachable.');
          let reduced = puzzle;
          if (coset === 1) {
            const flip = model.legalMoves(puzzle).find((m) => m.targetId.startsWith('ring:') && innerSquareCosetOf(model.applyMove(puzzle, m).cubies) === 0);
            if (!flip) return failure('No ring quarter turn leaves the ψ = 1 coset.');
            prefix.push(lookupAtom(group, flip));
            reduced = model.applyMove(puzzle, flip);
            log(`ψ = 1: ${flip.notation} moves the state into the standard group`);
          }
          solved = await solveRecursiveFractal(level, sparseStateOf(getCachedSparseGroup(level), reduced.cubies), model, log);
        } else if (expanded) {
          solved = await solveInnerSquareRecursiveFractal(level, input, model, log);
        } else {
          solved = await solveRecursiveFractal(level, input, model, log);
        }
        let t0 = performance.now();
        const finish: Record<string, number> = { solve: Math.round(t0 - start) };
        const rawWord = [...prefix, ...solved.atoms.map((a) => group.atomById.get(a.id) ?? a)];
        const merged = merge(group, rawWord);
        const shortened = shortenLevel2Word(group, merged.map((a) => a.move)).map((m) => lookupAtom(group, m));
        // Independent replay from the original input over every selected site.
        finish.shorten = Math.round(performance.now() - t0); t0 = performance.now();
        const replay = rawReplay(group, input, shortened);
        finish.replay = Math.round(performance.now() - t0); t0 = performance.now();
        if (!replay.state.siteOf.every((s, p) => s === p && replay.state.rotation[p] === ROT_ID)) {
          return failure('Independent replay of the final word did not solve the state.');
        }
        if (expanded && level >= 3) primeExpandedLegality(group, puzzle);
        else if (level === 4) primeLevel4StateLegality(group, puzzle);
        const checked = new Set<string>();
        for (const atom of shortened) if (!checked.has(atom.id)) {
          if (!model.isMoveLegal(puzzle, atom.move)) return failure(`The model rejects output atom ${atom.id}.`);
          checked.add(atom.id);
        }
        finish.legality = Math.round(performance.now() - t0);
        emitSolverDebug(id, `finishing ms ${JSON.stringify(finish)}`);
        const finalProgress = progressForCubies(group.canonical.cubies);
        const progressAt = (r: RecursiveFractalReport, phase: string): SolverProgress => {
          const snap = r.snapshots[phase]!;
          return { ...finalProgress, solvedCubies: snap.solved, positionSolved: snap.home, cornerOrientationSolved: 0, edgeFrameSolved: 0,
            extensionSolved: 0, totalCubies: 20 ** r.level, totalCorners: 0, totalEdges: 0 };
        };
        if (prefix.length) explanation.push({ phase: 'L2 · inner-square coset', objective: 'Move the state into the standard group G ([H:G] = 2).',
          observation: 'ψ = 1, so one ring quarter turn is applied first.', selectedMove: prefix[0]!.move.notation, progress: inputProgress });
        const recursion: SolverRecursionLevel[] = [];
        let report: RecursiveFractalReport | undefined = solved.report;
        while (report) {
          const r: RecursiveFractalReport = report;
          const placement: SolverExplanationStep = { phase: `L${r.level} · block placement`, objective: `Choose the cheapest reachable rigid placement of the ${r.blocks} leaf blocks.`,
            observation: `${r.peeledAtoms} peeling moves first; then ${r.agreeingCells} cells agree with it and ${r.tornCells} are torn. Invariant repairs: ${r.repairs.parity} parity swaps, ${r.repairs.twist} twist and ${r.repairs.flip} flip adjustments.`,
            progress: progressAt(r, 'target') };
          const macroStep: SolverExplanationStep = { phase: `L${r.level} · recursive macro solve`, objective: `Solve the block arrangement as a standard Level ${r.level - 1} puzzle and lift each move 3x.`,
            observation: `${r.macroMoves} Level ${r.level - 1} moves lifted to ${r.liftedAtoms} Level ${r.level} moves${r.level - 1 === 1 ? ' (base case: Level 1 quotient solver).' : '.'}`, progress: progressAt(r, 'macro') };
          if (r.moveSystem === 'inner-square') {
            explanation.push(placement, macroStep, {
              phase: `L${r.level} · inner-square residual`, objective: 'Solve only what the recursion left with the certified expanded reduction: joint signature, pure 3-cycles on merged orbits, C3/C4/D4 pair tools.',
              observation: `${r.parityAtoms} signature atoms, ${r.placements} 3-cycles (${r.tearAtoms} atoms), ${r.orientationAtoms} orientation atoms.`, progress: progressAt(r, 'orientation') });
          } else {
            explanation.push(placement,
              { phase: `L${r.level} · tear repair`, objective: 'Re-seat only the torn cells with pure 3-cycles (after parity alignment).',
                observation: `${r.parityAtoms} parity atoms, ${r.placements} 3-cycles, ${r.tearAtoms} atoms.`, progress: progressAt(r, 'tears') },
              macroStep,
              { phase: `L${r.level} · orientation`, objective: 'Clear cell orientations: single-cell rolls, then certified pair re-orientations if needed.',
                observation: `${r.orientationAtoms} atoms.`, progress: progressAt(r, 'orientation') });
          }
          recursion.push({ level: r.level, cells: 20 ** r.level, blocks: r.blocks, peeledMoves: r.peeledAtoms, keptCells: r.agreeingCells,
            tornCells: r.tornCells, repairs: r.repairs, parityMoves: r.parityAtoms, threeCycles: r.placements, tearMoves: r.tearAtoms,
            macroMoves: r.macroMoves, orientationMoves: r.orientationAtoms, ms: r.timings, moveSystem: r.moveSystem ?? 'standard' });
          report = r.macro;
        }
        explanation.push(...solved.macroExplanation);
        explanation.push({ phase: 'independent replay', objective: 'Replay every output move from the input and require every cell home and untwisted.',
          observation: `${rawWord.length} raw atoms → ${merged.length} after merging → ${shortened.length} after commuting cancellation; ${checked.size} distinct moves checked with the model.`,
          progress: finalProgress });
        return {
          ...base, output_moves: shortened.map((a) => a.move), runtime_ms: performance.now() - start, move_count: shortened.length,
          success: true, explanation,
          final_strategy: `Recursive fractal reduction ${Array.from({ length: level }, (_, i) => `L${level - i}`).join(' → ')}${expanded ? ' (inner-square)' : ''}: keep every block placement the coarse moves explain, re-seat only torn cells, recurse on the block arrangement.`,
          notes: `${prefix.length ? '1 coset ring move; ' : ''}${describeReport(solved.report)}. Exactly solved by independent replay. Not optimal.`,
          recursion,
        };
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export const level2RecursiveFractalAlgorithm = createRecursiveFractalAlgorithm(2);
export const level3RecursiveFractalAlgorithm = createRecursiveFractalAlgorithm(3);
export const level4RecursiveFractalAlgorithm = createRecursiveFractalAlgorithm(4);
