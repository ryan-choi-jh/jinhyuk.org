/**
 * src/admin/whoop/records.ts
 *
 * The saved health data. Each record is kept exactly as WHOOP sent it, and
 * days.ts works out the days from that, so a changed rule never needs a new
 * import.
 */

import type pg from 'pg';

import { once } from './db.ts';

export const KINDS = ['cycle', 'recovery', 'sleep', 'workout'] as const;
export type Kind = (typeof KINDS)[number];

/**
 * `at` is when it started. A recovery has no start, so it carries when WHOOP
 * made it, which can be long after the day it is about: look recoveries up by
 * their cycle, never by time.
 */
export type Saved = { id: string; at: string; raw: unknown };

export type SyncState = {
  /** The whole history is in. Until then `nextToken` says where to go on. */
  complete: boolean;
  nextToken: string | null;
  /** Everything up to here has been read. */
  syncedAt: Date;
};

export interface RecordStore {
  syncStates(): Promise<Partial<Record<Kind, SyncState>>>;
  /** Both together, so a stop in between can never skip a page. */
  save(kind: Kind, records: readonly Saved[], state: SyncState): Promise<void>;
  /**
   * Replace what is stored from `since` on with exactly these. Recoveries go by
   * their cycle's start, so the cycles have to be replaced first.
   */
  replace(kind: Kind, since: Date, records: readonly Saved[], state: SyncState): Promise<void>;
  between(kind: Kind, from: Date, to: Date): Promise<unknown[]>;
  recoveriesFor(cycleIds: readonly (string | number)[]): Promise<unknown[]>;
  /** The first cycle there is, or null. */
  earliest(): Promise<unknown>;
  counts(): Promise<Record<Kind, number>>;
}

const CREATE = `
  create table if not exists whoop_record (
    kind text not null,
    id text not null,
    at timestamptz not null,
    raw jsonb not null,
    primary key (kind, id)
  );
  create index if not exists whoop_record_at on whoop_record (kind, at);
  create table if not exists whoop_sync (
    kind text primary key,
    complete boolean not null,
    next_token text,
    synced_at timestamptz not null
  )`;

const UPSERT = `
  insert into whoop_record (kind, id, at, raw)
  select $1, id, at, raw from jsonb_to_recordset($2::jsonb) as r(id text, at timestamptz, raw jsonb)
  on conflict (kind, id) do update set at = excluded.at, raw = excluded.raw`;

const SAVE_STATE = `
  insert into whoop_sync (kind, complete, next_token, synced_at) values ($1, $2, $3, $4)
  on conflict (kind) do update set
    complete = excluded.complete, next_token = excluded.next_token, synced_at = excluded.synced_at`;

export function postgresRecords(pool: pg.Pool): RecordStore {
  const prepare = once(pool, CREATE);

  async function write(
    kind: Kind,
    records: readonly Saved[],
    state: SyncState,
    before?: (client: pg.PoolClient) => Promise<unknown>,
  ): Promise<void> {
    await prepare();
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query('begin');
      await before?.(client);
      // One statement cannot update a row twice, and a page can repeat a record.
      const unique = [...new Map(records.map((record) => [record.id, record])).values()];
      if (unique.length > 0) await client.query(UPSERT, [kind, JSON.stringify(unique)]);
      await client.query(SAVE_STATE, [kind, state.complete, state.nextToken, state.syncedAt]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => {
        broken = true;
      });
      throw error;
    } finally {
      client.release(broken);
    }
  }

  return {
    async syncStates() {
      await prepare();
      const { rows } = await pool.query<{ kind: Kind; complete: boolean; next_token: string | null; synced_at: Date }>(
        'select * from whoop_sync',
      );
      return Object.fromEntries(
        rows.map((row) => [
          row.kind,
          { complete: row.complete, nextToken: row.next_token, syncedAt: row.synced_at },
        ]),
      );
    },
    save: (kind, records, state) => write(kind, records, state),
    replace: (kind, since, records, state) =>
      write(kind, records, state, (client) =>
        kind === 'recovery'
          ? client.query(
              `delete from whoop_record where kind = 'recovery'
                 and id in (select id from whoop_record where kind = 'cycle' and at >= $1)`,
              [since],
            )
          : client.query('delete from whoop_record where kind = $1 and at >= $2', [kind, since]),
      ),
    async between(kind, from, to) {
      await prepare();
      const { rows } = await pool.query<{ raw: unknown }>(
        'select raw from whoop_record where kind = $1 and at >= $2 and at < $3 order by at',
        [kind, from, to],
      );
      return rows.map((row) => row.raw);
    },
    async recoveriesFor(cycleIds) {
      await prepare();
      const { rows } = await pool.query<{ raw: unknown }>(
        `select raw from whoop_record where kind = 'recovery' and id = any($1::text[])`,
        [cycleIds.map(String)],
      );
      return rows.map((row) => row.raw);
    },
    async earliest() {
      await prepare();
      const { rows } = await pool.query<{ raw: unknown }>(
        `select raw from whoop_record where kind = 'cycle' order by at limit 1`,
      );
      return rows[0]?.raw ?? null;
    },
    async counts() {
      await prepare();
      const { rows } = await pool.query<{ kind: Kind; n: number }>(
        'select kind, count(*)::int as n from whoop_record group by kind',
      );
      const counts = { cycle: 0, recovery: 0, sleep: 0, workout: 0 };
      for (const row of rows) counts[row.kind] = row.n;
      return counts;
    },
  };
}
