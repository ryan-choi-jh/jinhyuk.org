/**
 * src/admin/whoop/sync.ts
 *
 * Copies the owner's WHOOP history into the database, then keeps it current.
 *
 * THE FIRST TIME it walks each kind of record back to the beginning, saving
 * its place after every page. A run stops when its time is up and the next one
 * carries on.
 *
 * AFTER THAT it re-reads from 30 days before the last sync. WHOOP rescores and
 * deletes recent records, and starting from the last sync, not from today,
 * means a long absence leaves no gap.
 */

import { toBody } from './body.ts';
import type { BodyStore } from './body.ts';
import { WhoopError, whoopGet } from './client.ts';
import type { WhoopConfig } from './config.ts';
import { ownersToday } from './load.ts';
import { KINDS } from './records.ts';
import type { Kind, RecordStore, Saved, SyncState } from './records.ts';
import type { ConnectionStore } from './store.ts';

const PATHS: Record<Kind, string> = {
  cycle: '/v2/cycle',
  recovery: '/v2/recovery',
  sleep: '/v2/activity/sleep',
  workout: '/v2/activity/workout',
};
const PAGE = '25'; // the most WHOOP allows
const DAY = 86_400_000;
export const REREAD_DAYS = 30;
/** WHOOP's window can cut a record at its edge, so nothing this near it is removed. */
const EDGE_DAYS = 2;

type Raw = { id?: unknown; cycle_id?: unknown; start?: unknown; created_at?: unknown };

function toSaved(kind: Kind, raw: unknown): Saved {
  const record = raw as Raw;
  const id = kind === 'recovery' ? record.cycle_id : record.id;
  const at = kind === 'recovery' ? record.created_at : record.start;
  if ((typeof id !== 'string' && typeof id !== 'number') || typeof at !== 'string') {
    throw new WhoopError('unavailable', `a ${kind} without an id or a time`);
  }
  return { id: String(id), at, raw };
}

/** An extra: whatever WHOOP says about it, the rest of the update stands. */
export async function syncBody(
  config: WhoopConfig,
  connection: ConnectionStore,
  records: RecordStore,
  store: BodyStore,
  now = new Date(),
): Promise<void> {
  let raw: unknown;
  try {
    raw = await whoopGet(config, connection, '/v2/user/measurement/body');
  } catch (error) {
    if (!(error instanceof WhoopError)) throw error;
    console.error('Body measurements were not read:', error.message);
    return;
  }
  const body = toBody(raw);
  if (body !== null) await store.save(await ownersToday(records, now), body);
}

export type SyncResult = { finished: boolean };

export async function sync(
  config: WhoopConfig,
  connection: ConnectionStore,
  records: RecordStore,
  { budgetMs = 20_000, now = new Date() }: { budgetMs?: number; now?: Date } = {},
): Promise<SyncResult> {
  const deadline = Date.now() + budgetMs;

  async function page(kind: Kind, query: Record<string, string>, token: string | null) {
    const body = (await whoopGet(config, connection, PATHS[kind], {
      limit: PAGE,
      ...query,
      ...(token === null ? {} : { nextToken: token }),
    })) as { records?: unknown[]; next_token?: string | null };
    return {
      found: (body.records ?? []).map((raw) => toSaved(kind, raw)),
      next: body.next_token || null,
    };
  }

  const states = await records.syncStates();

  const unfinished = KINDS.filter((kind) => states[kind]?.complete !== true);
  for (const kind of unfinished) {
    let state: SyncState = states[kind] ?? { complete: false, nextToken: null, syncedAt: now };
    while (!state.complete) {
      if (Date.now() >= deadline) return { finished: false };
      let answer: Awaited<ReturnType<typeof page>>;
      try {
        answer = await page(kind, {}, state.nextToken);
      } catch (error) {
        const forgotten = error instanceof WhoopError && error.problem === 'bad-request';
        if (!forgotten || state.nextToken === null) throw error;
        // Start this kind over. Saving a record twice changes nothing.
        state = { ...state, nextToken: null };
        continue;
      }
      state = { ...state, nextToken: answer.next, complete: answer.next === null };
      await records.save(kind, answer.found, state);
    }
  }
  if (unfinished.length > 0) return { finished: true };

  for (const kind of KINDS) {
    const last = (states[kind] as SyncState).syncedAt.getTime();
    const since = new Date(last - REREAD_DAYS * DAY);
    const found: Saved[] = [];
    let token: string | null = null;
    do {
      const answer = await page(kind, { start: since.toISOString() }, token);
      found.push(...answer.found);
      token = answer.next;
    } while (token !== null);
    // Only now that every page has arrived is it safe to remove anything.
    const removeFrom = new Date(since.getTime() + EDGE_DAYS * DAY);
    await records.replace(kind, removeFrom, found, { complete: true, nextToken: null, syncedAt: now });
  }
  return { finished: true };
}
