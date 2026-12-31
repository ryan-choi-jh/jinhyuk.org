/**
 * src/admin/whoop/fake.mjs
 *
 * A stand-in for WHOOP that is as strict as WHOOP documents itself to be: a
 * code works once, and a refresh kills both old tokens. For the tests only.
 * Every number in it is invented.
 */

const TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token';
const API = 'https://api.prod.whoop.com/developer';

export function fakeWhoop({ clientId, clientSecret, cycles = [] }) {
  const state = {
    codes: new Map(), // code -> redirect_uri
    access: null,
    refresh: null,
    serial: 0,
    refreshes: 0,
    revoked: false,
    /** 'up' | 'down' | number: a status every call answers with. */
    mode: 'up',
    withoutRefreshToken: false,
    lastPages: [],
  };
  const json = (body, status = 200) => Response.json(body, { status });

  function issue() {
    state.serial += 1;
    state.access = `access-${state.serial}`;
    state.refresh = `refresh-${state.serial}`;
    return json({
      access_token: state.access,
      ...(state.withoutRefreshToken ? {} : { refresh_token: state.refresh }),
      expires_in: 3600,
      scope: 'offline read:cycles read:recovery read:sleep read:workout read:body_measurement',
      token_type: 'bearer',
    });
  }

  /** Answers a WHOOP address, or returns null for any other. */
  async function handle(input, init = {}) {
    const url = new URL(String(input));
    if (url.hostname !== 'api.prod.whoop.com') return null;
    if (state.mode === 'down') throw new TypeError('fetch failed');
    if (typeof state.mode === 'number') return json({ secret: 'BODY-MUST-NOT-LEAK' }, state.mode);

    if (url.href === TOKEN_URL) {
      const form = new URLSearchParams(init.body);
      if (form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret) return json({}, 401);
      if (form.get('grant_type') === 'authorization_code') {
        const expected = state.codes.get(form.get('code'));
        state.codes.delete(form.get('code'));
        return expected !== undefined && expected === form.get('redirect_uri') ? issue() : json({}, 400);
      }
      await new Promise((resolve) => setTimeout(resolve, 20)); // room for a race
      if (form.get('refresh_token') !== state.refresh) return json({ error: 'invalid_grant' }, 400);
      state.refreshes += 1;
      return issue();
    }

    const token = new Headers(init.headers).get('authorization');
    if (state.access === null || token !== `Bearer ${state.access}`) return json({}, 401);
    if (url.href === `${API}/v2/user/access` && init.method === 'DELETE') {
      state.revoked = true;
      state.access = state.refresh = null;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/developer/v2/cycle') {
      state.lastPages.push(url.searchParams.get('nextToken'));
      const limit = Number(url.searchParams.get('limit') ?? 10);
      if (limit > 25) return json({}, 400);
      const end = url.searchParams.get('end');
      const all = cycles.filter((c) => end === null || Date.parse(c.start) < Date.parse(end));
      const from = Number(url.searchParams.get('nextToken') ?? 0);
      const next = from + limit < all.length ? { next_token: String(from + limit) } : {};
      return json({ records: all.slice(from, from + limit), ...next });
    }
    return json({}, 404);
  }
  return { state, handle };
}

/** `count` days back from 2026-12-30, newest first, steps on the newest `withSteps`. */
export function invented(count, withSteps) {
  return Array.from({ length: count }, (_, index) => ({
    id: 1000 - index,
    start: new Date(Date.UTC(2026, 11, 30, 7) - index * 86_400_000).toISOString(),
    timezone_offset: '-08:00',
    step_count: index < withSteps ? 5000 + index : null,
  }));
}
