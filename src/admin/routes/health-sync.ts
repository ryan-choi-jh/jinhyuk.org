/** POST /api/admin/health/sync  ->  303 to the health page. Imports, or updates. */

import type { APIRoute } from 'astro';

import { ownerOf } from '../server/gate.ts';
import { WhoopError } from '../whoop/client.ts';
import { HEALTH_PATH, whoopConfig } from '../whoop/config.ts';
import { storesFor } from '../whoop/store.ts';
import { sync } from '../whoop/sync.ts';

export const prerender = false;

export const POST: APIRoute = async ({ locals }) => {
  ownerOf(locals);
  let outcome = 'failed';
  const settings = whoopConfig();
  if ('config' in settings) {
    const { connection, records } = storesFor(settings.config.databaseUrl);
    try {
      outcome = (await sync(settings.config, connection, records)).finished ? 'synced' : 'more';
    } catch (error) {
      // The kind of failure only. A database error can quote health data.
      console.error('Health sync failed:', error instanceof WhoopError ? error.message : 'database');
      if (!(error instanceof WhoopError)) outcome = 'database';
      else outcome = error.problem === 'rate-limited' ? 'paused' : 'sync-failed';
    }
  }
  return new Response(null, { status: 303, headers: { Location: `${HEALTH_PATH}?whoop=${outcome}` } });
};
