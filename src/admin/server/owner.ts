/**
 * src/admin/server/owner.ts
 *
 * Is this request from the owner?
 *
 * WHY NOT THE CMS's OWN HELPERS. `requireToken` asks only whether there is a
 * cookie, and a cookie holding the word "forged" passes. The CMS can live with
 * that because every CMS action goes on to GitHub, which rejects the token. A
 * page that reads our own database has no such backstop. `authStatus` does ask
 * GitHub, but it answers "a valid token", not "the owner's token".
 *
 * So this asks GitHub whose token it is and compares the answer. Anything other
 * than a clear yes is a no, including GitHub being unreachable.
 */

import { createHash } from 'node:crypto';

import { sessionToken } from '../../cms/server/auth.ts';
import type { CookieJar } from '../../cms/server/auth.ts';
import { allowedLogin } from '../../cms/server/config.ts';
import { GitHubError } from '../../cms/server/errors.ts';
import { getUser } from '../../cms/server/github.ts';

export type OwnerCheck =
  | { state: 'owner'; login: string }
  | { state: 'signed-out' }
  | { state: 'wrong-account' }
  /** GitHub did not give a usable answer. Still a refusal. */
  | { state: 'unavailable' };

/**
 * How long a yes is remembered, so one page load is one GitHub call. It is
 * also how long a revoked token keeps working, hence a minute and not an hour.
 */
export const OWNER_CACHE_MS = 60_000;

/** Only a yes is ever kept, and there is one owner, so one entry is enough. */
let cached: { key: string; login: string; until: number } | null = null;

export function forgetOwner(): void {
  cached = null;
}

export async function checkOwner(cookies: CookieJar, now = Date.now()): Promise<OwnerCheck> {
  const token = await sessionToken(cookies);
  if (token === null) return { state: 'signed-out' };

  // The hash, not the token: a memory dump should not hold a second copy.
  const key = createHash('sha256').update(token).digest('hex');
  if (cached !== null && cached.key === key && now < cached.until) {
    return { state: 'owner', login: cached.login };
  }

  let login: string;
  try {
    login = (await getUser(token)).login;
  } catch (error) {
    // 401 is a dead or invented token. A 403 is usually GitHub's rate limit,
    // which is not the visitor's fault, so it is not reported as signed out.
    if (error instanceof GitHubError && error.githubStatus === 401) return { state: 'signed-out' };
    return { state: 'unavailable' };
  }

  if (typeof login !== 'string' || login.toLowerCase() !== allowedLogin().toLowerCase()) {
    return { state: 'wrong-account' };
  }
  cached = { key, login, until: now + OWNER_CACHE_MS };
  return { state: 'owner', login };
}
