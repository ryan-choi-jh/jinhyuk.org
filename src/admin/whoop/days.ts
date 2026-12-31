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
      total_awake_time_milli?: number;
      disturbance_count?: number;
    };
    sleep_needed?: {
      baseline_milli: number;
      need_from_sleep_debt_milli: number;
      need_from_recent_strain_milli: number;
      need_from_recent_nap_milli: number;
    } | null;
    respiratory_rate?: number | null;
    sleep_performance_percentage?: number | null;
    sleep_consistency_percentage?: number | null;
    sleep_efficiency_percentage?: number | null;
  } | null;
};
const ZONES = ['zero', 'one', 'two', 'three', 'four', 'five'] as const;
export type RawWorkout = Scored & {
  id: string;
  sport_name?: string;
  score?: {
    strain: number;
    average_heart_rate?: number;
    max_heart_rate?: number;
    kilojoule?: number;
    distance_meter?: number | null;
    altitude_gain_meter?: number | null;
    zone_durations?: Partial<Record<`zone_${(typeof ZONES)[number]}_milli`, number>> | null;
  } | null;
};

/** What one night and the recovery after it say. These stand or fall together. */
export type Night = {
  recovery: number | null;
  /** WHOOP is still learning what is normal, so averages leave this one out. */
  calibrating: boolean;
  hrvMs: number | null;
  restingHr: number | null;
  spo2: number | null;
  skinTempC: number | null;
  asleepMs: number | null;
  deepMs: number | null;
  remMs: number | null;
  lightMs: number | null;
  neededMs: number | null;
  /** The part of what was needed that makes up for earlier short nights. */
  debtMs: number | null;
  awakeMs: number | null;
  disturbances: number | null;
  sleepPerformance: number | null;
  sleepConsistency: number | null;
  sleepEfficiency: number | null;
  respiratoryRate: number | null;
};

export type Workout = {
  sport: string;
  /** On the clock where it happened, HH:MM. */
  start: string;
  minutes: number | null;
  strain: number | null;
  averageHr: number | null;
  highestHr: number | null;
  kcal: number | null;
  distanceM: number | null;
  climbM: number | null;
  /** Time in heart rate zones 0 to 5. */
  zonesMs: number[] | null;
};

export type HealthDay = Night & {
  date: string;
  steps: number | null;
  strain: number | null;
  kcal: number | null;
  averageHr: number | null;
  highestHr: number | null;
  naps: number;
  napMs: number;
  workouts: Workout[];
  /** The cycle is still running, so steps, strain and energy are not final. */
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

function nightOf(sleep: RawSleep | undefined, rawRecovery: RawRecovery | undefined): Night {
  const score = scoreOf(sleep);
  const recovery = scoreOf(rawRecovery);
  const deepMs = score?.stage_summary.total_slow_wave_sleep_time_milli ?? null;
  const remMs = score?.stage_summary.total_rem_sleep_time_milli ?? null;
  const lightMs = score?.stage_summary.total_light_sleep_time_milli ?? null;
  const need = score?.sleep_needed;
  return {
    recovery: recovery?.recovery_score ?? null,
    calibrating: recovery?.user_calibrating ?? false,
    hrvMs: recovery?.hrv_rmssd_milli ?? null,
    restingHr: recovery?.resting_heart_rate ?? null,
    spo2: recovery?.spo2_percentage ?? null,
    skinTempC: recovery?.skin_temp_celsius ?? null,
    asleepMs: deepMs === null || remMs === null || lightMs === null ? null : deepMs + remMs + lightMs,
    deepMs,
    remMs,
    lightMs,
    neededMs: need
      ? need.baseline_milli +
        need.need_from_sleep_debt_milli +
        need.need_from_recent_strain_milli +
        need.need_from_recent_nap_milli // already negative
      : null,
    debtMs: need?.need_from_sleep_debt_milli ?? null,
    awakeMs: score?.stage_summary.total_awake_time_milli ?? null,
    disturbances: score?.stage_summary.disturbance_count ?? null,
    sleepPerformance: score?.sleep_performance_percentage ?? null,
    sleepConsistency: score?.sleep_consistency_percentage ?? null,
    sleepEfficiency: score?.sleep_efficiency_percentage ?? null,
    respiratoryRate: score?.respiratory_rate ?? null,
  };
}

function toWorkout(raw: RawWorkout): Workout {
  const start = local(raw.start, raw.timezone_offset);
  const score = scoreOf(raw);
  const zones = score?.zone_durations;
  return {
    sport: raw.sport_name ?? 'workout',
    start: start.toISOString().slice(11, 16),
    minutes: raw.end ? Math.round(length(raw) / 60_000) : null,
    strain: score?.strain ?? null,
    averageHr: score?.average_heart_rate ?? null,
    highestHr: score?.max_heart_rate ?? null,
    kcal: score?.kilojoule == null ? null : score.kilojoule / KJ_PER_KCAL,
    distanceM: score?.distance_meter ?? null,
    climbM: score?.altitude_gain_meter ?? null,
    zonesMs: zones ? ZONES.map((zone) => zones[`zone_${zone}_milli`] ?? 0) : null,
  };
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
  const longer = (b.asleepMs ?? -1) > (a.asleepMs ?? -1) ? b : a;
  return {
    ...longer,
    steps: add(a.steps, b.steps),
    kcal: add(a.kcal, b.kcal),
    strain: higher(a.strain, b.strain),
    averageHr: longer.averageHr ?? a.averageHr ?? b.averageHr,
    highestHr: higher(a.highestHr, b.highestHr),
    naps: a.naps + b.naps,
    napMs: a.napMs + b.napMs,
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
  const naps = new Map<number, RawSleep[]>();
  for (const sleep of input.sleeps) {
    if (sleep.nap) {
      naps.set(sleep.cycle_id, [...(naps.get(sleep.cycle_id) ?? []), sleep]);
      continue;
    }
    const known = nights.get(sleep.cycle_id);
    if (known === undefined || length(sleep) > length(known)) nights.set(sleep.cycle_id, sleep);
  }

  const days = new Map<string, HealthDay>();
  for (const cycle of [...input.cycles].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const night = nights.get(cycle.id);
    const score = scoreOf(cycle);
    const napped = naps.get(cycle.id) ?? [];
    const from = Date.parse(cycle.start);
    const to = cycle.end ? Date.parse(cycle.end) : Infinity;
    const day: HealthDay = {
      ...nightOf(night, recoveries.get(cycle.id)),
      date: cycleDate(cycle, night),
      steps: cycle.step_count ?? null,
      strain: score?.strain ?? null,
      kcal: score === null ? null : score.kilojoule / KJ_PER_KCAL,
      averageHr: score?.average_heart_rate ?? null,
      highestHr: score?.max_heart_rate ?? null,
      naps: napped.length,
      napMs: napped.reduce((sum, nap) => sum + (nightOf(nap, undefined).asleepMs ?? 0), 0),
      workouts: input.workouts
        .filter(({ start }) => Date.parse(start) >= from && Date.parse(start) < to)
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
        .map(toWorkout),
      partial: !cycle.end,
    };
    const same = days.get(day.date);
    days.set(day.date, same === undefined ? day : merge(same, day));
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}
