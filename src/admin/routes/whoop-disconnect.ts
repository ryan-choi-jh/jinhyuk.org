/** POST /api/admin/whoop/disconnect  ->  303 to the connection page */

import type { APIRoute } from 'astro';

import { ownerOf } from '../server/gate.ts';
import { disconnect } from '../whoop/client.ts';
import { CONNECTION_PATH, whoopConfig } from '../whoop/config.ts';
import { storesFor } from '../whoop/store.ts';

export const prerender = false;

export const POST: APIRoute = async ({ locals }) => {
  ownerOf(locals);
  let outcome = 'failed';
  const settings = whoopConfig();
  if ('config' in settings) {
    try {
      const revoked = await disconnect(settings.config, storesFor(settings.config.databaseUrl).connection);
      outcome = revoked ? 'disconnected' : 'forgotten';
    } catch {
      console.error('WHOOP disconnect failed: database');
      outcome = 'database';
    }
  }
  return new Response(null, { status: 303, headers: { Location: `${CONNECTION_PATH}?whoop=${outcome}` } });
};
