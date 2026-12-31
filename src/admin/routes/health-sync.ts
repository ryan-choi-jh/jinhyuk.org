/**
 * POST /api/admin/health/sync  ->  303 to the connection page. Imports, or updates.
 *
 * Asked for JSON, as ../refresh.js does, it answers { outcome } instead.
 */

import type { APIRoute } from 'astro';

import { ownerOf } from '../server/gate.ts';
import { WhoopError } from '../whoop/client.ts';
import { CONNECTION_PATH, whoopConfig } from '../whoop/config.ts';
import { storesFor } from '../whoop/store.ts';
import { sync, syncBody } from '../whoop/sync.ts';

export const prerender = false;

export const POST: APIRoute = async ({ locals, request }) => {
  ownerOf(locals);
  let outcome = 'failed';
  const settings = whoopConfig();
  if ('config' in settings) {
    const { connection, records, body } = storesFor(settings.config.databaseUrl);
    try {
      const { finished } = await sync(settings.config, connection, records);
      if (finished) await syncBody(settings.config, connection, records, body);
      outcome = finished ? 'synced' : 'more';
    } catch (error) {
      // The kind of failure only. A database error can quote health data.
      console.error('Health sync failed:', error instanceof WhoopError ? error.message : 'database');
      if (!(error instanceof WhoopError)) outcome = 'database';
      else outcome = error.problem === 'rate-limited' ? 'paused' : 'sync-failed';
    }
  }
  if (request.headers.get('accept') === 'application/json') return Response.json({ outcome });
  return new Response(null, { status: 303, headers: { Location: `${CONNECTION_PATH}?whoop=${outcome}` } });
};
