/** src/admin/whoop/load.ts: saved records in, calendar days out. */

import { addDays, localDate, toDays } from './days.ts';
import type { HealthDay, RawCycle, RawRecovery, RawSleep, RawWorkout } from './days.ts';
import type { RecordStore } from './records.ts';

/** Today where the owner is, which the newest cycle knows and the server does not. */
export async function ownersToday(records: RecordStore, now = new Date()): Promise<string> {
  const recent = await records.between('cycle', new Date(now.getTime() - 7 * 86_400_000), now);
  return localDate(now.toISOString(), (recent.at(-1) as RawCycle | undefined)?.timezone_offset ?? 'Z');
}

/** The first day anything is saved for, or `today` before there is any. */
export async function firstSavedDay(records: RecordStore, today: string): Promise<string> {
  const cycle = (await records.earliest()) as RawCycle | null;
  return cycle === null ? today : localDate(cycle.start, cycle.timezone_offset);
}

/** The days from `from` to `to`, both included. Dates with nothing saved are left out. */
export async function loadDays(records: RecordStore, from: string, to: string): Promise<HealthDay[]> {
  // Wider than asked: a day's cycle can begin the evening before, and the edges
  // move by up to a day with the time zone.
  const start = new Date(`${addDays(from, -2)}T00:00:00Z`);
  const end = new Date(`${addDays(to, 3)}T00:00:00Z`);
  const cycles = (await records.between('cycle', start, end)) as RawCycle[];
  const [recoveries, sleeps, workouts] = await Promise.all([
    records.recoveriesFor(cycles.map(({ id }) => id)),
    records.between('sleep', start, end),
    records.between('workout', start, end),
  ]);
  return toDays({
    cycles,
    recoveries: recoveries as RawRecovery[],
    sleeps: sleeps as RawSleep[],
    workouts: workouts as RawWorkout[],
  }).filter(({ date }) => date >= from && date <= to);
}
