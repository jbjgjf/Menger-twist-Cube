import type { FrameId, TurnTargetKind, TwistAngle, MoveSystem } from '@menger/engine';
import type { PuzzleModel } from '../model/puzzleModel';

export interface SolverMove {
  targetKind: TurnTargetKind;
  targetId: string;
  frameId?: FrameId;
  extensionTargetId?: string;
  angle: TwistAngle;
  notation: string;
  reason: string;
}

export interface SolverProgress {
  solvedCubies: number;
  positionSolved: number;
  cornerOrientationSolved: number;
  edgeFrameSolved: number;
  extensionSolved: number;
  totalCubies: number;
  totalCorners: number;
  totalEdges: number;
  ccHome?: number;
  ccSolved?: number;
  ceHome?: number;
  ceSolved?: number;
  ecHome?: number;
  ecSolved?: number;
  eeaHome?: number;
  eeaSolved?: number;
  eeoHome?: number;
  eeoSolved?: number;
}

export interface SolverInputState {
  level: number;
  cubieCount: number;
  stateKey: string;
  progress: SolverProgress;
}

export interface SolverExplanationStep {
  phase: string;
  objective: string;
  observation: string;
  selectedMove?: string;
  reason?: string;
  progress: SolverProgress;
}

/**
 * One level of a recursive solve (see `level{n}-recursive-fractal`), top level
 * first. Move counts are before the final merge/cancellation pass; lifting a
 * macro move to the level above is one-to-one, so a level's own moves plus its
 * macro moves add up to its word.
 */
export interface SolverRecursionLevel {
  level: number;
  cells: number;
  blocks: number;
  peeledMoves: number;
  keptCells: number;
  tornCells: number;
  repairs: { parity: number; twist: number; flip: number };
  parityMoves: number;
  threeCycles: number;
  tearMoves: number;
  macroMoves: number;
  orientationMoves: number;
  ms: Record<string, number>;
  /** Move system of this level's own moves (macro levels are always standard). */
  moveSystem?: 'standard' | 'inner-square';
}

export interface SolverRunResult {
  name: string;
  version: string;
  level_supported: number[];
  input_state: SolverInputState;
  output_moves: SolverMove[];
  runtime_ms: number;
  move_count: number;
  success: boolean;
  explanation: SolverExplanationStep[];
  final_strategy: string;
  complexity_estimate: string;
  notes: string;
  /** Present only for recursive solvers: the per-level breakdown, top level first. */
  recursion?: SolverRecursionLevel[];
}

/**
 * The contract every solver implementation registers under. An algorithm is
 * given a `PuzzleModel` plus a concrete state and must return a structured
 * `SolverRunResult` — it never reaches into Play-app/React state, and the
 * registry/benchmark runner never need to know an algorithm's internals.
 *
 * `TState`/`TMove` are intentionally generic: today only one model
 * (`mengerPuzzleModel`) exists, but the registry and benchmark runner do not
 * hardcode that — a future puzzle model can register its own algorithms
 * against this same interface.
 */
export interface SolverAlgorithm<TState = unknown, TMove = unknown> {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly levelsSupported: readonly number[];
  /** Omitted means the historical standard system only. */
  readonly moveSystemsSupported?: readonly MoveSystem[];
  /**
   * Move systems in which this algorithm solves every reachable state of each
   * level it supports, by a proof or a construction whose searches run to
   * exhaustion. Omitted means no such claim: the algorithm only covers a
   * generator subset, or depends on bounded heuristic search. The Lab lists
   * only complete algorithms; the CLI still runs every registered one.
   */
  readonly completeIn?: readonly MoveSystem[];
  solve(model: PuzzleModel<TState, TMove>, state: TState): Promise<SolverRunResult>;
  /**
   * Optional: the move generator set this algorithm is designed to invert.
   * When present, the benchmark runner scrambles with these moves instead of
   * the model's full legal move set, so benchmark results measure the
   * algorithm against its declared scope. Entries may repeat to weight the
   * uniform scramble sampler. Algorithms without a pool are benchmarked
   * against fully general scrambles.
   */
  scrambleMovePool?(model: PuzzleModel<TState, TMove>, state: TState): TMove[];
}
