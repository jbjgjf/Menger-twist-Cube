# Menger Cube

Menger Cube is a research platform for generalized higher-order Menger-sponge twisty puzzles, built around three independent pieces:

- **`apps/play`** — the React + Three.js game, manual play only: orbitable 3D scene, frame/extension rotations, undo/redo, scramble, keyboard controls.
- **`packages/solver-core`** + **`packages/engine`** — a headless solver engine: puzzle mechanics, a `PuzzleModel`/`SolverAlgorithm` interface pair, an algorithm registry, a solver debug channel, and a reproducible benchmark runner. Runs in the browser or in plain Node with no UI dependency.
- **`apps/lab`** — the algorithm visualization space: scrambles and solves on a centered 3D cube, replays solutions move by move (play/pause/step/speed controls), streams solver debug logs, and compares live runs against JSON results produced by the benchmark CLI.

See [`docs/architecture/overview.md`](docs/architecture/overview.md) for how these fit together and why they're split this way.

## Requirements

- Node.js 22.3 or newer (required by the `cubing` dependency)
- npm 10+ (for npm workspaces)

## Setup

```bash
npm install
```

This installs all workspaces (`packages/*`, `apps/*`) in one pass.

## Development

```bash
npm run dev       # apps/play, the game — http://localhost:5173
npm run dev:lab   # apps/lab, the solver dashboard — http://localhost:5175
```

## Build

```bash
npm run build       # builds every workspace that defines a build script
npm run typecheck    # type-checks every workspace
```

## Solver benchmarks

```bash
npm run bench -- --algorithm=level1-quotient --level=1 --count=20 --length=20
```

Runs the registered algorithm against `count` seeded scrambles and writes a JSON result to `research/results/` (override with `--out=<path>`). Same seed list always produces the same scrambles and the same move-count/success outcomes, so results are diffable across commits. Run `npm run bench -- --help` for all options.

Load any of those JSON files into `apps/lab` ("Compare against a committed CLI result") to see them alongside a live run.

Level 4 now has a full standard-generator solver:

```bash
npm run bench -- --move-system=standard --algorithm=level4-slice-reduction --level=4 --seeds=1 --length=5
npm run prove:l4
```

Its 3,050 independent orbit certificates determine the exact state-space order
(`log10 |G4| = 244936.58485676695…`) and prove **52,662 ≤ G4 ≤ 23,645,070**
in the target-turn metric. A general-level legal-move formula also gives
`G_n = Ω(20^n/n)`. See the [proof](docs/proofs/level4-completeness.md) and
[solver description](docs/algorithms/level4-slice-reduction-solver.md).

## Recursive fractal reduction

`level2-recursive-fractal`, `level3-recursive-fractal` and `level4-recursive-fractal` solve both
move systems (standard and inner-square) recursively: a Level n state is reduced until its 3×3×3 leaf blocks are rigid, the
block arrangement is solved as a Level n−1 puzzle by the same algorithm (down to the Level 1 base
case), and each macro move is lifted back. Only cells torn by fine moves (including every inner-square
ring) are re-seated with 3-cycles; in the inner-square system that residual goes through the certified
expanded reduction.
On the committed Level 4 scramble (seed 2, length 20) it needs 270,688 moves instead of 3,597,367.

```bash
npm run test:recursive
node --import tsx research/recursive-fractal/compare.ts levels=2 lengths=20,100 seeds=1-10
```

See the [algorithm description](docs/algorithms/recursive-fractal-reduction.md). In the Lab, pick
"Historical system" to list it.

## Inner-square system (current research)

Lab and the benchmark CLI default to the expanded system containing slice,
recursive extension, and every legal single-plane square-envelope subset rotation
at Levels 2–4. The geometry scope and exact certificates are described in the
[expanded proof](docs/proofs/inner-square-completeness.md).

```bash
npm run bench -- --level=3 --seeds=101 --length=100
npm run test:inner-square
npm run audit:inner-square
npm run prove:inner-square
```

Levels 3/4 use `level3-inner-square-certified` / `level4-inner-square-certified`.
Historical slice-reduction algorithms require `--move-system=standard`.
Expanded Level4 has 1,294 position orbits, a 403,271-digit exact group order,
and a counting lower bound of 81,274 target turns. This is a lower bound, not an
optimal solver result. See the [study record](docs/research/inner-square-study.md)
for the comparison protocol and open questions.

## Repository layout

```text
apps/
  play/        the game (React + React Three Fiber)
  lab/         algorithm lab (3D solve replay, scramble/solve controls, benchmarks)
packages/
  engine/      pure puzzle mechanics — positions, frames, turn targets, move application
  solver-core/ PuzzleModel + SolverAlgorithm interfaces, registry, benchmark runner, CLI
research/
  results/     committed, reproducible benchmark JSON output
docs/
  architecture/  system overview, ADRs' supporting context
  adr/           architecture decision records
  algorithms/    one doc per solver algorithm
  research/      benchmark methodology and how to add new experiments
  play/          player-facing controls reference
```

`packages/engine` and `packages/solver-core` are consumed as TypeScript source directly (their `package.json` `exports` point at `./src/index.ts`) — there is no separate build step for them. Vite transforms them on the fly for the apps, and `tsx` runs the CLI directly under Node. This keeps the monorepo simple: add a file, export it from the package's `index.ts`, and every consumer sees it immediately.

## Play app

The control panel exposes Level 1 through Level 5:

- Levels 1–2: competitive-manual play.
- Level 3: assisted-manual play (target counts are large enough to need depth navigation).
- Level 4: full 160,000-cubie rendering **on desktop only** — a precise pointer on a viewport at least
  1024px wide. On a phone it falls back to the research/evaluation UI, and the level rebuilds itself if
  the window crosses that threshold mid-session.
- Level 5: research/evaluation UI only on every device — target counts and solver/benchmark surfaces,
  no full cubie rendering.

Puzzle generation, frame targets, and extension targets scale with level; see [`docs/architecture/interaction-architecture.md`](docs/architecture/interaction-architecture.md) for the generation rules and target-count formulas.

### Mouse

| Action | Control |
| --- | --- |
| Orbit camera | Left drag |
| Zoom | Scroll |
| Select frame | Tap/click a cubie face or guide |
| Select extension target | Switch to Extension mode, then tap an edge block |
| Cycle the selected frame's axis | Tap the same cubie again (three taps walk the two deep axes and the face axis) |
| Drag rotation preview | Drag highlighted cubies or a guide |

A press on a highlighted cubie is a tap or a drag depending on how far it travels: below the commit
threshold in `apps/play/src/input/twistGesture.ts` it releases as a tap and cycles the axis, at or above it
the frame turns. Both ends of the gesture read that one constant — when they disagreed, touches that landed
between the two thresholds neither turned the frame nor cycled the axis, which made tap-to-cycle look absent
on phones while working on a mouse.

### Keyboard

| Action | Key |
| --- | --- |
| Toggle Slice / Extension mode | `Tab` |
| Select first nine frames | `1` to `9` |
| Previous / next frame across all frames | `Q` / `E` |
| Previous / next extension at current depth | `Q` / `E` in Extension mode |
| Extension depth shallower / deeper | `-` / `=` in Extension mode |
| Rotate selected frame -90 | `A` or `J` |
| Rotate selected frame +90 | `D` or `L` |
| Rotate selected frame 180 | `S` or `K` |
| Rotate selected extension | Same `A/S/D` or `J/K/L` turn keys in Extension mode |
| Quick-turn frame +90 | `Shift` + `1` to `9` |
| Quick-turn frame -90 | `Alt` + `1` to `9` |
| Scramble | `G` |
| Undo / redo | `U` / `R` |
| Reset puzzle | `Backspace` |
| Toggle transparent view | `T` |
| Toggle frame guides | `F` |
| Camera reset / front / top / side | `C` / `V` / `B` / `N` |

Keyboard bindings are centralized in `apps/play/src/input/keyboardControls.ts` and generated from the active level's turn targets rather than hardcoded per target — see `findKeyboardCommand`.

## apps/lab — the algorithm lab

All solver interaction lives in `apps/lab` (the Play app is manual play only). **Level 3 runs on desktop
only**: a solve scrambles 8,000 cells, runs for minutes, and replays hundreds of thousands of moves, so on a
phone the scramble/solve/benchmark controls are disabled rather than left to stall the tab. Levels 1–2 and
importing committed CLI results work on every device. The lab scrambles a cube with a seeded, reproducible scramble, runs any registered algorithm, and replays the solution move by move on a centered 3D cube with play / pause / stop / step / jump controls and a 0.1–1.0s per-move speed slider. A debug log streams the solver's phase events (calibration, cubing attempts, fallbacks) live via `onSolverDebug`, solve records persist to `localStorage`, and CLI-generated benchmark JSON files can be imported for comparison.

**Level 4 is a desktop results view:** its 160,000-cell scramble, solve and
benchmark run in workers. It displays numerical results and phase logs without
a Lab 3D scene or per-move playback. Node runs can use roughly 1–2 GB and emit
millions of moves. Headless puzzle states now materialize cells independently
of the Play app's rendering policy.

## Documentation

- [`docs/architecture/overview.md`](docs/architecture/overview.md) — how the packages/apps fit together and why.
- [`docs/architecture/interaction-architecture.md`](docs/architecture/interaction-architecture.md) — turn target generation, interaction tiers, keyboard grammar.
- [`docs/architecture/rotation-legality-design-log.md`](docs/architecture/rotation-legality-design-log.md) — rigid-body endpoint and swept-collision legality rules.
- [`docs/algorithms/level1-quotient-solver.md`](docs/algorithms/level1-quotient-solver.md) — the Level 1 solver algorithm.
- [`docs/algorithms/level2-block-quotient-solver.md`](docs/algorithms/level2-block-quotient-solver.md) — the Level 2 block-quotient solver.
- [`docs/algorithms/level2-slice-reduction-solver.md`](docs/algorithms/level2-slice-reduction-solver.md) — the Level 2 slice-reduction solver (full generator set).
- [`docs/algorithms/level3-block-quotient-solver.md`](docs/algorithms/level3-block-quotient-solver.md) — the Level 3 block-quotient solver.
- [`docs/algorithms/level3-slice-reduction-solver.md`](docs/algorithms/level3-slice-reduction-solver.md) — the Level 3 slice-reduction solver (full generator set).
- [`docs/research/benchmarking.md`](docs/research/benchmarking.md) — benchmark methodology and how to add new algorithms/experiments.
- [`docs/research/level3-solver-completion-audit.md`](docs/research/level3-solver-completion-audit.md) — Level 3 completion audit, browser execution policy, and current God's-number bounds.
- [`docs/adr/`](docs/adr/) — architecture decision records.

## License

Copyright (c) 2026 qianyun. All rights reserved. This is a public,
source-available research repository, not open-source software: viewing is
permitted, but use, copying, modification, distribution, deployment, and
derivative works require prior written permission. No patent license is
granted. See [`LICENSE`](LICENSE).
