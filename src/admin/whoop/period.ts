/**
 * src/admin/whoop/period.ts
 *
 * The stretches of time the dashboard shows. Dates are YYYY-MM-DD strings
 * throughout, so no time zone can move one.
 */

import { addDays } from './days.ts';

export const VIEWS = ['day', 'week', '2weeks', 'month', 'quarter', 'half', 'year'] as const;
export type View = (typeof VIEWS)[number];

export type Period = {
  /** `custom` is a first and last day the owner picked. */
  view: View | 'custom';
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

export function format(date: string, options: Intl.DateTimeFormatOptions): string {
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

/** Two-week periods are counted from this Monday, in both directions. */
const TWO_WEEKS_FROM = '2026-01-05';

/** The first of a month, `months` after the one `date` is in. */
function firstOf(date: string, months = 0): string {
  const [year, month] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1 + months, 1)).toISOString().slice(0, 10);
}

/** How many months each calendar view covers. */
const MONTHS = { month: 1, quarter: 3, half: 6, year: 12 } as const;

const NAMES: Record<Exclude<View, 'day'>, string> = {
  week: 'the week before',
  '2weeks': 'the two weeks before',
  month: 'the month before',
  quarter: 'the quarter before',
  half: 'the half-year before',
  year: 'the year before',
};

/** Where the period holding `date` starts, and where the ones either side do. */
function starts(view: Exclude<View, 'day'>, date: string): { from: string; previous: string; next: string } {
  if (view === 'week' || view === '2weeks') {
    const length = view === 'week' ? 7 : 14;
    const anchor = view === 'week' ? monday(date) : TWO_WEEKS_FROM;
    const from = addDays(anchor, Math.floor(daysBetween(anchor, date) / length) * length);
    return { from, previous: addDays(from, -length), next: addDays(from, length) };
  }
  const length = MONTHS[view];
  const from = firstOf(date, -((Number(date.slice(5, 7)) - 1) % length));
  return { from, previous: firstOf(from, -length), next: firstOf(from, length) };
}

function titleOf(view: View | 'custom', from: string, to: string): string {
  const year = from.slice(0, 4);
  switch (view) {
    case 'day':
      return longDate(from);
    case 'month':
      return format(from, { month: 'long', year: 'numeric' });
    case 'quarter':
      return `Q${Math.ceil(Number(to.slice(5, 7)) / 3)} ${year}`;
    case 'half':
      return `${format(from, { month: 'long' })} – ${format(to, { month: 'long' })} ${year}`;
    case 'year':
      return year;
    default:
      return range(from, to);
  }
}

/** The period of this kind that holds `date`. A date after today means today. */
export function periodOf(view: View, asked: string, today: string): Period {
  const date = asked > today ? today : asked;
  if (view === 'day') {
    return {
      view,
      from: date,
      to: date,
      title: titleOf(view, date, date),
      against: { from: addDays(date, -30), to: addDays(date, -1), name: 'average of the 30 days before' },
      previous: addDays(date, -1),
      next: date < today ? addDays(date, 1) : null,
    };
  }
  const { from, previous, next } = starts(view, date);
  const to = addDays(next, -1);
  return {
    view,
    from,
    to,
    title: titleOf(view, from, to),
    against: { from: previous, to: addDays(from, -1), name: NAMES[view] },
    previous,
    next: to < today ? next : null,
  };
}

/** A first and last day, in either order, kept between the first saved day and today. */
export function customPeriod(a: string, b: string, earliest: string, today: string): Period {
  const keep = (date: string) => (date < earliest ? earliest : date > today ? today : date);
  const [from, to] = a <= b ? [keep(a), keep(b)] : [keep(b), keep(a)];
  if (from === to) return periodOf('day', from, today);
  const length = daysBetween(from, to) + 1;
  return {
    view: 'custom',
    from,
    to,
    title: titleOf('custom', from, to),
    against: { from: addDays(from, -length), to: addDays(from, -1), name: `the ${length} days before` },
    previous: addDays(from, -length),
    next: to < today ? addDays(to, 1) : null,
  };
}

/** The range one step earlier or later, as long as this one. Later stops at today. */
export function stepOf({ from, to }: Period, step: 1 | -1, earliest: string, today: string): { from: string; to: string } | null {
  const length = daysBetween(from, to) + 1;
  let last = addDays(to, step * length);
  if (step === 1 && to >= today) return null;
  if (step === -1 && from <= earliest) return null;
  if (last > today) last = today;
  const first = addDays(last, 1 - length);
  return first < earliest ? { from: earliest, to: addDays(earliest, length - 1) } : { from: first, to: last };
}

export type Slot = {
  from: string;
  to: string;
  title: string;
  /** Under the chart. Empty where there is no room for one. */
  label: string;
  /** The same for a narrow screen. */
  short: string;
  /** What opening it shows. */
  opens: View;
};

/** What one bar of a chart covers: a day, a week or a month. */
export function slotSize({ view, from, to }: Pick<Period, 'view' | 'from' | 'to'>): 'day' | 'week' | 'month' {
  if (view === 'custom') {
    const length = daysBetween(from, to) + 1;
    return length <= 31 ? 'day' : length <= 184 ? 'week' : 'month';
  }
  return view === 'year' ? 'month' : view === 'quarter' || view === 'half' ? 'week' : 'day';
}

/** The period cut into its bars. Weeks are clipped to it, so none counts a day outside. */
export function slotsOf(period: Period): Slot[] {
  const size = slotSize(period);
  const length = daysBetween(period.from, period.to) + 1;
  const slots: Slot[] = [];
  for (let from = period.from; from <= period.to; ) {
    const next = size === 'day' ? addDays(from, 1) : size === 'week' ? addDays(monday(from), 7) : firstOf(from, 1);
    const to = next > period.to ? period.to : addDays(next, -1);
    const monthName = format(from, { month: 'short' });
    const isNewMonth = slots.length === 0 || slots.at(-1)?.from.slice(0, 7) !== from.slice(0, 7);
    let label = weekday(from);
    let short = label;
    if (period.view === '2weeks') short = label.slice(0, 1);
    if (period.view === 'month') short = label = slots.length % 7 === 0 ? String(slots.length + 1) : '';
    if (period.view === 'custom' && size === 'day' && length > 7) {
      short = label = slots.length % 7 === 0 ? format(from, { month: 'short', day: 'numeric' }) : '';
    }
    if (size === 'week') short = label = isNewMonth ? monthName : '';
    if (size === 'month') [label, short] = [monthName, monthName.slice(0, 1)];
    // Past a year there is only room for where each one starts.
    if (size === 'month' && length > 366) short = label = from.slice(5, 7) === '01' ? from.slice(0, 4) : '';
    slots.push({
      from,
      to,
      title:
        size === 'month' && from === firstOf(from) && addDays(to, 1) === firstOf(from, 1)
          ? titleOf('month', from, to)
          : from === to
            ? shortDate(from)
            : range(from, to),
      label,
      short,
      opens: size,
    });
    from = next;
  }
  return slots;
}
