import assert from 'node:assert/strict';
import test from 'node:test';
import type { MengerPuzzleState } from '../../../packages/engine/src/index';
import type { SolverMove } from '../../../packages/solver-core/src/algorithm/types';
import { createSeededRng, scrambleState } from '../../../packages/solver-core/src/benchmark/scramble';
import { mengerPuzzleModel as model } from '../../../packages/solver-core/src/model/mengerPuzzleModel';
import { pairToolWords } from '../../../packages/solver-core/src/algorithms/level2CertifiedTools';
import { rawReplay, sparseStateOf, type SparsePuzzleState } from '../../../packages/solver-core/src/algorithms/mengerCertifiedReduction';
import {
  getCachedSparseGroup, orientationFrames, parityBasis, parityVector, ROT_ID, rotInv, rotMul, type SparseAtom,
} from '../../../packages/solver-core/src/algorithms/mengerSparseGroup';
import {
  chooseMacroTarget, createRecursiveFractalAlgorithm, recursiveFractalContext,
} from '../../../packages/solver-core/src/algorithms/recursiveFractalSolver';
import { getAlgorithm, listAlgorithms } from '../../../packages/solver-core/src/index';

/** Replays a solution through the REAL engine (model.applyMove), not the sparse mechanics. */
const engineSolves = (state: MengerPuzzleState, moves: SolverMove[]): boolean => {
  let current = model.cloneState(state);
  for (const move of moves) {
    if (!model.isMoveLegal(current, move)) return false;
    current = model.applyMove(current, move);
  }
  return model.isSolved(current);
};
const scramble = (level: number, seed: number, length: number, pool?: (s: MengerPuzzleState) => SolverMove[]): MengerPuzzleState =>
  scrambleState(model, model.createState(level), createSeededRng(seed), length, pool).state;
const applyAtoms = (level: number, atoms: SparseAtom[]): MengerPuzzleState => {
  let state = model.createState(level);
  for (const a of atoms) state = model.applyMove(state, a.move);
  return state;
};

test('the three recursive solvers are registered as complete standard-system solvers (so the Lab lists them)', () => {
  for (const level of [2, 3, 4]) {
    const algorithm = getAlgorithm(`level${level}-recursive-fractal`);
    assert.ok(algorithm, `level${level}-recursive-fractal is registered`);
    assert.deepEqual(algorithm.completeIn, ['standard']);
    assert.deepEqual(algorithm.levelsSupported, [level]);
  }
  assert.ok(listAlgorithms().filter((a) => a.id.endsWith('-recursive-fractal')).length === 3);
});

test('Level 2: random full-generator scrambles are solved exactly, checked by the real engine', async () => {
  const algorithm = createRecursiveFractalAlgorithm(2);
  for (const [seed, length] of [[1, 20], [2, 20], [3, 60], [4, 100], [5, 100], [6, 200]] as const) {
    const state = scramble(2, seed, length);
    const result = await algorithm.solve(model, model.cloneState(state));
    assert.equal(result.success, true, `seed ${seed}: ${result.notes}`);
    assert.equal(result.move_count, result.output_moves.length);
    assert.ok(engineSolves(state, result.output_moves), `seed ${seed}: engine replay does not solve`);
  }
});

test('Level 3: random scrambles are solved exactly through a two-deep recursion, checked by the real engine', async () => {
  const algorithm = createRecursiveFractalAlgorithm(3);
  for (const [seed, length] of [[1, 20], [7, 50]] as const) {
    const state = scramble(3, seed, length);
    const result = await algorithm.solve(model, model.cloneState(state));
    assert.equal(result.success, true, `seed ${seed}: ${result.notes}`);
    assert.ok(engineSolves(state, result.output_moves), `seed ${seed}: engine replay does not solve`);
    const phases = result.explanation.map((s) => s.phase);
    assert.ok(phases.includes('L3 · recursive macro solve') && phases.includes('L2 · recursive macro solve'), 'recursion reaches Level 2');
    assert.ok(phases.some((p) => p.startsWith('L1 · ')), 'recursion reaches the Level 1 base case');
  }
});

test('coarse moves never cost 3-cycles at their own level; they are left to the recursion', async () => {
  const group = getCachedSparseGroup(3);
  // Scale-3 and scale-9 frames carry every 3x3x3 leaf block rigidly: no Level 3 tear.
  // (Scale-3 frames are fine slices of the Level 2 macro puzzle, so L2 may repair tears.)
  const coarse = group.atoms.filter((a) => a.kind === 'frame' && a.family !== 'frame-s1').map((a) => a.move);
  const state = scramble(3, 11, 40, () => coarse);
  const result = await createRecursiveFractalAlgorithm(3).solve(model, model.cloneState(state));
  assert.equal(result.success, true, result.notes);
  assert.match(result.notes, /^L3: 0 peeling moves; 8000\/8000 cells kept by the block placement, 0 torn → 0 3-cycles/);
  assert.ok(engineSolves(state, result.output_moves));
  // Scale-9 frames are coarse at EVERY level of the recursion: no 3-cycle anywhere.
  const top = group.atoms.filter((a) => a.kind === 'frame' && a.family === 'frame-s9').map((a) => a.move);
  const topState = scramble(3, 12, 40, () => top);
  const topResult = await createRecursiveFractalAlgorithm(3).solve(model, model.cloneState(topState));
  assert.equal(topResult.success, true, topResult.notes);
  assert.doesNotMatch(topResult.notes, /[1-9]\d* 3-cycles/);
  assert.ok(topResult.move_count <= 30, `top-scale scramble solved in ${topResult.move_count} moves`);
  assert.ok(engineSolves(topState, topResult.output_moves));
});

test('a single fine slice on top of coarse moves is peeled in one move instead of 3-cycles', async () => {
  const group = getCachedSparseGroup(3);
  const word = ['f:Y_s9_g0:90', 'f:X_s3_g2:180', 'f:Z_+4:90'].map((id) => group.atomById.get(id)!);
  const state = applyAtoms(3, word);
  const result = await createRecursiveFractalAlgorithm(3).solve(model, model.cloneState(state));
  assert.equal(result.success, true, result.notes);
  assert.match(result.notes, /^L3: 1 peeling moves; 8000\/8000 cells kept/);
  assert.ok(result.move_count <= 30, `${result.move_count} moves`);
  assert.ok(engineSolves(state, result.output_moves));
});

test('orientation-only defects (a C3 twist pair, a D4 flip pair) are cleared by transported pair tools', async () => {
  const group = getCachedSparseGroup(2);
  for (const labels of pairToolWords) {
    const atoms = labels.map((label) => {
      const at = label.lastIndexOf('@'); const target = label.slice(0, at);
      return group.atomById.get(target.startsWith('frame:') ? `f:${target.slice(6)}:${label.slice(at + 1)}` : `e:${target}:${label.slice(at + 1)}`)!;
    });
    const state = applyAtoms(2, atoms);
    const result = await createRecursiveFractalAlgorithm(2).solve(model, model.cloneState(state));
    assert.equal(result.success, true, result.notes);
    assert.ok(engineSolves(state, result.output_moves));
  }
});

/** Every invariant a reachable Level n-1 state satisfies (orbit, freedom, C3 sum, D4 flips, parity span). */
const assertReachableMacro = (level: number, sparse: SparsePuzzleState): void => {
  const ctx = recursiveFractalContext(level);
  const target = chooseMacroTarget(ctx, sparse);
  const { macro } = ctx;
  const frames = orientationFrames(macro);
  const siteOf = new Int32Array(macro.N); const rotation = new Uint8Array(macro.N);
  for (let h = 0; h < ctx.blocks.length; h++) {
    siteOf[ctx.macroSiteOfBlock[h]!] = ctx.macroSiteOfBlock[target.dest[h]!]!;
    rotation[ctx.macroSiteOfBlock[h]!] = target.rotation[h]!;
  }
  assert.equal(new Set(siteOf).size, macro.N, 'macro target is a bijection');
  const perm = new Map<number, number>(); siteOf.forEach((s, h) => perm.set(h, s));
  let vector = parityVector(macro, perm);
  for (const row of parityBasis(macro)) if ((vector >> BigInt(row.vector.toString(2).length - 1)) & 1n) vector ^= row.vector;
  assert.equal(vector, 0n, 'macro parity vector lies in the span');
  macro.orbits.forEach((sites, o) => {
    const fr = frames[o]!; let c3 = 0; let flips = 0;
    const order = (r: number): number => { let n = 1; let t = r; while (t !== ROT_ID) { t = rotMul[r]![t]!; n++; } return n; };
    const q = fr.freedom.find((r) => r !== ROT_ID);
    const q4 = fr.freedom.find((r) => order(r) === 4);
    const cyclic = q4 === undefined ? new Set<number>() : new Set([ROT_ID, q4, rotMul[q4]![q4]!, rotInv[q4]!]);
    for (const h of sites) {
      const d = siteOf[h]!;
      assert.equal(macro.orbitOf[d], o, 'block stays in its macro orbit');
      const f = rotMul[rotInv[fr.ref[d]!]!]![rotMul[rotation[h]!]![fr.ref[h]!]!]!;
      assert.ok(fr.freedom.includes(f), 'rotation lies in the orbit orientation freedom');
      if (fr.freedom.length === 3) c3 += f === ROT_ID ? 0 : f === q ? 1 : 2;
      if (fr.freedom.length === 8 && !cyclic.has(f)) flips++;
    }
    if (fr.freedom.length === 3) assert.equal(c3 % 3, 0, `C3 twist sum of macro orbit ${o}`);
    if (fr.freedom.length === 8) assert.equal(flips % 2, 0, `D4 flip parity of macro orbit ${o}`);
  });
};

test('the chosen macro target is always a reachable Level n-1 state', () => {
  for (const level of [2, 3]) {
    const group = getCachedSparseGroup(level);
    for (let seed = 1; seed <= (level === 2 ? 25 : 6); seed++) {
      assertReachableMacro(level, sparseStateOf(group, scramble(level, 100 + seed, level === 2 ? 80 : 40).cubies));
    }
  }
});

test('malformed and wrong-level inputs are rejected honestly', async () => {
  const algorithm = createRecursiveFractalAlgorithm(2);
  const state = model.createState(2);
  const group = getCachedSparseGroup(2);
  const a = 0; const b = group.orbits.find((o) => o !== group.orbits[group.orbitOf[a]!])![0]!;
  const cubies = state.cubies.map((c) => ({ ...c }));
  [cubies[a]!.currentPosition, cubies[b]!.currentPosition] = [cubies[b]!.currentPosition, cubies[a]!.currentPosition];
  const torn = await algorithm.solve(model, { ...state, cubies });
  assert.equal(torn.success, false);
  assert.match(torn.notes, /orbit/);
  const wrong = await createRecursiveFractalAlgorithm(3).solve(model, model.createState(2));
  assert.equal(wrong.success, false);
  const solved = await algorithm.solve(model, model.createState(2));
  assert.equal(solved.success, true); assert.equal(solved.move_count, 0);
});

test('Level 4: a full-pool scramble is solved through L4 → L3 → L2 → L1, confirmed by independent sparse replay', { timeout: 600000 }, async () => {
  const algorithm = createRecursiveFractalAlgorithm(4);
  const solved = model.createState(4);
  const state = scrambleState(model, solved, createSeededRng(3), 8, (s) => algorithm.scrambleMovePool!(model, s)).state;
  const result = await algorithm.solve(model, model.cloneState(state));
  assert.equal(result.success, true, result.notes);
  const group = getCachedSparseGroup(4);
  const atoms = result.output_moves.map((m) => group.atomById.get(`${m.targetKind === 'frame' ? 'f' : 'e'}:${m.frameId ?? m.extensionTargetId}:${m.angle}`)!);
  const replay = rawReplay(group, sparseStateOf(group, state.cubies), atoms).state;
  assert.ok(replay.siteOf.every((s, p) => s === p) && replay.rotation.every((r) => r === ROT_ID));
  assert.ok(['L4', 'L3', 'L2', 'L1'].every((l) => result.explanation.some((s) => s.phase.startsWith(`${l} · `))));
});
