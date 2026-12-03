import type { SolverRecursionLevel, SolverRunResult } from '@menger/solver-core';

interface Props {
  result: SolverRunResult;
}

const fmt = (n: number): string => n.toLocaleString();

/** Moves a level adds itself; its macro moves are the next row's whole word (lifted 1:1). */
const ownMoves = (r: SolverRecursionLevel): number => r.peeledMoves + r.parityMoves + r.tearMoves + r.orientationMoves;

/**
 * Per-level view of a recursive fractal solve. Each row is one level of the
 * recursion: how many cells the chosen rigid block placement already explains
 * (kept), how many the fine moves had torn, and how many moves that level paid
 * itself. The last row's macro moves come from the Level 1 base-case solver.
 */
export default function RecursionBreakdown({ result }: Props) {
  const levels = result.recursion;
  if (!levels?.length) return null;
  const base = levels[levels.length - 1]!.macroMoves;
  const contributions = [...levels.map((r) => ({ label: `L${r.level}`, moves: ownMoves(r) })), { label: 'L1', moves: base }];
  const total = contributions.reduce((sum, c) => sum + c.moves, 0) || 1;
  const shades = ['bg-cyan-400', 'bg-sky-500', 'bg-indigo-400', 'bg-violet-400'];

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-100">Recursive decomposition</h2>
        <p className="font-mono text-[11px] text-slate-400">
          {levels.map((r) => `L${r.level}`).join(' → ')} → L1 · leaf blocks become the cells of the level below
        </p>
      </div>

      <div className="space-y-3">
        {levels.map((r) => {
          const keptPct = (100 * r.keptCells) / r.cells;
          const inner = r.moveSystem === 'inner-square';
          return (
            <div key={r.level} className="rounded border border-slate-700 bg-slate-950/50 p-2 text-xs">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-semibold text-slate-100">
                  Level {r.level} · {fmt(r.cells)} cells in {fmt(r.blocks)} leaf blocks
                  {inner && <span className="ml-2 rounded bg-fuchsia-900/60 px-1.5 py-0.5 text-[10px] font-normal text-fuchsia-200">inner-square</span>}
                </p>
                <p className="font-mono text-[11px] text-slate-400">{fmt(ownMoves(r))} own moves · {fmt(r.macroMoves)} macro moves from Level {r.level - 1}</p>
              </div>
              <div className="mt-2 flex h-3 overflow-hidden rounded bg-slate-800" role="img"
                aria-label={`${fmt(r.keptCells)} cells kept by the block placement, ${fmt(r.tornCells)} torn`}>
                <div className="bg-emerald-500" style={{ width: `${keptPct}%` }} />
                <div className="bg-amber-400" style={{ width: `${100 - keptPct}%`, minWidth: r.tornCells ? 2 : 0 }} />
              </div>
              <p className="mt-1 font-mono text-[11px] text-slate-400">
                <span className="text-emerald-300">{fmt(r.keptCells)} kept</span>
                {' · '}
                <span className="text-amber-300">{fmt(r.tornCells)} torn</span>
                {' (after '}{fmt(r.peeledMoves)}{' peeling moves)'}
              </p>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] text-slate-400 sm:grid-cols-4">
                <div><dt className="text-slate-500">peeling</dt><dd className="text-slate-200">{fmt(r.peeledMoves)}</dd></div>
                <div><dt className="text-slate-500">{inner ? 'signature' : 'parity'}</dt><dd className="text-slate-200">{fmt(r.parityMoves)}</dd></div>
                <div><dt className="text-slate-500">3-cycles</dt><dd className="text-slate-200">{fmt(r.threeCycles)} ({fmt(r.tearMoves)} moves)</dd></div>
                <div><dt className="text-slate-500">orientation</dt><dd className="text-slate-200">{fmt(r.orientationMoves)}</dd></div>
              </dl>
              {inner && (
                <p className="mt-1 text-[11px] text-slate-500">
                  Rings turn one layer, so they always tear blocks: the block arrangement is solved first as a standard
                  Level {r.level - 1} puzzle, then only the remaining cells go through the certified inner-square reduction.
                </p>
              )}
              {(r.repairs.parity + r.repairs.twist + r.repairs.flip) > 0 && (
                <p className="mt-1 text-[11px] text-slate-500">
                  Block placement adjusted to stay reachable: {r.repairs.parity} parity swaps, {r.repairs.twist} twist, {r.repairs.flip} flip.
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-3">
        <p className="mb-1 text-[11px] text-slate-500">Where the moves come from (before final cancellation)</p>
        <div className="flex h-3 overflow-hidden rounded bg-slate-800">
          {contributions.map((c, i) => (
            <div key={c.label} className={shades[i % shades.length]} style={{ width: `${(100 * c.moves) / total}%` }} title={`${c.label}: ${fmt(c.moves)}`} />
          ))}
        </div>
        <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
          {contributions.map((c, i) => (
            <span key={c.label} className="flex items-center gap-1">
              <span className={`inline-block h-2 w-2 rounded-sm ${shades[i % shades.length]}`} />
              {c.label} {fmt(c.moves)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
