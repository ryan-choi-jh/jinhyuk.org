/**
 * src/admin/server/gate.ts
 *
 * The one gate in front of the admin. Registered as Astro middleware by
 * astro.config.mjs, in the editor build only, so it runs before every route.
 *
 * DENY BY DEFAULT. An admin route has to be declared in ../routes.mjs, and it
 * is refused if it is not.
 *
 * IT MATCHES `routePattern`, NOT THE URL. The pattern is the route Astro has
 * already decided to run. Comparing the pathname instead means agreeing with
 * the router about every encoding of it, and `/%61dmin` is how that goes wrong.
 *
 * A page also calls `ownerOf(Astro.locals)`, which throws unless this ran and
 * said yes. If the gate is ever unplugged, the pages break rather than open.
 */

import type { APIContext, MiddlewareNext } from 'astro';

import { ADMIN_HOST, ADMIN_ROOT, ADMIN_ROUTES, SIGN_IN_PATH } from '../routes.mjs';
import { checkOwner } from './owner.ts';
import type { OwnerCheck } from './owner.ts';

const ADMIN_PATTERN = /^\/(?:api\/)?admin(?:\/|$)/;

/** Styles allow inline because Astro inlines small ones. Scripts do not. */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const PRIVATE_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  // Not `no-referrer`: that makes the browser send `Origin: null` with our own
  // sign-out form, which the same-origin check below would then refuse.
  'Referrer-Policy': 'same-origin',
};

function withHeaders(response: Response, headers: Readonly<Record<string, string>>): Response {
  // Rebuilt, because a redirect's headers can be immutable.
  const next = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) next.headers.set(name, value);
  return next;
}

function refuse(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location } });
}

const REFUSALS: Record<Exclude<OwnerCheck['state'], 'owner'>, [number, string]> = {
  'signed-out': [401, 'Not signed in.'],
  'wrong-account': [403, 'This account does not have access.'],
  unavailable: [503, 'GitHub could not confirm who you are. Try again shortly.'],
};

async function answer(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const { request, routePattern, url } = context;

  const route = ADMIN_ROUTES.find((entry) => entry.pattern === routePattern);
  if (route === undefined) return refuse(404, 'Not found.');

  // SameSite=lax cookies do not cover this: jinhyuk.org is the same SITE as
  // admin.jinhyuk.org, so a script on the public site could post here.
  const reads = request.method === 'GET' || request.method === 'HEAD';
  if (!reads && request.headers.get('origin') !== url.origin) {
    return refuse(403, 'Cross-site request refused.');
  }

  if (route.protection === 'public') return next();

  const check = await checkOwner(context.cookies);
  if (check.state === 'owner') {
    context.locals.owner = check.login;
    return next();
  }
  if (reads && !routePattern.startsWith('/api/')) {
    return redirect(`${SIGN_IN_PATH}?return=${encodeURIComponent(url.pathname + url.search)}`);
  }
  return refuse(...REFUSALS[check.state]);
}

export async function onRequest(context: APIContext, next: MiddlewareNext): Promise<Response> {
  if (ADMIN_PATTERN.test(context.routePattern)) {
    return withHeaders(await answer(context, next), PRIVATE_HEADERS);
  }

  // This build also contains a copy of the public site. On the admin's host the
  // front door is the admin, and the copy stays out of search results.
  if (context.url.hostname === ADMIN_HOST) {
    if (context.url.pathname === '/') return redirect(ADMIN_ROOT);
    return withHeaders(await next(), { 'X-Robots-Tag': 'noindex, nofollow' });
  }
  return next();
}

/** The owner's login, for a page the gate let through. Throws otherwise. */
export function ownerOf(locals: { owner?: string }): string {
  if (locals.owner === undefined) throw new Error('The admin gate did not run for this route.');
  return locals.owner;
}
