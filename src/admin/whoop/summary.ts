/**
 * src/admin/whoop/summary.ts
 *
 * One figure per metric for a period, and how it compares.
 *
 * - An average is over the days that have the metric, and says how many.
 * - Steps, strain and energy grow all day, so a day still running is left out.
 *   Last night's sleep and recovery are final by morning, so today counts.
 * - A period still running is compared with the same number of days of the one
 *   before, not with all of it.
 */

import { addDays } from './days.ts';
import type { HealthDay } from './days.ts';
import { daysBetween } from './period.ts';
import type { Period } from './period.ts';

export const hoursMinutes = (ms: number) => {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
};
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
  /** Comes from the recovery, which is unreliable while WHOOP calibrates. */
  calibrated?: boolean;
};

const percentChange = (change: number, before: number) =>
  before === 0 ? whole(change) : `${Math.round((change / before) * 100)}%`;
const unit = (name: string, digits = 0) => ({
  show: (value: number) => `${value.toFixed(digits)}${name}`,
  showChange: (change: number) => `${change.toFixed(digits)}${name}`,
});

export const METRICS = {
  steps: { key: 'steps', label: 'Steps', value: (d) => d.steps, show: whole, showChange: percentChange, runs: true },
  recovery: {
    key: 'recovery',
    label: 'Recovery',
    value: (d) => d.recovery,
    show: (value) => `${Math.round(value)}%`,
    showChange: (change) => `${Math.round(change)} pts`,
    calibrated: true,
  },
  asleep: { key: 'asleep', label: 'Asleep', value: (d) => d.asleepMs, show: hoursMinutes, showChange: hoursMinutes },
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
    label: 'Sleep performance',
    value: (d) => d.sleepPerformance,
    show: (value) => `${Math.round(value)}%`,
    showChange: (change) => `${Math.round(change)} pts`,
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

export function average(metric: Metric, days: readonly HealthDay[], from: string, to: string): Average {
  const values = days
    .filter(({ date }) => date >= from && date <= to)
    .filter((day) => !(metric.runs && day.partial) && !(metric.calibrated && day.calibrating))
    .map(metric.value)
    .filter((value): value is number => value !== null);
  return {
    value: values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length,
    days: values.length,
    of: Math.max(0, daysBetween(from, to) + 1),
  };
}

export type Figure = {
  /** Ready to print, or null when there is nothing. */
  value: string | null;
  /** "5 of 7 days". Null in the day view. */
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

  const settled = metric.runs ? addDays(today, -1) : today;
  const through = period.to < settled ? period.to : settled;
  const now = average(metric, days, period.from, through);
  if (now.value === null) return { value: null, coverage: null, change: null, soFar: false };
  const before = average(metric, days, period.against.from, addDays(period.against.from, now.of - 1));
  return {
    value: metric.show(now.value),
    coverage: `${now.days} of ${now.of} ${now.of === 1 ? 'day' : 'days'}`,
    change: compare(metric, now.value, before.value),
    soFar: false,
  };
}

/** The sentence above the figures, so each one need not repeat it. */
export function basis(period: Period, today: string): string {
  if (period.view === 'day') return `Compared with the ${period.against.name}.`;
  const same = period.to >= today ? 'the same days ' : '';
  return `Daily averages, compared with ${same}${period.against.name}.`;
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
