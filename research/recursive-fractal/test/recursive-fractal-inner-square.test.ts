import assert from 'node:assert/strict';
import test from 'node:test';
import type { MengerPuzzleState } from '../../../packages/engine/src/index';
import type { SolverMove } from '../../../packages/solver-core/src/algorithm/types';
import { createSeededRng, scrambleState } from '../../../packages/solver-core/src/benchmark/scramble';
import { innerSquareMengerPuzzleModel as model } from '../../../packages/solver-core/src/model/mengerPuzzleModel';
import { getCachedSparseGroup } from '../../../packages/solver-core/src/algorithms/mengerSparseGroup';
import { innerSquareCosetOf } from '../../../packages/solver-core/src/algorithms/level2InnerSquareCosetSolver';
import { createRecursiveFractalAlgorithm } from '../../../packages/solver-core/src/algorithms/recursiveFractalSolver';
import { getAlgorithm } from '../../../packages/solver-core/src/index';

/** Replays a solution through the REAL engine under the inner-square move system. */
const engineSolves = (state: MengerPuzzleState, moves: SolverMove[]): boolean => {
  let current = model.cloneState(state);
  for (const move of moves) {
    if (!model.isMoveLegal(current, move)) return false;
    current = model.applyMove(current, move);
  }
  return model.isSolved(current);
};
const isRing = (move: SolverMove): boolean => move.targetId.startsWith('ring:');

test('inner-square: all three recursive solvers declare completeness in both move systems', () => {
  for (const level of [2, 3, 4]) {
    const algorithm = getAlgorithm(`level${level}-recursive-fractal`)!;
    assert.deepEqual(algorithm.completeIn, ['standard', 'inner-square']);
    assert.deepEqual(algorithm.moveSystemsSupported, ['standard', 'inner-square']);
  }
});

test('inner-square Level 2: scrambles that use ring turns are solved exactly, checked by the real engine', async () => {
  const algorithm = createRecursiveFractalAlgorithm(2);
  let usedRings = 0;
  for (const [seed, length] of [[1, 20], [2, 20], [3, 60], [4, 100]] as const) {
    const state = scrambleState(model, model.createState(2), createSeededRng(seed), length, (s) => algorithm.scrambleMovePool!(model, s));
    usedRings += state.moves.filter(isRing).length;
    const result = await algorithm.solve(model, model.cloneState(state.state));
    assert.equal(result.success, true, `seed ${seed}: ${result.notes}`);
    assert.ok(engineSolves(state.state, result.output_moves), `seed ${seed}: engine replay does not solve`);
  }
  assert.ok(usedRings > 0, 'the scrambles exercised ring turns');
});

test('inner-square Level 2: a state outside the standard group (ψ = 1) is first moved into it by one ring turn', async () => {
  const solved = model.createState(2);
  const ring = model.legalMoves(solved).find((m) => isRing(m) && innerSquareCosetOf(model.applyMove(solved, m).cubies) === 1);
  assert.ok(ring, 'some ring quarter turn leaves the standard coset');
  const state = model.applyMove(solved, ring);
  const result = await createRecursiveFractalAlgorithm(2).solve(model, model.cloneState(state));
  assert.equal(result.success, true, result.notes);
  assert.ok(engineSolves(state, result.output_moves));
  assert.ok(result.explanation.some((s) => s.phase === 'L2 · inner-square coset'));
});

test('inner-square Level 3: ring-heavy scrambles are solved; the block recursion stays standard, the residual is inner-square',
  { timeout: 600000 }, async () => {
    const algorithm = createRecursiveFractalAlgorithm(3);
    for (const [seed, length] of [[1, 20], [5, 40]] as const) {
      const scrambled = scrambleState(model, model.createState(3), createSeededRng(seed), length, (s) => algorithm.scrambleMovePool!(model, s));
      assert.ok(scrambled.moves.some(isRing), `seed ${seed} uses ring turns`);
      const result = await algorithm.solve(model, model.cloneState(scrambled.state));
      assert.equal(result.success, true, `seed ${seed}: ${result.notes}`);
      assert.ok(engineSolves(scrambled.state, result.output_moves), `seed ${seed}: engine replay does not solve`);
      assert.equal(result.recursion?.[0]?.moveSystem, 'inner-square');
      assert.ok(result.recursion!.slice(1).every((r) => r.moveSystem === 'standard'), 'macro levels use the standard system');
      // Ring atoms in the output can only come from peeling or the certified residual, never from the lifted recursion.
      assert.ok(result.explanation.some((s) => s.phase === 'L3 · inner-square residual'));
    }
  });

test('inner-square Level 3: a single ring turn is peeled in one move, with no 3-cycles', { timeout: 600000 }, async () => {
  const group = getCachedSparseGroup(3, 'inner-square');
  const ring = group.atoms.find((a) => a.family === 'inner-square' && a.angle === 90 && a.map.size === 4)!;
  assert.ok(ring);
  const state = model.applyMove(model.createState(3), ring.move);
  const result = await createRecursiveFractalAlgorithm(3).solve(model, model.cloneState(state));
  assert.equal(result.success, true, result.notes);
  assert.ok(engineSolves(state, result.output_moves));
  assert.equal(result.move_count, 1);
  assert.equal(result.recursion?.[0]?.threeCycles, 0);
});

test('inner-square: solved and wrong-level inputs are handled honestly', async () => {
  const algorithm = createRecursiveFractalAlgorithm(2);
  const solved = await algorithm.solve(model, model.createState(2));
  assert.equal(solved.success, true);
  assert.equal(solved.move_count, 0);
  const wrong = await createRecursiveFractalAlgorithm(3).solve(model, model.createState(2));
  assert.equal(wrong.success, false);
});
