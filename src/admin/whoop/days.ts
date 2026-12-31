/**
 * src/admin/whoop/days.ts
 *
 * Turns WHOOP's records into calendar days.
 *
 * WHOOP has no days. It has cycles, which run from one night's sleep to the
 * next, so one can begin at 11 pm on Monday and be about Tuesday. The rules:
 *
 * 1. A cycle is the day its owner WOKE UP from its main sleep.
 * 2. With no sleep, it is the day it began, or the next one if that was 6 pm
 *    or later.
 * 3. A recovery and a nap follow their cycle. A workout follows the cycle it
 *    started in.
 * 4. Local time is the record's own offset, which is right when travelling.
 * 5. Two cycles on one day: steps and energy add up, the longer sleep and its
 *    recovery stand, and the higher strain stands.
 *
 * Missing stays null. It is never turned into a zero.
 */

type Scored = { score_state?: string; timezone_offset: string; start: string; end?: string | null };
export type RawCycle = Scored & {
  id: number;
  step_count?: number | null;
  score?: { strain: number; kilojoule: number; average_heart_rate: number; max_heart_rate: number } | null;
};
export type RawRecovery = {
  cycle_id: number;
  score_state?: string;
  score?: {
    user_calibrating: boolean;
    recovery_score: number;
    resting_heart_rate: number;
    hrv_rmssd_milli: number;
    spo2_percentage?: number | null;
    skin_temp_celsius?: number | null;
  } | null;
};
export type RawSleep = Scored & {
  id: string;
  cycle_id: number;
  nap: boolean;
  score?: {
    stage_summary: {
      total_light_sleep_time_milli: number;
      total_slow_wave_sleep_time_milli: number;
      total_rem_sleep_time_milli: number;
    };
    sleep_performance_percentage?: number | null;
  } | null;
};
export type RawWorkout = Scored & { id: string; sport_name?: string; score?: { strain: number } | null };

export type HealthDay = {
  date: string;
  steps: number | null;
  strain: number | null;
  kcal: number | null;
  recovery: number | null;
  hrvMs: number | null;
  restingHr: number | null;
  asleepMs: number | null;
  sleepPerformance: number | null;
  naps: number;
  workouts: string[];
  /** The cycle is still running, so its numbers are not final. */
  partial: boolean;
};

const DAY = 86_400_000;
const EVENING = 18;
const KJ_PER_KCAL = 4.184;

function local(instant: string, offset: string): Date {
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(offset);
  const minutes = match === null ? 0 : (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
  return new Date(new Date(instant).getTime() + minutes * 60_000);
}

/** The date on the wall where the record was made, not in UTC. */
export function localDate(instant: string, offset: string): string {
  return local(instant, offset).toISOString().slice(0, 10);
}

/** YYYY-MM-DD, moved by whole days. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

const length = (record: Scored) => (record.end ? Date.parse(record.end) - Date.parse(record.start) : 0);
const scoreOf = <T>(record: { score_state?: string; score?: T | null } | undefined): T | null =>
  record?.score_state === 'SCORED' ? (record.score ?? null) : null;

function asleep(sleep: RawSleep | undefined): number | null {
  const stages = scoreOf(sleep)?.stage_summary;
  if (stages === undefined) return null;
  return (
    stages.total_light_sleep_time_milli + stages.total_slow_wave_sleep_time_milli + stages.total_rem_sleep_time_milli
  );
}

export function cycleDate(cycle: RawCycle, main: RawSleep | undefined): string {
  if (main?.end) return localDate(main.end, main.timezone_offset);
  const began = local(cycle.start, cycle.timezone_offset);
  const date = began.toISOString().slice(0, 10);
  return began.getUTCHours() >= EVENING ? addDays(date, 1) : date;
}

const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
const higher = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));

function merge(a: HealthDay, b: HealthDay): HealthDay {
  const night = (b.asleepMs ?? -1) > (a.asleepMs ?? -1) ? b : a;
  return {
    date: a.date,
    steps: add(a.steps, b.steps),
    kcal: add(a.kcal, b.kcal),
    strain: higher(a.strain, b.strain),
    recovery: night.recovery,
    hrvMs: night.hrvMs,
    restingHr: night.restingHr,
    asleepMs: night.asleepMs,
    sleepPerformance: night.sleepPerformance,
    naps: a.naps + b.naps,
    workouts: [...a.workouts, ...b.workouts],
    partial: a.partial || b.partial,
  };
}

/** Oldest first. A date with no cycle is simply not in the answer. */
export function toDays(input: {
  cycles: readonly RawCycle[];
  recoveries: readonly RawRecovery[];
  sleeps: readonly RawSleep[];
  workouts: readonly RawWorkout[];
}): HealthDay[] {
  const recoveries = new Map(input.recoveries.map((recovery) => [recovery.cycle_id, recovery]));
  const nights = new Map<number, RawSleep>();
  const naps = new Map<number, number>();
  for (const sleep of input.sleeps) {
    if (sleep.nap) {
      naps.set(sleep.cycle_id, (naps.get(sleep.cycle_id) ?? 0) + 1);
      continue;
    }
    const known = nights.get(sleep.cycle_id);
    if (known === undefined || length(sleep) > length(known)) nights.set(sleep.cycle_id, sleep);
  }

  const days = new Map<string, HealthDay>();
  for (const cycle of [...input.cycles].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const night = nights.get(cycle.id);
    const score = scoreOf(cycle);
    const recovery = scoreOf(recoveries.get(cycle.id));
    const from = Date.parse(cycle.start);
    const to = cycle.end ? Date.parse(cycle.end) : Infinity;
    const day: HealthDay = {
      date: cycleDate(cycle, night),
      steps: cycle.step_count ?? null,
      strain: score?.strain ?? null,
      kcal: score === null ? null : score.kilojoule / KJ_PER_KCAL,
      recovery: recovery?.recovery_score ?? null,
      hrvMs: recovery?.hrv_rmssd_milli ?? null,
      restingHr: recovery?.resting_heart_rate ?? null,
      asleepMs: asleep(night),
      sleepPerformance: scoreOf(night)?.sleep_performance_percentage ?? null,
      naps: naps.get(cycle.id) ?? 0,
      workouts: input.workouts
        .filter(({ start }) => Date.parse(start) >= from && Date.parse(start) < to)
        .map(({ sport_name }) => sport_name ?? 'workout'),
      partial: !cycle.end,
    };
    const same = days.get(day.date);
    days.set(day.date, same === undefined ? day : merge(same, day));
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}
