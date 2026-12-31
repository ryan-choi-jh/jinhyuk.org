/** src/admin/whoop/status.ts: how fresh the saved data is. */

import { KINDS } from './records.ts';
import type { Kind, SyncState } from './records.ts';

type States = Partial<Record<Kind, SyncState>>;

/** Older than this and opening the dashboard fetches what is new. */
const STALE_MS = 15 * 60_000;

const oldest = (states: States) => Math.min(...KINDS.map((kind) => states[kind]?.syncedAt.getTime() ?? 0));

export const isStale = (states: States, now = Date.now()) => now - oldest(states) > STALE_MS;

export function syncedAgo(states: States, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - oldest(states)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 120) return `${minutes} min ago`;
  if (minutes < 2880) return `${Math.round(minutes / 60)} hours ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}
