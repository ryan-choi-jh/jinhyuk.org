/**
 * GET /api/admin/whoop/login  ->  302 to WHOOP
 *
 * A link and not a form, because the page's security policy stops a form from
 * ending up on another site, even through a redirect.
 */

import { randomBytes } from 'node:crypto';

import type { APIRoute } from 'astro';

import { ownerOf } from '../server/gate.ts';
import { authorizeUrl } from '../whoop/client.ts';
import { CALLBACK_PATH, CONNECTION_PATH, whoopConfig } from '../whoop/config.ts';
import { STATE_COOKIE, STATE_COOKIE_OPTIONS } from '../whoop/state.ts';

export const prerender = false;

export const GET: APIRoute = ({ cookies, locals, url }) => {
  ownerOf(locals);
  const settings = whoopConfig();
  if ('missing' in settings) return new Response(null, { status: 302, headers: { Location: CONNECTION_PATH } });

  const state = randomBytes(24).toString('base64url');
  cookies.set(STATE_COOKIE, state, { ...STATE_COOKIE_OPTIONS, maxAge: 600 });
  const location = authorizeUrl(settings.config, url.origin + CALLBACK_PATH, state);
  return new Response(null, { status: 302, headers: { Location: location } });
};
