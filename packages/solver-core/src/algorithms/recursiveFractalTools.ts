import { pairToolWords, threeCycleWords } from './level2CertifiedTools';
import { level3C3TwisterWords, level3D4FlipPairWord, level3ThreeCycleWords } from './level3SliceReductionCertifiedData';
import { level3PureToolWords } from './level3SliceReductionToolData';
import { level4CertifiedData } from './level4CertifiedData';
import { actionOver, fullAction, type SparseAtom, type SparseGroup } from './mengerSparseGroup';

/**
 * The recursive fractal solver needs, at every level it reduces, the same two
 * kinds of primitive any commutator method needs: one pure 3-cycle per position
 * orbit, and one pure pair re-orientation per orbit with a joint orientation
 * constraint (C3 twist sum, D4 flip parity). Verified primitives already exist
 * for Levels 2, 3 and 4, shipped in three formats; this module normalizes them.
 *
 * Levels 2 and 3 are small: every word's full action is recomputed here and its
 * orbit is read from that action, never from a stored index. Level 4 has 3,050
 * certified words whose full re-verification costs ~30 s, so its words are
 * resolved lazily, per orbit, from their certificate's orbit label (the same
 * labels `level4-slice-reduction` trusts; `npm run prove:l4` re-checks them).
 * Only the action on the labelled orbit is computed. Every solve still ends
 * with an independent replay of the whole output word, so a wrong primitive
 * could only make a solve fail, never report a wrong solution.
 */
export interface CyclePrimitive { word: SparseAtom[]; cycle: [number, number, number] }
export interface PairPrimitive { word: SparseAtom[]; pair: [number, number] }
export interface PrimitiveLibrary {
  cycle(orbit: number): CyclePrimitive;
  pair(orbit: number): PairPrimitive | undefined;
}

const level2AtomId = (label: string): string => {
  const at = label.lastIndexOf('@');
  const target = label.slice(0, at); const angle = label.slice(at + 1);
  return target.startsWith('frame:') ? `f:${target.slice(6)}:${angle}` : `e:${target}:${angle}`;
};

const resolveWord = (group: SparseGroup, ids: readonly string[]): SparseAtom[] => ids.map((id) => {
  const atom = group.atomById.get(id);
  if (!atom) throw new Error(`Primitive names an atom that is not legal at Level ${group.level}: ${id}`);
  return atom;
});

const asCycle = (group: SparseGroup, word: SparseAtom[], action: ReturnType<typeof fullAction>): CyclePrimitive | undefined => {
  if (action.size !== 3) return undefined;
  const a = action.keys().next().value!;
  const b = action.get(a)![0]; const c = action.get(b)?.[0];
  if (b === a || c === undefined || c === a || action.get(c)?.[0] !== a) return undefined;
  if (group.orbitOf[b] !== group.orbitOf[a] || group.orbitOf[c] !== group.orbitOf[a]) return undefined;
  return { word, cycle: [a, b, c] };
};
const asPair = (word: SparseAtom[], action: ReturnType<typeof fullAction>): PairPrimitive | undefined => {
  if (action.size !== 2 || [...action].some(([s, [t]]) => s !== t)) return undefined;
  const [s, t] = action.keys();
  return { word, pair: [s!, t!] };
};

/** Eager library for Levels 2 and 3: full action of every word, shortest per orbit. */
const eagerLibrary = (group: SparseGroup, cycles: string[][], pairs: string[][]): PrimitiveLibrary => {
  const cycleBy = new Map<number, CyclePrimitive>();
  for (const ids of cycles) {
    const word = resolveWord(group, ids);
    const tool = asCycle(group, word, fullAction(word));
    if (!tool) continue; // a wider pure tool; its orbit has a separate 3-cycle word
    const orbit = group.orbitOf[tool.cycle[0]]!;
    const previous = cycleBy.get(orbit);
    if (!previous || word.length < previous.word.length) cycleBy.set(orbit, tool);
  }
  if (cycleBy.size !== group.orbits.length) throw new Error(`Level ${group.level}: pure 3-cycles cover ${cycleBy.size}/${group.orbits.length} orbits`);
  const pairBy = new Map<number, PairPrimitive>();
  for (const ids of pairs) {
    const word = resolveWord(group, ids);
    const tool = asPair(word, fullAction(word));
    if (!tool) throw new Error(`Level ${group.level}: pair tool is not a pure re-orientation`);
    const orbit = group.orbitOf[tool.pair[0]]!;
    if (group.orbitOf[tool.pair[1]] !== orbit) throw new Error('Pair tool spans two orbits');
    const previous = pairBy.get(orbit);
    if (!previous || word.length < previous.word.length) pairBy.set(orbit, tool);
  }
  return { cycle: (orbit) => cycleBy.get(orbit)!, pair: (orbit) => pairBy.get(orbit) };
};

/** Lazy library for Level 4: resolve an orbit's certified word on first use, acting on that orbit only. */
const lazyLibrary = (group: SparseGroup): PrimitiveLibrary => {
  const cycleIds = new Map(level4CertifiedData.tools.map((t) => [t.orbit, t.word]));
  const pairIds = new Map(level4CertifiedData.pairTwisters.map((t) => [t.orbit, t.word]));
  if (cycleIds.size !== group.orbits.length) throw new Error(`Level 4: certificates cover ${cycleIds.size}/${group.orbits.length} orbits`);
  const cycleBy = new Map<number, CyclePrimitive>(); const pairBy = new Map<number, PairPrimitive | undefined>();
  return {
    cycle(orbit) {
      let tool = cycleBy.get(orbit);
      if (!tool) {
        const word = resolveWord(group, cycleIds.get(orbit)!);
        tool = asCycle(group, word, actionOver(word, group.orbits[orbit]!));
        if (!tool) throw new Error(`Level 4 certificate for orbit ${orbit} is not a 3-cycle on that orbit`);
        cycleBy.set(orbit, tool);
      }
      return tool;
    },
    pair(orbit) {
      if (!pairBy.has(orbit)) {
        const ids = pairIds.get(orbit);
        let tool: PairPrimitive | undefined;
        if (ids) {
          const word = resolveWord(group, ids);
          tool = asPair(word, actionOver(word, group.orbits[orbit]!));
          if (!tool) throw new Error(`Level 4 pair certificate for orbit ${orbit} is not a pure pair on that orbit`);
        }
        pairBy.set(orbit, tool);
      }
      return pairBy.get(orbit);
    },
  };
};

const cache = new WeakMap<SparseGroup, PrimitiveLibrary>();
export const recursiveFractalPrimitives = (group: SparseGroup): PrimitiveLibrary => {
  let library = cache.get(group);
  if (library) return library;
  if (group.level === 2) library = eagerLibrary(group, threeCycleWords.map((w) => w.map(level2AtomId)), pairToolWords.map((w) => w.map(level2AtomId)));
  else if (group.level === 3) library = eagerLibrary(group,
    [...level3ThreeCycleWords, ...level3PureToolWords].map((t) => [...t.word]),
    [...level3C3TwisterWords.map((t) => [...t.word]), [...level3D4FlipPairWord]]);
  else if (group.level === 4) library = lazyLibrary(group);
  else throw new Error(`No reduction primitives for Level ${group.level}`);
  cache.set(group, library);
  return library;
};
