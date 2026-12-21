import { MAX_AGENTS, type Timeline } from "../diagram/timeline.ts";

export const MAX_GIF_STEPS = 1000;

/** Growth stopped the run: an export of it would be of a program that outgrows the page. */
function growthError(timeline: Timeline): Error {
  return new Error(
    `The program grows too fast to export: it passed ${MAX_AGENTS} agents after ${timeline.moves} steps. Use a smaller step limit.`,
  );
}

/** First N complete reductions (including unfolding and settling), or fewer if stuck.
 * Reuse existing choices without truncating the user's timeline; extend only as needed.
 */
export function gifRunRange(
  timeline: Timeline,
  steps: number,
  extend: () => boolean,
): { from: number; to: number } | null {
  if (!Number.isInteger(steps) || steps < 1 || steps > MAX_GIF_STEPS) {
    throw new RangeError(`GIF steps must be an integer from 1 to ${MAX_GIF_STEPS}.`);
  }
  while (timeline.moves < steps && extend());
  if (timeline.moves < steps && timeline.stopReason === "growth") throw growthError(timeline);
  const to = timeline.moveEnd(Math.min(steps, timeline.moves));
  return to > 0 ? { from: 0, to } : null;
}

/** Extend until the main evaluator discovers a repeated state or the run reaches normal
 * form. Export the first occurrence of the repeated state through the repeat (the main
 * evaluator's loopTo/loopTime), or the whole run up to normal form.
 */
export async function gifAutoRange(
  timeline: Timeline,
  extend: () => boolean,
  cancelled: () => boolean = () => false,
): Promise<{ from: number; to: number } | null> {
  while (true) {
    // Let the browser paint progress and deliver Cancel even for long computations.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (cancelled()) return null;
    if (timeline.loopTo !== null) {
      const from = timeline.loopTime ?? 0;
      return timeline.total > from ? { from, to: timeline.total } : null;
    }
    if (timeline.recs.at(-1)!.redexes.length === 0) {
      return timeline.total > 0 ? { from: 0, to: timeline.total } : null;
    }
    if (timeline.stopReason === "growth") throw growthError(timeline);
    if (timeline.moves >= MAX_GIF_STEPS || !extend()) {
      throw new Error(
        `Neither normal form nor a loop was reached within the export safety limit (${MAX_GIF_STEPS} steps). Use a step limit.`,
      );
    }
  }
}
