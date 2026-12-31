/**
 * src/admin/verify.ts
 *
 *   node src/admin/verify.ts
 *
 * Who gets past the admin gate. No network: GitHub is a stub, and a stub that
 * refuses what GitHub refuses. `verify-build.mjs` asks the same questions of
 * the real build.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { APIContext } from 'astro';

import type { CookieJar } from '../cms/server/auth.ts';
import { SESSION_COOKIE } from '../cms/server/config.ts';
import { ADMIN_HOST, ADMIN_ROUTES } from './routes.mjs';
import { onRequest, ownerOf } from './server/gate.ts';
import { OWNER_CACHE_MS, checkOwner, forgetOwner } from './server/owner.ts';

const ORIGIN = `https://${ADMIN_HOST}`;
const SECRET = 'PRIVATE PAGE';

let failed = 0;
let passed = 0;
async function check(name: string, run: () => void | Promise<void>): Promise<void> {
  forgetOwner();
  github = 'up';
  calls = 0;
  try {
    await run();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${error instanceof Error ? error.message : String(error)}`);
  }
}

/* -- a GitHub that knows two people ---------------------------------------- */

let github: 'up' | 'down' | 'rate-limited' | 'nonsense' = 'up';
let calls = 0;
const PEOPLE: Record<string, string> = { 'owner-token': 'Ryan-Choi-JH', 'other-token': 'someone-else' };

globalThis.fetch = async (input, init) => {
  assert.equal(String(input), 'https://api.github.com/user', 'only GitHub is ever asked');
  calls += 1;
  if (github === 'down') throw new TypeError('fetch failed');
  if (github === 'rate-limited') return new Response('rate limit', { status: 403 });
  if (github === 'nonsense') return Response.json({});
  const token = (new Headers(init?.headers).get('authorization') ?? '').split(' ')[1] ?? '';
  const login = PEOPLE[token];
  return login === undefined
    ? new Response('Bad credentials', { status: 401 })
    : Response.json({ login, name: null });
};

function jar(token?: string): CookieJar {
  const values = new Map(token === undefined ? [] : [[SESSION_COOKIE, token]]);
  return {
    get: (name) => (values.has(name) ? { value: values.get(name) as string } : undefined),
    set: (name, value) => void values.set(name, value),
    delete: (name) => void values.delete(name),
  };
}

type Ask = { token?: string; method?: string; origin?: string; path?: string; host?: string };

/** Send one request through the gate. `ran` says whether the route was reached. */
async function ask(routePattern: string, options: Ask = {}) {
  const url = new URL(options.path ?? routePattern, options.host ?? ORIGIN);
  const headers = new Headers(options.origin === undefined ? {} : { origin: options.origin });
  const locals: { owner?: string } = {};
  let ran = false;
  const context = {
    request: new Request(url, { method: options.method ?? 'GET', headers }),
    url,
    routePattern,
    cookies: jar(options.token),
    locals,
  } as unknown as APIContext;
  const response = await onRequest(context, async () => {
    ran = true;
    return new Response(SECRET);
  });
  return { response, ran, locals, body: await response.text() };
}

const OWNER_ROUTES = ADMIN_ROUTES.filter((route) => route.protection === 'owner');

console.log('\nWho the owner is');

await check('the owner is the owner, whatever the capitals', async () => {
  assert.deepEqual(await checkOwner(jar('owner-token')), { state: 'owner', login: 'Ryan-Choi-JH' });
});
await check('no cookie, and an invented cookie, are signed out', async () => {
  assert.equal((await checkOwner(jar())).state, 'signed-out');
  assert.equal((await checkOwner(jar('forged'))).state, 'signed-out');
});
await check("somebody else's real token is not the owner", async () => {
  assert.equal((await checkOwner(jar('other-token'))).state, 'wrong-account');
});
await check('GitHub down, rate limited or talking nonsense is never a yes', async () => {
  github = 'down';
  assert.equal((await checkOwner(jar('owner-token'))).state, 'unavailable');
  github = 'rate-limited';
  assert.equal((await checkOwner(jar('owner-token'))).state, 'unavailable');
  github = 'nonsense';
  assert.equal((await checkOwner(jar('owner-token'))).state, 'wrong-account');
});
await check('a yes is remembered for a minute, and only for that token', async () => {
  const start = Date.now();
  await checkOwner(jar('owner-token'), start);
  await checkOwner(jar('owner-token'), start + OWNER_CACHE_MS - 1);
  assert.equal(calls, 1);
  assert.equal((await checkOwner(jar('forged'), start + 1)).state, 'signed-out');
  assert.equal((await checkOwner(jar('other-token'), start + 1)).state, 'wrong-account');
  const before = calls;
  await checkOwner(jar('owner-token'), start + OWNER_CACHE_MS);
  assert.equal(calls, before + 1);
});

console.log('\nThe gate');

await check('there are routes to protect', () => {
  assert.ok(OWNER_ROUTES.length >= 2);
});
for (const { pattern } of OWNER_ROUTES) {
  await check(`${pattern} opens for the owner and for nobody else`, async () => {
    const yes = await ask(pattern, { token: 'owner-token' });
    assert.ok(yes.ran);
    assert.equal(ownerOf(yes.locals), 'Ryan-Choi-JH');
    for (const token of [undefined, 'forged', 'other-token']) {
      forgetOwner();
      const no = await ask(pattern, { token });
      assert.ok(!no.ran, `${token} reached the route`);
      assert.ok(!no.body.includes(SECRET));
      assert.ok([302, 401, 403].includes(no.response.status));
    }
    github = 'down';
    forgetOwner();
    assert.ok(!(await ask(pattern, { token: 'owner-token' })).ran, 'open while GitHub is down');
  });
}
await check('an admin route nobody declared is refused, even to the owner', async () => {
  for (const pattern of ['/admin/new', '/api/admin/new', '/admin/[...rest]']) {
    const { ran, response } = await ask(pattern, { token: 'owner-token' });
    assert.ok(!ran);
    assert.equal(response.status, 404);
  }
});
await check('an encoded address is judged by its route', async () => {
  assert.ok(!(await ask('/admin/health', { path: '/%61dmin/health' })).ran);
});
await check('a visitor is sent to sign in, and back to where they were going', async () => {
  const { response } = await ask('/admin/health', { path: '/admin/health?view=week' });
  assert.equal(response.headers.get('location'), '/admin/sign-in?return=%2Fadmin%2Fhealth%3Fview%3Dweek');
});
await check('a post from any other origin is refused', async () => {
  for (const origin of ['https://jinhyuk.org', 'https://evil.example', 'null', undefined]) {
    const { ran, response } = await ask('/api/admin/signout', { method: 'POST', origin });
    assert.ok(!ran, `${origin} got through`);
    assert.equal(response.status, 403);
  }
  assert.ok((await ask('/api/admin/signout', { method: 'POST', origin: ORIGIN })).ran);
});
await check('every admin answer, refusals included, is uncached and unindexed', async () => {
  const answers = [
    await ask('/admin', { token: 'owner-token' }),
    await ask('/admin'),
    await ask('/admin/sign-in'),
    await ask('/api/admin/new'),
  ];
  for (const { response } of answers) {
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.match(response.headers.get('x-robots-tag') ?? '', /noindex/);
    assert.match(response.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  }
});
await check('the CMS and the site are left alone', async () => {
  for (const pattern of ['/', '/cms', '/api/cms/pages', '/administrator']) {
    const { ran, response } = await ask(pattern, { host: 'https://jinhyuk-editor.vercel.app' });
    assert.ok(ran);
    assert.equal(response.headers.get('x-robots-tag'), null);
  }
  assert.equal(calls, 0);
});
await check('on the admin host the front door is the admin', async () => {
  assert.equal((await ask('/')).response.headers.get('location'), '/admin');
  assert.match((await ask('/essays')).response.headers.get('x-robots-tag') ?? '', /noindex/);
});
await check('a page the gate did not see breaks rather than opens', () => {
  assert.throws(() => ownerOf({}));
});

console.log('\nThe files');

await check('every route file is declared, and every declaration has a file', () => {
  const root = new URL('../../', import.meta.url);
  const files = readdirSync(fileURLToPath(new URL('./routes/', import.meta.url)));
  const declared = ADMIN_ROUTES.map((route) => route.entrypoint);
  for (const file of files) assert.ok(declared.includes(`./src/admin/routes/${file}`), file);
  for (const route of ADMIN_ROUTES) {
    const file = fileURLToPath(new URL(route.entrypoint, root));
    assert.ok(existsSync(file), route.entrypoint);
    const source = readFileSync(file, 'utf8');
    assert.match(source, /export const prerender = false/, `${route.entrypoint} would be prerendered`);
    if (route.protection === 'owner') {
      assert.match(source, /ownerOf\((?:Astro\.)?locals\)/, `${route.entrypoint} never calls ownerOf`);
    }
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
