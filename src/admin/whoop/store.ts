/**
 * src/admin/whoop/store.ts
 *
 * Where the WHOOP connection is kept: one row in Postgres. There is one owner,
 * so there is one connection, and the table refuses a second.
 */

import type pg from 'pg';

import { postgresBody } from './body.ts';
import type { BodyStore } from './body.ts';
import { once, openPool } from './db.ts';
import { postgresRecords } from './records.ts';
import type { RecordStore } from './records.ts';

export type Connection = {
  accessToken: string; // sealed
  refreshToken: string; // sealed
  expiresAt: Date;
  scopes: string;
  /** `broken` means WHOOP refused the refresh token and a person must reconnect. */
  status: 'ok' | 'broken';
};

export interface ConnectionStore {
  read(): Promise<Connection | null>;
  save(connection: Connection): Promise<void>;
  clear(): Promise<void>;
  /**
   * Hold the connection while `work` runs, and save what it returns (null saves
   * nothing). A second caller waits, then sees the first one's result.
   */
  locked<T>(work: (current: Connection | null) => Promise<{ save: Connection | null; result: T }>): Promise<T>;
}

const CREATE = `
  create table if not exists whoop_connection (
    id smallint primary key default 1 check (id = 1),
    access_token text not null,
    refresh_token text not null,
    expires_at timestamptz not null,
    scopes text not null,
    status text not null check (status in ('ok', 'broken')),
    updated_at timestamptz not null default now()
  )`;

const SAVE = `
  insert into whoop_connection (id, access_token, refresh_token, expires_at, scopes, status)
  values (1, $1, $2, $3, $4, $5)
  on conflict (id) do update set
    access_token = excluded.access_token, refresh_token = excluded.refresh_token,
    expires_at = excluded.expires_at, scopes = excluded.scopes,
    status = excluded.status, updated_at = now()`;

const values = (c: Connection) => [c.accessToken, c.refreshToken, c.expiresAt, c.scopes, c.status];

type Row = {
  access_token: string;
  refresh_token: string;
  expires_at: Date;
  scopes: string;
  status: 'ok' | 'broken';
};

function fromRow(row: Row | undefined): Connection | null {
  if (row === undefined) return null;
  return {
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    expiresAt: row.expires_at,
    scopes: row.scopes,
    status: row.status,
  };
}

export function postgresStore(pool: pg.Pool): ConnectionStore {
  const prepare = once(pool, CREATE);
  return {
    async read() {
      await prepare();
      return fromRow((await pool.query<Row>('select * from whoop_connection where id = 1')).rows[0]);
    },
    async save(connection) {
      await prepare();
      await pool.query(SAVE, values(connection));
    },
    async clear() {
      await prepare();
      await pool.query('delete from whoop_connection');
    },
    async locked(work) {
      await prepare();
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('begin');
        const { rows } = await client.query<Row>('select * from whoop_connection where id = 1 for update');
        const { save, result } = await work(fromRow(rows[0]));
        if (save !== null) await client.query(SAVE, values(save));
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback').catch(() => {
          broken = true;
        });
        throw error;
      } finally {
        client.release(broken);
      }
    },
  };
}

type Stores = { connection: ConnectionStore; records: RecordStore; body: BodyStore };
let shared: { url: string; stores: Stores } | null = null;

export function storesFor(databaseUrl: string): Stores {
  if (shared?.url !== databaseUrl) {
    const pool = openPool(databaseUrl);
    shared = {
      url: databaseUrl,
      stores: { connection: postgresStore(pool), records: postgresRecords(pool), body: postgresBody(pool) },
    };
  }
  return shared.stores;
}
