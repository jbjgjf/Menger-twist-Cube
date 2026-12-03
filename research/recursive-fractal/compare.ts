/**
 * Recursive fractal reduction vs. the existing complete solver of each level,
 * on identical seeded scrambles (the reference solver's generator set, exactly
 * as `runBenchmark` scrambles). Every solution is checked: Levels 2-3 by the
 * real engine, Level 4 by the solver's own independent sparse replay.
 *
 *   node --import tsx research/recursive-fractal/compare.ts [levels=2,3] [lengths=20,100] [seeds=1-5] [system=standard|inner-square] [--no-reference]
 *
 * Results are appended to research/results/recursive-fractal-comparison.json.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createSeededRng, getAlgorithm, innerSquareMengerPuzzleModel, mengerPuzzleModel, scrambleState } from '../../packages/solver-core/src/index';

const arg = (name: string, fallback: string): string => process.argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const range = (spec: string): number[] => spec.split(',').flatMap((part) => {
  const [a, b] = part.split('-').map(Number);
  return b === undefined ? [a!] : Array.from({ length: b - a! + 1 }, (_, i) => a! + i);
});
const levels = range(arg('levels', '2,3'));
const lengths = range(arg('lengths', '20,100'));
const seeds = range(arg('seeds', '1-5'));
const withReference = !process.argv.includes('--no-reference');
const system = arg('system', 'standard') as 'standard' | 'inner-square';
const model = system === 'inner-square' ? innerSquareMengerPuzzleModel : mengerPuzzleModel;
const referenceFor = (level: number): string => system === 'inner-square'
  ? (level === 2 ? 'level2-inner-square-coset' : `level${level}-inner-square-certified`)
  : (level === 2 ? 'level2-certified' : `level${level}-slice-reduction`);
const out = 'research/results/recursive-fractal-comparison.json';

interface Row { system?: string; level: number; length: number; seed: number; algorithm: string; success: boolean; verified: boolean; moves: number; ms: number }
const rows: Row[] = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')).rows : [];
const has = (level: number, length: number, seed: number, algorithm: string): boolean =>
  rows.some((r) => (r.system ?? 'standard') === system && r.level === level && r.length === length && r.seed === seed && r.algorithm === algorithm);
const save = (): void => writeFileSync(out, `${JSON.stringify({
  note: 'Identical seeded scrambles per (level, length, seed), drawn from the reference solver\'s generator set as runBenchmark does. '
    + 'Levels 2-3 verified by replay through the real engine; Level 4 by independent sparse replay inside the solver. '
    + 'Each process warms every solver once on the solved cube; times are single-machine wall clock, not a performance claim.',
  rows,
}, null, 2)}\n`);

for (const level of levels) {
  const fractal = getAlgorithm(`level${level}-recursive-fractal`)!;
  const reference = getAlgorithm(referenceFor(level))!;
  const pool = reference.scrambleMovePool ? (s: Parameters<typeof model.legalMoves>[0]) => reference.scrambleMovePool!(model, s) : undefined;
  const algorithms = withReference ? [fractal, reference] : [fractal];
  for (const algorithm of algorithms) await algorithm.solve(model, model.createState(level));
  for (const length of lengths) for (const seed of seeds) {
    if (has(level, length, seed, fractal.id) && (!withReference || has(level, length, seed, reference.id))) continue;
    const state = scrambleState(model, model.createState(level), createSeededRng(seed), length, pool).state;
    for (const algorithm of algorithms) {
      if (has(level, length, seed, algorithm.id)) continue;
      const result = await algorithm.solve(model, model.cloneState(state));
      let verified = result.success;
      if (verified && level <= 3) {
        let current = model.cloneState(state);
        for (const move of result.output_moves) current = model.applyMove(current, move);
        verified = model.isSolved(current);
      }
      rows.push({ system, level, length, seed, algorithm: algorithm.id, success: result.success, verified, moves: result.move_count, ms: Math.round(result.runtime_ms) });
      console.log(`${system} L${level} len${length} seed${seed} ${algorithm.id}: ${result.success ? `${result.move_count} moves` : 'FAILED'} in ${Math.round(result.runtime_ms)} ms${verified ? ' (verified)' : ''}`);
      save();
    }
  }
}
