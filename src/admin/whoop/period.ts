/**
 * src/admin/whoop/period.ts
 *
 * The stretches of time the dashboard shows. Dates are YYYY-MM-DD strings
 * throughout, so no time zone can move one.
 */

import { addDays } from './days.ts';

export const VIEWS = ['day', 'week'] as const;
export type View = (typeof VIEWS)[number];

export type Period = {
  view: View;
  /** First and last date, both included. */
  from: string;
  to: string;
  title: string;
  /** What a figure is compared with, and how to say so. */
  against: { from: string; to: string; name: string };
  previous: string;
  /** Null when the next one has not begun. */
  next: string | null;
};

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function isDate(value: string | null): value is string {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  // 2026-02-30 parses in some engines, as March.
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function format(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
}
export const longDate = (date: string) =>
  format(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
export const shortDate = (date: string) => format(date, { weekday: 'short', month: 'short', day: 'numeric' });
export const weekday = (date: string) => format(date, { weekday: 'short' });

function range(from: string, to: string): string {
  const start = format(from, { month: 'short', day: 'numeric' });
  const end = format(to, { month: 'short', day: 'numeric', year: 'numeric' });
  return from.slice(0, 4) === to.slice(0, 4) ? `${start} – ${end}` : `${start}, ${from.slice(0, 4)} – ${end}`;
}

/** Monday of the week `date` is in. */
export function monday(date: string): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay(); // Sunday is 0
  return addDays(date, -((day + 6) % 7));
}

/** The period of this kind that holds `date`. A date after today means today. */
export function periodOf(view: View, asked: string, today: string): Period {
  const date = asked > today ? today : asked;
  if (view === 'day') {
    return {
      view,
      from: date,
      to: date,
      title: longDate(date),
      against: { from: addDays(date, -30), to: addDays(date, -1), name: 'average of the 30 days before' },
      previous: addDays(date, -1),
      next: date < today ? addDays(date, 1) : null,
    };
  }
  const from = monday(date);
  const to = addDays(from, 6);
  return {
    view,
    from,
    to,
    title: range(from, to),
    against: { from: addDays(from, -7), to: addDays(from, -1), name: 'the week before' },
    previous: addDays(from, -7),
    next: to < today ? addDays(from, 7) : null,
  };
}
