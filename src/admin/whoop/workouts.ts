/** src/admin/whoop/workouts.ts: what the workouts of a period add up to. */

import type { HealthDay } from './days.ts';
import type { Period } from './period.ts';
import { hoursMinutes, rangesOf } from './summary.ts';

export type Totals = {
  count: number;
  minutes: number;
  /** These are null when no workout has them. Many sports have no distance. */
  kcal: number | null;
  distanceM: number | null;
  climbM: number | null;
  highestHr: number | null;
  zonesMs: number[] | null;
  /** Most time first. */
  sports: { sport: string; count: number; minutes: number }[];
};

export function totalsOf(days: readonly HealthDay[]): Totals {
  const workouts = days.flatMap((day) => day.workouts);
  const known = (key: 'kcal' | 'distanceM' | 'climbM' | 'highestHr') =>
    workouts.map((workout) => workout[key]).filter((value): value is number => value !== null);
  const sum = (values: number[]) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0));

  const sports = new Map<string, Totals['sports'][number]>();
  let zonesMs: number[] | null = null;
  for (const { sport, minutes, zonesMs: zones } of workouts) {
    const entry = sports.get(sport) ?? { sport, count: 0, minutes: 0 };
    sports.set(sport, { sport, count: entry.count + 1, minutes: entry.minutes + (minutes ?? 0) });
    if (zones !== null) zonesMs = zones.map((ms, zone) => ms + (zonesMs?.[zone] ?? 0));
  }
  const heartRates = known('highestHr');
  return {
    count: workouts.length,
    minutes: workouts.reduce((total, { minutes }) => total + (minutes ?? 0), 0),
    kcal: sum(known('kcal')),
    distanceM: sum(known('distanceM')),
    climbM: sum(known('climbM')),
    highestHr: heartRates.length === 0 ? null : Math.max(...heartRates),
    zonesMs,
    sports: [...sports.values()].sort((a, b) => b.minutes - a.minutes || b.count - a.count),
  };
}

const signed = (change: number, size: string) => (change === 0 ? 'No change' : `${change > 0 ? '+' : '−'}${size}`);

/** The change in how many and how long, or null when too little is saved to say. */
export function workoutChange(
  period: Period,
  days: readonly HealthDay[],
  today: string,
): { count: string; time: string } | null {
  if (period.view === 'day') return null;
  const { now, before } = rangesOf(period, today);
  const inside = ({ from, to }: { from: string; to: string }) =>
    days.filter(({ date }) => date >= from && date <= to);
  const earlier = inside(before);
  const length = (Date.parse(before.to) - Date.parse(before.from)) / 86_400_000 + 1;
  // No workout and no data look the same, so it is the saved days that count.
  if (earlier.length * 2 < length) return null;
  const [a, b] = [totalsOf(inside(now)), totalsOf(earlier)];
  const minutes = a.minutes - b.minutes;
  return {
    count: signed(a.count - b.count, String(Math.abs(a.count - b.count))),
    time: signed(minutes, hoursMinutes(minutes * 60_000)),
  };
}
