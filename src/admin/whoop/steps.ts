/**
 * src/admin/whoop/steps.ts
 *
 * How far back do WHOOP's steps go? WHOOP does not document it, and the answer
 * decides whether old steps have to come from Apple Health instead.
 *
 * Reads and counts. Saves nothing.
 */

import { whoopGet } from './client.ts';
import type { WhoopConfig } from './config.ts';
import type { ConnectionStore } from './store.ts';

export type Cycle = { start: string; timezone_offset: string; step_count?: number | null };
export type Month = { month: string; cycles: number; withSteps: number };
export type StepHistory = {
  months: Month[];
  /** The oldest cycle that has steps, as a local date. */
  firstWithSteps: string | null;
  /** Set when time ran out first: pass it back in as `before` to go on. */
  continueBefore: string | null;
};

const PAGE = '25';

/** The date on the wall where the cycle was recorded, not in UTC. */
export function localDate(start: string, offset: string): string {
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(offset);
  const minutes = match === null ? 0 : (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
  return new Date(new Date(start).getTime() + minutes * 60_000).toISOString().slice(0, 10);
}

/** Newest first, which is how WHOOP sends them. Zero steps is data; null is not. */
export function tally(cycles: readonly Cycle[]): Pick<StepHistory, 'months' | 'firstWithSteps'> {
  const months = new Map<string, Month>();
  let firstWithSteps: string | null = null;
  for (const cycle of cycles) {
    const date = localDate(cycle.start, cycle.timezone_offset);
    const month = date.slice(0, 7);
    const entry = months.get(month) ?? { month, cycles: 0, withSteps: 0 };
    entry.cycles += 1;
    if (typeof cycle.step_count === 'number') {
      entry.withSteps += 1;
      if (firstWithSteps === null || date < firstWithSteps) firstWithSteps = date;
    }
    months.set(month, entry);
  }
  return {
    months: [...months.values()].sort((a, b) => (a.month < b.month ? 1 : -1)),
    firstWithSteps,
  };
}

/** Walk back through every cycle, for at most `budgetMs` and `maxPages`. */
export async function stepHistory(
  config: WhoopConfig,
  store: ConnectionStore,
  { before, budgetMs = 20_000, maxPages = 60 }: { before?: string; budgetMs?: number; maxPages?: number } = {},
): Promise<StepHistory> {
  const deadline = Date.now() + budgetMs;
  const cycles: Cycle[] = [];
  let nextToken: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page >= maxPages || (page > 0 && Date.now() >= deadline)) break;
    const body = (await whoopGet(config, store, '/v2/cycle', {
      limit: PAGE,
      ...(before === undefined ? {} : { end: before }),
      ...(nextToken === undefined ? {} : { nextToken }),
    })) as { records?: Cycle[]; next_token?: string | null };
    cycles.push(...(body.records ?? []));
    nextToken = body.next_token || undefined;
    if (nextToken === undefined) break;
  }
  return {
    ...tally(cycles),
    continueBefore: nextToken === undefined ? null : (cycles.at(-1)?.start ?? null),
  };
}
