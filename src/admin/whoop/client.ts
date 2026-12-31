/**
 * src/admin/whoop/client.ts
 *
 * Signing in to WHOOP, staying signed in, and reading from its API.
 *
 * WHOOP replaces BOTH tokens on every refresh and the old ones die at once. If
 * two requests refresh together the second one loses, and saving its failure
 * would throw away the good tokens. So a refresh happens while holding the
 * stored row, and whoever waited looks again before refreshing.
 *
 * No error here carries a response body, because a body can hold a token or
 * health data and errors end up in logs.
 */

import { API_ROOT, AUTHORIZE_URL, SCOPES, TOKEN_URL } from './config.ts';
import type { WhoopConfig } from './config.ts';
import { open, seal } from './seal.ts';
import type { Connection, ConnectionStore } from './store.ts';

const REQUEST_TIMEOUT_MS = 10_000;
/** Refresh this long before the token dies, so it cannot die mid-request. */
const EARLY_MS = 60_000;

export type WhoopProblem =
  | 'not-connected'
  | 'reconnect'
  | 'refused'
  | 'no-refresh-token'
  | 'rate-limited'
  /** WHOOP did not understand the question, such as a page token it has forgotten. */
  | 'bad-request'
  | 'unavailable';

export class WhoopError extends Error {
  readonly problem: WhoopProblem;
  constructor(problem: WhoopProblem, detail: string) {
    super(`WHOOP: ${problem} (${detail})`);
    this.name = 'WhoopError';
    this.problem = problem;
  }
}

async function send(url: string | URL, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new WhoopError('unavailable', 'no answer');
  }
}

export function authorizeUrl(config: WhoopConfig, redirectUri: string, state: string): string {
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: redirectUri,
    scope: SCOPES.join(' '),
    state,
  }).toString();
  return url.href;
}

async function requestTokens(
  config: WhoopConfig,
  grant: Record<string, string>,
  scopesBefore: string,
): Promise<Connection> {
  const response = await send(TOKEN_URL, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...grant,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }).toString(),
  });
  if (!response.ok) {
    await response.body?.cancel();
    const refused = response.status === 400 || response.status === 401 || response.status === 403;
    throw new WhoopError(refused ? 'refused' : 'unavailable', `token endpoint ${response.status}`);
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  const { access_token: access, refresh_token: refresh, expires_in: seconds, scope } = body;
  if (typeof access !== 'string' || access === '') throw new WhoopError('unavailable', 'no access token');
  if (typeof refresh !== 'string' || refresh === '') throw new WhoopError('no-refresh-token', 'offline');
  return {
    accessToken: seal(config.clientSecret, 'access', access),
    refreshToken: seal(config.clientSecret, 'refresh', refresh),
    expiresAt: new Date(Date.now() + (typeof seconds === 'number' ? seconds : 3600) * 1000),
    scopes: typeof scope === 'string' ? scope : scopesBefore,
    status: 'ok',
  };
}

/** Finish signing in: swap the one-time code for tokens and keep them. */
export async function connect(
  config: WhoopConfig,
  store: ConnectionStore,
  code: string,
  redirectUri: string,
): Promise<void> {
  const grant = { grant_type: 'authorization_code', code, redirect_uri: redirectUri };
  await store.save(await requestTokens(config, grant, SCOPES.join(' ')));
}

/**
 * A token that works now. `rejected` is one WHOOP has just turned down, so it
 * is replaced even though its time is not up.
 */
export async function accessToken(
  config: WhoopConfig,
  store: ConnectionStore,
  rejected?: string,
): Promise<string> {
  const usable = (row: Connection | null): string | null => {
    if (row === null) throw new WhoopError('not-connected', 'nothing stored');
    if (row.status === 'broken') throw new WhoopError('reconnect', 'refresh was refused');
    if (row.expiresAt.getTime() - EARLY_MS <= Date.now()) return null;
    const token = open(config.clientSecret, 'access', row.accessToken);
    return token === rejected ? null : token;
  };

  const now = usable(await store.read());
  if (now !== null) return now;

  const outcome = await store.locked<string | null>(async (row) => {
    const token = usable(row);
    if (token !== null) return { save: null, result: token };
    const current = row as Connection;
    const refresh = open(config.clientSecret, 'refresh', current.refreshToken);
    const broken = { save: { ...current, status: 'broken' as const }, result: null };
    if (refresh === null) return broken;
    try {
      const grant = { grant_type: 'refresh_token', refresh_token: refresh, scope: 'offline' };
      const next = await requestTokens(config, grant, current.scopes);
      return { save: next, result: open(config.clientSecret, 'access', next.accessToken) };
    } catch (error) {
      // Only a clear no ends the connection. An outage leaves it as it was.
      if (error instanceof WhoopError && error.problem === 'refused') return broken;
      throw error;
    }
  });
  if (outcome === null) throw new WhoopError('reconnect', 'refresh was refused');
  return outcome;
}

/** GET a WHOOP API path. Refreshes once if WHOOP turns the token down. */
export async function whoopGet(
  config: WhoopConfig,
  store: ConnectionStore,
  path: string,
  query: Record<string, string> = {},
): Promise<unknown> {
  const url = new URL(API_ROOT + path);
  url.search = new URLSearchParams(query).toString();
  const ask = (token: string) =>
    send(url, { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } });

  const token = await accessToken(config, store);
  let response = await ask(token);
  if (response.status === 401) {
    await response.body?.cancel();
    response = await ask(await accessToken(config, store, token));
  }
  if (response.ok) return response.json();
  await response.body?.cancel();
  if (response.status === 400) throw new WhoopError('bad-request', path);
  if (response.status === 429) throw new WhoopError('rate-limited', path);
  if (response.status === 401 || response.status === 403) throw new WhoopError('refused', path);
  throw new WhoopError('unavailable', `${path} ${response.status}`);
}

/**
 * Tell WHOOP to forget this app, then forget WHOOP. The local half happens
 * whatever WHOOP says; the answer is whether WHOOP confirmed its half.
 */
export async function disconnect(config: WhoopConfig, store: ConnectionStore): Promise<boolean> {
  let revoked = false;
  try {
    const token = await accessToken(config, store);
    const response = await send(`${API_ROOT}/v2/user/access`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    await response.body?.cancel();
    revoked = response.ok;
  } catch (error) {
    if (!(error instanceof WhoopError)) throw error;
  }
  await store.clear();
  return revoked;
}
