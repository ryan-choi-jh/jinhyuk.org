/**
 * src/admin/whoop/body.ts
 *
 * Height, weight and highest heart rate. WHOOP only says what they are now, so
 * each update that finds a change writes it down. The history starts there.
 */

import type pg from 'pg';

import { once } from './db.ts';

export type Body = { heightM: number | null; weightKg: number | null; highestHr: number | null };
/** `date` is when it was first seen like this. */
export type BodyEntry = Body & { date: string };

export interface BodyStore {
  /** Oldest first. */
  all(): Promise<BodyEntry[]>;
  /** Kept only when it differs from the newest. A second change in a day replaces the first. */
  save(date: string, body: Body): Promise<void>;
}

const CREATE = `
  create table if not exists whoop_body (
    date text primary key,
    height_m double precision,
    weight_kg double precision,
    highest_hr double precision
  )`;

const SAVE = `
  insert into whoop_body (date, height_m, weight_kg, highest_hr)
  select $1::text, $2::float8, $3::float8, $4::float8
  where (select (height_m, weight_kg, highest_hr) is distinct from ($2::float8, $3::float8, $4::float8)
         from whoop_body order by date desc limit 1) is not false
  on conflict (date) do update set
    height_m = excluded.height_m, weight_kg = excluded.weight_kg, highest_hr = excluded.highest_hr`;

export function postgresBody(pool: pg.Pool): BodyStore {
  const prepare = once(pool, CREATE);
  return {
    async all() {
      await prepare();
      const { rows } = await pool.query<{
        date: string;
        height_m: number | null;
        weight_kg: number | null;
        highest_hr: number | null;
      }>('select * from whoop_body order by date');
      return rows.map((row) => ({
        date: row.date,
        heightM: row.height_m,
        weightKg: row.weight_kg,
        highestHr: row.highest_hr,
      }));
    },
    async save(date, { heightM, weightKg, highestHr }) {
      await prepare();
      await pool.query(SAVE, [date, heightM, weightKg, highestHr]);
    },
  };
}

/** What WHOOP answered. Zero means never filled in, and null if nothing was. */
export function toBody(raw: unknown): Body | null {
  const from = (raw ?? {}) as Record<string, unknown>;
  const number = (key: string) => (typeof from[key] === 'number' && from[key] > 0 ? from[key] : null);
  const body = {
    heightM: number('height_meter'),
    weightKg: number('weight_kilogram'),
    highestHr: number('max_heart_rate'),
  };
  return Object.values(body).every((value) => value === null) ? null : body;
}

/** As it stood at the end of a period, and the weight it began with. */
export function bodyDuring(
  entries: readonly BodyEntry[],
  from: string,
  to: string,
): { body: BodyEntry; weightBefore: number | null } | null {
  const body = entries.findLast(({ date }) => date <= to);
  if (body === undefined) return null;
  const first = entries.findLast(({ date }) => date <= from) ?? entries.find(({ date }) => date > from);
  return { body, weightBefore: first === body ? null : (first?.weightKg ?? null) };
}
