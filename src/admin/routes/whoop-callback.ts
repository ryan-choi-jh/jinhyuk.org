/**
 * GET /api/admin/whoop/callback  ->  302 to the connection page
 *
 * Where WHOOP sends the browser after its consent screen. The outcome travels
 * back as one word, which health-connection.astro turns into a sentence.
 */

import type { APIRoute } from 'astro';

import { ownerOf } from '../server/gate.ts';
import { WhoopError, connect } from '../whoop/client.ts';
import { CALLBACK_PATH, CONNECTION_PATH, whoopConfig } from '../whoop/config.ts';
import { STATE_COOKIE, STATE_COOKIE_OPTIONS } from '../whoop/state.ts';
import { storesFor } from '../whoop/store.ts';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, locals, url }) => {
  ownerOf(locals);
  const back = (outcome: string) =>
    new Response(null, { status: 302, headers: { Location: `${CONNECTION_PATH}?whoop=${outcome}` } });

  const expected = cookies.get(STATE_COOKIE)?.value;
  cookies.delete(STATE_COOKIE, STATE_COOKIE_OPTIONS);
  const settings = whoopConfig();
  if ('missing' in settings) return back('failed');
  if (!expected || url.searchParams.get('state') !== expected) return back('expired');
  if (url.searchParams.has('error')) {
    return back(url.searchParams.get('error') === 'access_denied' ? 'declined' : 'refused');
  }
  const code = url.searchParams.get('code');
  if (!code) return back('failed');

  try {
    await connect(settings.config, storesFor(settings.config.databaseUrl).connection, code, url.origin + CALLBACK_PATH);
    return back('connected');
  } catch (error) {
    // The kind of failure only: a database error can quote the row it refused.
    console.error('WHOOP connect failed:', error instanceof WhoopError ? error.message : 'database');
    if (!(error instanceof WhoopError)) return back('database');
    return back(error.problem === 'refused' || error.problem === 'no-refresh-token' ? error.problem : 'failed');
  }
};
