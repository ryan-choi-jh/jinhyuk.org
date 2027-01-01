/**
 * src/admin/whoop/summary.ts
 *
 * One figure per metric for a period, and how it compares.
 *
 * - An average is over the days that have the metric, and says how many when
 *   more than a tenth are missing.
 * - Steps, strain and energy grow all day, so a day still running is left out.
 *   Last night's sleep and recovery are final by morning, so today counts.
 * - A period is compared only when at least half of the one before is there.
 * - A period still running is compared with the same number of days of the one
 *   before, not with all of it.
 */

import { addDays } from './days.ts';
import type { HealthDay } from './days.ts';
import { daysBetween, format } from './period.ts';
import type { Period, Slot } from './period.ts';

export const hoursMinutes = (ms: number) => {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
};
/** Both units, because WHOOP does not say which its owner uses. */
export const distance = (m: number) => `${(m / 1000).toFixed(1)} km (${(m / 1609.344).toFixed(1)} mi)`;
export const climb = (m: number) => `${Math.round(m)} m (${Math.round(m / 0.3048).toLocaleString('en-US')} ft)`;
export const weight = (kg: number) => `${kg.toFixed(1)} kg (${(kg / 0.45359237).toFixed(1)} lb)`;
export function height(m: number): string {
  const inches = Math.round(m / 0.0254);
  return `${Math.round(m * 100)} cm (${Math.floor(inches / 12)}′${inches % 12}″)`;
}
const whole = (value: number) => Math.round(value).toLocaleString('en-US');

export type Metric = {
  key: string;
  label: string;
  value: (day: HealthDay) => number | null;
  show: (value: number) => string;
  /** A change, without its sign. */
  showChange: (change: number, before: number) => string;
  /** Grows through the day, so an unfinished day says nothing yet. */
  runs?: boolean;
  /** What its top value is called, when not "Highest". */
  top?: string;
  /** The highest of the days, not their average. */
  highest?: boolean;
  /** Comes from the recovery, which is unreliable while WHOOP calibrates. */
  calibrated?: boolean;
};

const percentChange = (change: number, before: number) =>
  before === 0 ? whole(change) : `${Math.round((change / before) * 100)}%`;
const points = (change: number) => `${Math.round(change)} ${Math.round(change) === 1 ? 'pt' : 'pts'}`;
const unit = (name: string, digits = 0) => ({
  show: (value: number) => `${value.toFixed(digits)}${name}`,
  showChange: (change: number) => `${change.toFixed(digits)}${name}`,
});

/** Whole for one night, one decimal for an average that has one. */
const short = (value: number) => String(Number(value.toFixed(1)));
const count = { show: short, showChange: short };
const percent = { show: (value: number) => `${Math.round(value)}%`, showChange: points };

export const METRICS = {
  steps: { key: 'steps', label: 'Steps', value: (d) => d.steps, show: whole, showChange: percentChange, runs: true },
  recovery: {
    key: 'recovery',
    label: 'Recovery',
    value: (d) => d.recovery,
    ...percent,
    calibrated: true,
  },
  asleep: { key: 'asleep', label: 'Asleep', value: (d) => d.asleepMs, show: hoursMinutes, showChange: hoursMinutes, top: 'Longest' },
  strain: { key: 'strain', label: 'Strain', value: (d) => d.strain, ...unit('', 1), runs: true },
  hrv: { key: 'hrv', label: 'HRV', value: (d) => d.hrvMs, ...unit(' ms'), calibrated: true },
  restingHr: {
    key: 'restingHr',
    label: 'Resting heart rate',
    value: (d) => d.restingHr,
    ...unit(' bpm'),
    calibrated: true,
  },
  sleepPerformance: {
    key: 'sleepPerformance',
    label: 'Performance',
    value: (d) => d.sleepPerformance,
    ...percent,
  },
  sleepConsistency: { key: 'sleepConsistency', label: 'Consistency', value: (d) => d.sleepConsistency, ...percent },
  sleepEfficiency: { key: 'sleepEfficiency', label: 'Efficiency', value: (d) => d.sleepEfficiency, ...percent },
  needed: { key: 'needed', label: 'Needed', value: (d) => d.neededMs, show: hoursMinutes, showChange: hoursMinutes },
  debt: { key: 'debt', label: 'Sleep debt', value: (d) => d.debtMs, show: hoursMinutes, showChange: hoursMinutes },
  awake: { key: 'awake', label: 'Awake in bed', value: (d) => d.awakeMs, show: hoursMinutes, showChange: hoursMinutes },
  disturbances: { key: 'disturbances', label: 'Disturbances', value: (d) => d.disturbances, ...count },
  averageHr: { key: 'averageHr', label: 'Average heart rate', value: (d) => d.averageHr, ...unit(' bpm'), runs: true },
  highestHr: {
    key: 'highestHr',
    label: 'Highest heart rate',
    value: (d) => d.highestHr,
    ...unit(' bpm'),
    runs: true,
    highest: true,
  },
  kcal: { key: 'kcal', label: 'Energy', value: (d) => d.kcal, show: (v) => `${whole(v)} kcal`, showChange: percentChange, runs: true },
  respiratoryRate: {
    key: 'respiratoryRate',
    label: 'Respiratory rate',
    value: (d) => d.respiratoryRate,
    ...unit(' /min', 1),
  },
  spo2: { key: 'spo2', label: 'Blood oxygen', value: (d) => d.spo2, ...unit('%', 1), calibrated: true },
  skinTemp: { key: 'skinTemp', label: 'Skin temperature', value: (d) => d.skinTempC, ...unit(' °C', 1), calibrated: true },
} satisfies Record<string, Metric>;

export type Average = { value: number | null; days: number; of: number };

/** The days that have the metric and can be counted. */
function counted(metric: Metric, days: readonly HealthDay[], from: string, to: string) {
  return days
    .filter(({ date }) => date >= from && date <= to)
    .filter((day) => !(metric.runs && day.partial) && !(metric.calibrated && day.calibrating))
    .flatMap((day) => {
      const value = metric.value(day);
      return value === null ? [] : [{ date: day.date, value }];
    });
}

/** All of the days together, how many got to `mark`, and the best one. */
export function reached(metric: Metric, days: readonly HealthDay[], from: string, to: string, mark: number) {
  const all = counted(metric, days, from, to);
  return {
    total: all.reduce((sum, { value }) => sum + value, 0),
    count: all.filter(({ value }) => value >= mark).length,
    of: all.length,
    best: all.reduce<(typeof all)[number] | null>((best, day) => (best && best.value >= day.value ? best : day), null),
  };
}

export function average(metric: Metric, days: readonly HealthDay[], from: string, to: string): Average {
  const values = counted(metric, days, from, to).map(({ value }) => value);
  return {
    value:
      values.length === 0
        ? null
        : metric.highest
          ? Math.max(...values)
          : values.reduce((sum, value) => sum + value, 0) / values.length,
    days: values.length,
    of: Math.max(0, daysBetween(from, to) + 1),
  };
}

export type Figure = {
  /** Ready to print, or null when there is nothing. */
  value: string | null;
  /** "5 of 7 days". Null when nearly all are there, and in the day view. */
  coverage: string | null;
  /** "+6%", against what `basis` says. */
  change: string | null;
  /** The figure is for a day that is still running. */
  soFar: boolean;
};

function compare(metric: Metric, now: number, before: number | null): string | null {
  if (before === null) return null;
  const change = now - before;
  const size = metric.showChange(Math.abs(change), before);
  // Rounded away to nothing is no change, so "+0%" is never printed.
  if (!/[1-9]/.test(size)) return 'No change';
  return `${change > 0 ? '+' : '−'}${size}`;
}

type Range = { from: string; to: string };

/** The part of a period that is over, and the same part of the one before. */
export function rangesOf(period: Period, last: string): { now: Range; before: Range } {
  const { from, to, against } = period;
  const through = to < last ? to : last;
  // Months differ in length, so the same day count may not exist in the last one.
  const sameDays = addDays(against.from, daysBetween(from, through));
  const isWhole = through === to || sameDays > against.to;
  return { now: { from, to: through }, before: { from: against.from, to: isWhole ? against.to : sameDays } };
}

/** `days` must hold both the period and what it is compared with. */
export function figure(metric: Metric, period: Period, days: readonly HealthDay[], today: string): Figure {
  if (period.view === 'day') {
    const day = days.find(({ date }) => date === period.from);
    const value = day === undefined ? null : metric.value(day);
    if (day === undefined || value === null) return { value: null, coverage: null, change: null, soFar: false };
    const soFar = metric.runs === true && day.partial;
    const usual = average(metric, days, period.against.from, period.against.to);
    return {
      value: metric.show(value),
      coverage: null,
      change: soFar ? null : compare(metric, value, usual.value),
      soFar,
    };
  }

  const range = rangesOf(period, metric.runs ? addDays(today, -1) : today);
  const now = average(metric, days, range.now.from, range.now.to);
  if (now.value === null) return { value: null, coverage: null, change: null, soFar: false };
  const before = average(metric, days, range.before.from, range.before.to);
  const isFair = before.days * 2 >= before.of;
  return {
    value: metric.show(now.value),
    coverage: now.days >= now.of * 0.9 ? null : `${now.days} of ${now.of} days`,
    change: isFair ? compare(metric, now.value, before.value) : null,
    soFar: false,
  };
}

/**
 * "Highest in Dec, 16,312", over what the charts draw: days, weeks or months.
 * Only from those that are over and have at least half their days, and null when
 * there are not two different ones to choose from.
 */
export function peak(metric: Metric, slots: readonly Slot[], days: readonly HealthDay[], today: string): string | null {
  const last = metric.runs ? addDays(today, -1) : today;
  const found = slots
    .filter(({ to }) => to <= last)
    .flatMap((slot) => {
      const { value, days: have, of } = average(metric, days, slot.from, slot.to);
      return value === null || have * 2 < of ? [] : [{ slot, value }];
    });
  const [first] = found;
  if (first === undefined || new Set(found.map(({ value }) => metric.show(value))).size < 2) return null;
  const { slot, value } = found.reduce((best, each) => (each.value > best.value ? each : best), first);
  const years = new Set(slots.map(({ from }) => from.slice(0, 4))).size;
  const names: Partial<Record<Slot['opens'], string>> = {
    day: `on ${format(slot.from, { month: 'short', day: 'numeric' })}`,
    week: `week of ${format(slot.from, { month: 'short', day: 'numeric' })}`,
    month: `in ${format(slot.from, { month: 'short', ...(years > 1 && { year: 'numeric' }) })}`,
  };
  return `${metric.top ?? 'Highest'} ${names[slot.opens]}, ${metric.show(value)}`;
}

/** The sentence above the figures, so each one need not repeat it. */
export function basis(period: Period, today: string, isCompared = true): string {
  if (period.view === 'day') return `Compared with the ${period.against.name}.`;
  if (!isCompared) return `Daily averages. Not enough is saved from ${period.against.name} to compare.`;
  if (period.view === 'custom') return `Daily averages, compared with ${period.against.name}.`;
  const same = period.to >= today ? 'the same days of ' : '';
  return `Daily averages, compared with ${same}${period.against.name}.`;
}

const part = (value: Metric['value']): Metric => ({ ...METRICS.asleep, value });
const CHARTED = {
  steps: METRICS.steps,
  strain: METRICS.strain,
  recovery: METRICS.recovery,
  hrvMs: METRICS.hrv,
  asleepMs: METRICS.asleep,
  deepMs: part((day) => day.deepMs),
  remMs: part((day) => day.remMs),
  lightMs: part((day) => day.lightMs),
  neededMs: part((day) => day.neededMs),
} satisfies Record<string, Metric>;

export type Bucket = Record<keyof typeof CHARTED, number | null> & {
  /** Days in each band. Null for a single day, where the band is the news. */
  bands: Record<'green' | 'yellow' | 'red', number> | null;
  /** The sport of each workout. */
  workouts: string[];
  calibrating: boolean;
  /** Not over yet: a day's steps and strain, or all of a longer stretch. */
  runningDay: boolean;
  running: boolean;
};

/** What a chart draws for one slot: the day itself, or the average of its days. */
export function bucketOf(slot: Slot, days: readonly HealthDay[], today: string): Bucket {
  const inside = days.filter(({ date }) => date >= slot.from && date <= slot.to);
  const workouts = inside.flatMap((day) => day.workouts.map(({ sport }) => sport));
  const isDay = slot.opens === 'day';
  const only = isDay ? inside[0] : undefined;
  const value = (metric: Metric) =>
    isDay ? (only ? metric.value(only) : null) : average(metric, inside, slot.from, slot.to).value;
  const values = Object.fromEntries(
    Object.entries(CHARTED).map(([name, metric]) => [name, value(metric)]),
  ) as Record<keyof typeof CHARTED, number | null>;

  const bands = { green: 0, yellow: 0, red: 0 };
  for (const { recovery, calibrating } of inside) {
    if (recovery !== null && !calibrating) bands[recoveryBand(recovery)] += 1;
  }
  return {
    ...values,
    bands: isDay ? null : bands,
    workouts,
    calibrating: only?.calibrating ?? false,
    runningDay: only?.partial ?? false,
    running: !isDay && slot.from <= today && slot.to >= today,
  };
}

/** WHOOP's own bands. */
export function recoveryBand(score: number): 'green' | 'yellow' | 'red' {
  return score >= 67 ? 'green' : score >= 34 ? 'yellow' : 'red';
}

/** A round axis top at or above `highest`, split into `count` equal steps. */
export function ticks(highest: number, steps: readonly number[], count = 4): number[] {
  const step = steps.find((size) => size * count >= highest) ?? Math.ceil(highest / count);
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}
