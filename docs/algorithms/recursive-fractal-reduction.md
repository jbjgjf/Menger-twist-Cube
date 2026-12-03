# Recursive fractal reduction (`level2/3/4-recursive-fractal`)

Implementation: [`recursiveFractalSolver.ts`](../../packages/solver-core/src/algorithms/recursiveFractalSolver.ts),
primitives: [`recursiveFractalTools.ts`](../../packages/solver-core/src/algorithms/recursiveFractalTools.ts),
tests: [`research/recursive-fractal/test`](../../research/recursive-fractal/test/) (standard and inner-square),
comparison: [`research/recursive-fractal/compare.ts`](../../research/recursive-fractal/compare.ts).

One algorithm, registered three times (`level2-recursive-fractal`, `level3-recursive-fractal`,
`level4-recursive-fractal`), for **both** move systems, `standard` and `inner-square`. It reads
only the current state. It declares `completeIn: ['standard', 'inner-square']`, so the Lab lists it
next to the other complete solvers in either move-system menu. The inner-square variant is described
in [its own section](#inner-square-move-system).

## The idea

A Level n sponge is a Level n−1 sponge whose cells are 3×3×3 **leaf blocks**. Every frame of
scale ≥ 3 and every block extension above the leaf scale carries leaf blocks rigidly: on the block
arrangement it acts exactly like the corresponding Level n−1 move acts on cells. Only scale-1 slices
and leaf-block slabs **tear** blocks.

The existing complete solvers do not use this. The certified orbit reductions
(`level2-certified`, `level3-slice-reduction`, `level4-slice-reduction`) send *every* displaced cell
home with transported 3-cycles, including cells that a single coarse turn moved together with their
block. The block-quotient tower (`level3-block-quotient` → `level2-block-quotient` → `level1-quotient`)
uses the self-similarity but accepts only untorn states. Block restoration (`level{2,3,4}-block-restoration`)
tries a bounded beam search for untorn states and otherwise hands the whole state to the certified solver.

Recursive fractal reduction splits every state into the part the self-similar structure explains and
the part it does not, at every level of the recursion:

```
solve(Level n state):
  0. peel      while one tearing move raises the total rigid agreement of the leaf blocks, apply the best one
  1. place     choose the cheapest REACHABLE rigid placement Q of the leaf blocks (votes + invariant repair)
  2. parity    apply parity-basis words so every orbit's residual permutation is even
  3. tears     re-seat only the cells that disagree with Q, with pure 3-cycles
  4. recurse   Q is a Level n−1 state: solve it with solve(Level n−1), lift each move ×3, apply
               (Level 1 is the base case: the existing level1-quotient solver)
  5. orient    clear cell orientations: single-cell rolls, then transported pair tools
  6. verify    merge/cancel the word, replay it from the input on every selected site, check each
               distinct move with the puzzle model
```

So Level 4 runs L4 → L3 → L2 → L1. Each level sees only its own cells; the level below sees the
leaf blocks of the level above as its cells.

### 1. Choosing a reachable macro target

Every cell votes for each rigid placement of its home block (destination block, cube rotation) that
puts the cell where it is now. Blocks are assigned greedily, the most agreeing cells first, as a
bijection within each Level n−1 position orbit. Each block's rotation is stored as its
orbit-freedom element `f = ref[d]⁻¹ · R · ref[h]`, from the orientation frames of the Level n−1
group, so a chosen rotation is always in the orbit's orientation freedom.

The placement must be a state the recursive call can solve. Four invariants are therefore repaired,
each with the change that loses the fewest votes:

| Invariant of Level n−1 | Repair |
| --- | --- |
| C3 orbits: twist sum ≡ 0 (mod 3) | re-twist one block |
| D4 orbits: even number of flips | flip one block |
| orbit-parity vector in the span of the parity basis | swap two blocks of the offending orbit |
| block stays in its orbit, rotation in the orbit freedom | built into the parametrization |

These are exactly the conditions the certified reduction checks before it succeeds; the test
`the chosen macro target is always a reachable Level n-1 state` re-checks them on random inputs.
Because Q is reachable, its lift L(Q) is reachable at Level n, so the parity difference between the
input and L(Q) lies in the Level n parity span and step 2 always clears it.

### 3. Tear repair

Each torn cell has an exact target site, so per orbit the residual is an even permutation. The
pair transport of the certified solvers supplies, for any directed edge a → b, a few pure 3-cycles
(a b x) with different third sites x. The solver scores every such candidate:
`gain = [a fixed] + [b's piece lands home] + [x's piece lands home] − [x was already correct]`,
and applies the best gain per move. The two-cycle commutator construction of the certified solver
is used only when no candidate has positive gain, so the step always terminates.

### Primitives

The solver needs one pure 3-cycle per orbit and one pure pair re-orientation per C3/D4 orbit. It
reuses the verified words that already ship (`level2CertifiedTools`, the Level 3 certified data,
`level4CertifiedData`). At Levels 2 and 3 each word's full action is recomputed and its orbit is
read from that action. At Level 4 a full re-verification of 3,050 words costs about 30 s, so words
are resolved lazily from their certificate's orbit label, acting on that orbit only. Correctness
never rests on this: the final independent replay rejects any word that does not solve the state.

## Completeness

By induction on the level. Level 1 is complete (`level1-quotient`). For Level n: step 1 always
returns a reachable Q; step 2 always succeeds because both the input and L(Q) are reachable; step 3
always succeeds on an even per-orbit permutation (pair transport is exhaustive); step 4 succeeds by
the induction hypothesis; after it every cell is home, so step 5 faces a reachable orientation-only
state, which rolls and pair tools clear. Peeling is an optimization and cannot affect this argument.
No step has a search budget or a fallback to another full-state solver.

This relies on the four invariants above being *all* the constraints of the Level n−1 group. That is
what the completeness proofs for Levels 2–4 establish for the certified reductions; this document
does not re-prove it.

## Results

Same seeded scrambles for both solvers, drawn from the reference solver's generator set exactly as
`runBenchmark` draws them. Every solution was replayed through the real engine (Levels 2–3) or by
independent sparse replay (Level 4). Raw data:
[`research/results/recursive-fractal-comparison.json`](../../research/results/recursive-fractal-comparison.json).

| Level | Scramble length | Seeds | Reference | Shorter than reference | Median moves (recursive / reference) | Median ms (recursive / reference) |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | 20 | 1–10 | `level2-certified` | 10 / 10 | 1,133 / 2,819 | 80 / 68 |
| 2 | 100 | 1–10 | `level2-certified` | 8 / 10 | 3,813 / 4,047 | 178 / 95 |
| 3 | 20 | 1–3 | `level3-slice-reduction` | 3 / 3 | 112,040 / 340,664 | 3,233 / 480,402 |
| 3 | 100 | 1–3 | `level3-slice-reduction` | 3 / 3 | 340,394 / 420,861 | 5,041 / 663,168 |
| 4 | 20 | 1–3 | — (reference not re-run) | — | 270,688 / — | 42,783 / — |
| 4 | 20 | 2 | `level4-slice-reduction` ([committed run](../../research/results/level4-certified-length20-seed2.json)) | 1 / 1 | 270,688 / 3,597,367 | ≈43,000 / ≈93,000 |

All solutions above were verified. The Level 4 rows for seeds 1–3 are recursive only (196,484, 270,688 and 274,734 moves); the
reference takes minutes per seed, so it was compared only on seed 2, against the committed run.

Times are one machine's wall clock and are descriptive only.

## Why it is shorter, and when it is not

Coarse moves cost nothing at their own level: a state scrambled only by top-scale frames is solved
with no 3-cycle anywhere (test `coarse moves never cost 3-cycles at their own level`), and a single
fine slice on top of coarse moves is peeled in one move. The certified solvers pay transported
3-cycles for every cell those coarse moves displaced; that is where the factor of ≈13 at Level 4
comes from.

The advantage shrinks as fine moves dominate. Deep Level 2 scrambles from the full generator set
tear most blocks: only about a third of the cells agree with any rigid placement, and the method is
then a certified reduction with a different target, so its length is comparable to `level2-certified`
(8 of 10 shorter at 100 moves, 2 longer). At Level 3 the gap narrows from ≈3× at 20 moves to
≈1.2× at 100 moves, but the time stays about 130× lower, because the reference spends most of its
time on long 3-cycle words for cells that the recursion handles one level down.

## Inner-square move system

The inner-square system adds **rings**: rotations of a square subset of cells inside a single layer.
Two facts make the recursion carry over almost unchanged:

1. Every coarse move (frames of scale ≥ 3, block extensions above the leaf scale) is the same move in
   both systems, so the moves that carry leaf blocks rigidly are exactly the standard ones.
2. A ring turns one layer of cells, and a leaf block is three layers thick, so **every ring tears
   blocks**. No ring lifts to a block-rigid move.

So the block arrangement is always a **standard** Level n−1 puzzle, and the recursion below the top
level stays standard. Only the top level sees rings, in peeling and in the cells the recursion
cannot explain. The top level is solved in a different order:

```
solve_inner_square(Level n state), n = 3, 4:
  0. peel      greedy tearing moves, rings included
  1. place     the same reachable rigid placement Q (votes + invariant repair against the standard Level n−1 group)
  2. recurse   solve Q with the standard recursion, lift x3, apply: every cell that agreed with Q is now home
  3. residual  only the cells still wrong, with the certified inner-square reduction:
               joint Z4/Z3 signature normalization, pure 3-cycles on the merged orbits
               (scored greedy placement as in step 3 above), C3/C4/D4 pair tools and the D4 commutator
  4. verify    merge/cancel, independent replay, every distinct move checked with the inner-square model
```

The recursion comes first because the inner-square invariants (the joint signature Ψ of
[`inner-square-completeness.md`](../proofs/inner-square-completeness.md)) are defined relative to the
solved state. After step 2 the remaining state is still in the inner-square group H (the input and
the lifted standard word both are), so step 3 is the certified expanded reduction run on a state
whose kept cells are already home. Its 3-cycle and orientation phases skip every orbit with nothing
left to do. Completeness follows from that reduction's constructive proof together with the standard
recursion.

At **Level 2** the inner-square group H contains the standard group G with index 2
(`level2-inner-square-coset`): a state with ψ = 1 needs exactly one ring quarter turn to enter G.
The Level 2 solver applies that turn when needed and then runs the standard recursion.

Results on the inner-square system (same seeded scrambles for both solvers, drawn from the reference
solver's generator set, which includes rings; Levels 2–3 verified by the real engine):

| Level | Scramble length | Seeds | Reference | Shorter than reference | Median moves (recursive / reference) | Median ms (recursive / reference) |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | 20 | 1–5 | `level2-inner-square-coset` | 4 / 5 | 678 / 1,979 | 89 / 2,006 |
| 2 | 100 | 1–5 | `level2-inner-square-coset` | 0 / 5 | 3,974 / 2,673 | 194 / 3,164 |
| 3 | 20 | 1–3 | `level3-inner-square-certified` | 3 / 3 | 37,773 / 386,750 | 4,178 / 5,410 |
| 3 | 100 | 1–3 | `level3-inner-square-certified` | 3 / 3 | 298,959 / 938,539 | 11,700 / 6,521 |
| 4 | 20 | 1–2 | — (reference not run) | — | 151,046 and 14,660 | 152,599 and 75,232 |

At Level 2 the reference ends in `level2-slice-reduction`, a search-based solver that is strong on
deep scrambles. Against it the recursion wins only on short scrambles. At Level 3 the recursion is
3–17× shorter, because the certified reduction pays transported 3-cycles for every cell a coarse
move displaced. At Level 4 the reference was not re-run: for comparison only, its published mean at
scramble length 1,000 is 19.5 million moves ([inner-square results](../research/inner-square-results.md)).
The Level 4 rows are verified by independent sparse replay inside the solver.

![Recursive decomposition panel after an inner-square Level 3 solve in the Lab](img/recursive-fractal-inner-square-L3-panel.png)

## Running it

```bash
npm run test:recursive                                   # 15 tests (9 standard, 6 inner-square), includes one Level 4 solve
npm run bench -- --algorithm=level3-recursive-fractal --level=3 --move-system=standard --seeds=1,2,3 --length=20
node --import tsx research/recursive-fractal/compare.ts levels=2 lengths=20,100 seeds=1-10
node --import tsx research/recursive-fractal/compare.ts system=inner-square levels=2,3 lengths=20,100 seeds=1-3
```

In the Lab: either move system ("Historical system" or the default inner-square system), any of
Levels 2–4, algorithm `levelN-recursive-fractal`. After a solve, the **Recursive decomposition** panel shows, per level,
how many cells the block placement kept, how many were torn, and how many moves each level paid.

![Recursive decomposition panel after a Level 4 solve in the Lab](img/recursive-fractal-L4-panel.png)

## Limits

- Inner-square: the residual after the recursion uses the certified expanded transport. At Level 4
  that transport builds dense pair tables for every touched orbit (and a color-pair table for the
  25,248-site merged orbit), so a Level 4 inner-square solve takes minutes, mostly spent there.
- Solutions are not optimal, and peeling is greedy with one-move lookahead.
- Primitive words are reused from the certified solvers; this method changes how a state is
  decomposed, not how a single 3-cycle is built.
