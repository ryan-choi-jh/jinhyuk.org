/**
 * src/admin/verify-build.mjs
 *
 *   node src/admin/verify-build.mjs
 *
 * The admin, in the two builds that ship. About fifteen seconds, no network.
 *
 * It builds the editor exactly as Vercel does, loads the function Vercel would
 * run, and sends it real HTTP requests with a stand-in for GitHub. Then it
 * builds the public site and proves there is no trace of the admin in it.
 *
 * verify.ts drives the gate as a function and is where the cases live. This
 * one exists because that cannot see whether the gate is PLUGGED IN: the first
 * version passed every check there and could not be built at all.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ADMIN_HOST, ADMIN_ROUTES } from './routes.mjs';
import { fakeWhoop, inventedHistory } from './whoop/fake.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const ASTRO = path.join(REPO, 'node_modules/astro/astro.js');
const ORIGIN = `https://${ADMIN_HOST}`;

let failed = 0;
let passed = 0;
async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${error.message}`);
  }
}

function build(args, extraEnv) {
  const env = { ...process.env, ...extraEnv };
  if (extraEnv.PUBLIC_EDITOR_BUILD === undefined) delete env.PUBLIC_EDITOR_BUILD;
  execFileSync(process.execPath, [ASTRO, 'build', ...args], { cwd: REPO, env, stdio: 'pipe' });
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/* -- the editor build ------------------------------------------------------- */

console.log('\nThe editor build, as Vercel runs it');
build([], { PUBLIC_EDITOR_BUILD: '1' });

process.env.KEYSTATIC_GITHUB_CLIENT_SECRET = 'stand-in';
for (const name of ['WHOOP_CLIENT_ID', 'WHOOP_CLIENT_SECRET', 'DATABASE_URL']) delete process.env[name];
const whoop = fakeWhoop({ clientId: 'client', clientSecret: 'client-secret', ...inventedHistory(60) });
const people = { 'owner-token': 'ryan-choi-jh', 'other-token': 'someone-else' };
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const fromWhoop = await whoop.handle(input, init);
  if (fromWhoop !== null) return fromWhoop;
  if (url === 'https://github.com/login/oauth/access_token') {
    return Response.json({ access_token: JSON.parse(init.body).code });
  }
  assert.equal(url, 'https://api.github.com/user', `unexpected request to ${url}`);
  const login = people[new Headers(init.headers).get('authorization').split(' ')[1]];
  return login === undefined
    ? new Response('Bad credentials', { status: 401 })
    : Response.json({ login, name: null });
};

const fn = path.join(REPO, '.vercel/output/functions/_render.func');
const { handler: entry } = JSON.parse(readFileSync(path.join(fn, '.vc-config.json'), 'utf8'));
const { default: handler } = await import(pathToFileURL(path.join(fn, entry)).href);
const server = http.createServer((req, res) => void handler(req, res));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

function ask(target, { method = 'GET', cookie, headers = {}, host = ADMIN_HOST } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        path: target,
        method,
        headers: {
          host,
          'x-forwarded-host': host,
          'x-forwarded-proto': 'https',
          ...(cookie === undefined ? {} : { cookie }),
          ...headers,
        },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
      },
    );
    request.on('error', reject);
    request.end();
  });
}

const as = (token) => `cms-gh-token=${token}`;
const OWNER_PAGE = /Sign out/;
const everyOwned = ADMIN_ROUTES.filter((route) => route.protection === 'owner').map((route) => route.pattern);
const owned = everyOwned.filter((route) => !route.startsWith('/api/'));

for (const route of everyOwned.filter((pattern) => pattern.startsWith('/api/'))) {
  await check(`${route}: signed out, forged and wrong account are refused`, async () => {
    const method = /disconnect$|sync$/.test(route) ? 'POST' : 'GET';
    for (const [cookie, status] of [[undefined, 401], [as('forged'), 401], [as('other-token'), 403]]) {
      const answer = await ask(route, { method, cookie, headers: { origin: ORIGIN } });
      assert.equal(answer.status, status);
      assert.equal(answer.headers.location, undefined);
    }
  });
}

for (const page of owned) {
  await check(`${page}: signed out, forged and wrong account get nothing`, async () => {
    for (const cookie of [undefined, as('forged'), as('other-token')]) {
      const answer = await ask(page, { cookie });
      assert.equal(answer.status, 302, `${cookie} got ${answer.status}`);
      assert.equal(answer.body, '');
      assert.match(answer.headers.location, /^\/admin\/sign-in\?return=/);
    }
  });
  await check(`${page}: the owner gets the page, private and uncached`, async () => {
    const answer = await ask(page, { cookie: as('owner-token') });
    assert.equal(answer.status, 200);
    assert.match(answer.body, OWNER_PAGE);
    assert.equal(answer.headers['cache-control'], 'private, no-store');
    assert.doesNotMatch(answer.body, /posthog/i);
    // The policy refuses an inline script, so one here would silently not run.
    assert.doesNotMatch(answer.body, /<script(?![^>]*\ssrc=)/);
  });
}

await check('other ways of spelling the address do not get in', async () => {
  const disguises = [
    ['/%61dmin/health', {}],
    ['/admin/health/', {}],
    ['//admin/health', {}],
    ['/ADMIN/health', {}],
    // The adapter lets a request rename its own path, by header or by query.
    ['/', { 'x-astro-path': '/admin/health' }],
    ['/cms?x_astro_path=/admin/health', {}],
    ['/admin/health', { 'x-astro-locals': '{"owner":"ryan-choi-jh"}' }],
  ];
  for (const [target, headers] of disguises) {
    const answer = await ask(target, { headers });
    assert.doesNotMatch(answer.body, OWNER_PAGE, `${target} ${JSON.stringify(headers)}`);
  }
});

await check('signing in from the admin comes back to the page that was asked for', async () => {
  const signIn = await ask('/admin/sign-in?return=%2Fadmin%2Fhealth');
  assert.equal(signIn.status, 200);
  // The visible text only: the bundler names a shared stylesheet after a page.
  const words = signIn.body.replace(/<(style|script)[\s\S]*?<\/\1>|<[^>]*>/g, ' ');
  assert.match(words, /This area is private/);
  assert.doesNotMatch(words, /health|whoop/i, 'the public page names what is behind it');
  const href = signIn.body.match(/href="(\/api\/cms\/auth\/login[^"]*)"/)[1].replaceAll('&amp;', '&');

  const away = await ask(href);
  const github = new URL(away.headers.location);
  assert.equal(github.origin, 'https://github.com');
  // Wrong here is what a missing `allowedDomains` entry looks like.
  assert.equal(github.searchParams.get('redirect_uri'), `${ORIGIN}/api/cms/auth/callback`);

  const jar = away.headers['set-cookie'].map((line) => line.split(';')[0]).join('; ');
  const state = github.searchParams.get('state');
  const back = await ask(`/api/cms/auth/callback?code=owner-token&state=${state}`, { cookie: jar });
  assert.equal(back.status, 302);
  assert.equal(back.headers.location, `${ORIGIN}/admin/health`);
  const session = back.headers['set-cookie'].find((line) => line.startsWith('cms-gh-token='));
  assert.match(session, /HttpOnly/i);
  assert.match(session, /Secure/i);
  assert.doesNotMatch(session, /Domain=/i, 'the session must stay on this host');

  const stranger = await ask(`/api/cms/auth/callback?code=other-token&state=${state}`, { cookie: jar });
  assert.equal(stranger.status, 403);
});

await check('signing out clears the session, and only from our own page', async () => {
  const cookie = as('owner-token');
  const outside = await ask('/api/admin/signout', {
    method: 'POST',
    cookie,
    headers: { origin: 'https://jinhyuk.org' },
  });
  assert.equal(outside.status, 403);
  const inside = await ask('/api/admin/signout', { method: 'POST', cookie, headers: { origin: ORIGIN } });
  assert.equal(inside.status, 303);
  assert.ok(inside.headers['set-cookie'].some((line) => /^cms-gh-token=(deleted)?;/.test(line)));
});

await check('the CMS still answers on its own address', async () => {
  const cms = await ask('/cms', { host: 'jinhyuk-editor.vercel.app' });
  assert.equal(cms.status, 200);
  assert.match(cms.body, /Sign in to edit/);
  assert.equal(cms.headers['x-robots-tag'], undefined);
});

await check('health says which settings are missing, and connecting waits for them', async () => {
  const page = await ask('/admin/health/connection', { cookie: as('owner-token') });
  for (const name of ['WHOOP_CLIENT_ID', 'WHOOP_CLIENT_SECRET', 'DATABASE_URL']) assert.ok(page.body.includes(name));
  const login = await ask('/api/admin/whoop/login', { cookie: as('owner-token') });
  assert.equal(login.headers.location, '/admin/health/connection');
});

process.env.WHOOP_CLIENT_ID = 'client';
process.env.WHOOP_CLIENT_SECRET = 'client-secret';
process.env.DATABASE_URL = 'postgres://nobody:db-password@127.0.0.1:1/none';
await check('a database that is down is a sentence, not a crash or a password', async () => {
  for (const address of ['/admin/health', '/admin/health/connection', '/admin/health/days']) {
    const page = await ask(address, { cookie: as('owner-token') });
    assert.equal(page.status, 200);
    assert.match(page.body, /database could not be reached/);
    assert.doesNotMatch(page.body, /db-password/);
  }
});

if (process.env.TEST_DATABASE_URL === undefined) {
  console.log('  SKIPPED  connecting to WHOOP from start to finish: TEST_DATABASE_URL is not set');
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  await check('connecting to WHOOP, the step check and disconnecting, start to finish', async () => {
    const host = 'jinhyuk-editor.vercel.app';
    const session = as('owner-token');
    const login = await ask('/api/admin/whoop/login', { host, cookie: session });
    const away = new URL(login.headers.location);
    assert.equal(away.origin, 'https://api.prod.whoop.com');
    const redirect = `https://${host}/api/admin/whoop/callback`;
    assert.equal(away.searchParams.get('redirect_uri'), redirect);
    const [stateCookie] = login.headers['set-cookie'];
    assert.match(stateCookie, /HttpOnly/i);
    assert.match(stateCookie, /SameSite=Lax/i);
    const cookie = `${session}; ${stateCookie.split(';')[0]}`;
    const state = away.searchParams.get('state');

    whoop.state.codes.set('code', redirect);
    const callback = (query, jar = cookie) => ask(`/api/admin/whoop/callback?${query}`, { host, cookie: jar });
    assert.match((await callback('code=code&state=wrong')).headers.location, /whoop=expired$/);
    assert.match((await callback(`code=code&state=${state}`, session)).headers.location, /whoop=expired$/);
    assert.match((await callback(`error=access_denied&state=${state}`)).headers.location, /whoop=declined$/);
    assert.match((await callback(`code=code&state=${state}`)).headers.location, /whoop=connected$/);

    const health = await ask('/admin/health/connection?whoop=connected', { host, cookie: session });
    assert.match(health.body, /Import my history/);
    assert.doesNotMatch(health.body, /access-1|refresh-1|client-secret/);
    const odd = await ask('/admin/health/connection?whoop=constructor', { host, cookie: session });
    assert.doesNotMatch(odd.body, /admin-notice" role/);
    const steps = await ask('/admin/health/steps', { host, cookie: session });
    assert.match(steps.body, /earliest day with steps here is 2026-10-31/);

    assert.match((await ask('/admin/health', { host, cookie: session })).body, /not fully saved yet/);

    const headers = { origin: `https://${host}` };
    const post = (path) => ask(path, { host, cookie: session, method: 'POST', headers });
    assert.match((await post('/api/admin/health/sync')).headers.location, /whoop=synced$/);
    assert.match((await post('/api/admin/health/sync')).headers.location, /whoop=synced$/);
    const saved = await ask('/admin/health/connection', { host, cookie: session });
    assert.match(saved.body, /whole WHOOP history is saved/);
    assert.match(saved.body, /Workouts<\/th><td[^>]*>20</);
    const days = await ask('/admin/health/days?to=2026-12-29', { host, cookie: session });
    const [row] = days.body.match(/<tr[^>]*>(?:(?!<\/tr>)[\s\S])*2026-12-29[\s\S]*?<\/tr>/);
    const cells = [...row.matchAll(/<td[^>]*>([^<]*)</g)].map((match) => match[1]);
    assert.deepEqual(cells, ['5,001', '60%', '48', '55', '7:30', '90%', '11.0', '2,000', '–', '–']);

    // Worked out by hand from fake.mjs: seven days of 5,003 to 5,009 steps, and
    // strain of 13, 14, 10, 11, 12, 13 and 14.
    const read = async (address) => {
      const page = await ask(address, { host, cookie: session });
      assert.equal(page.status, 200);
      return page.body.replace(/<(style|script)[\s\S]*?<\/\1>|<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    };
    const week = await read('/admin/health?view=week&date=2026-12-23');
    for (const words of [
      'Dec 21 – Dec 27, 2026',
      'Steps 5,006 No change Recovery 60%',
      'Recovery 60%',
      'Asleep 7h 30m',
      'Strain 12.4',
    ]) {
      assert.ok(week.includes(words), `missing: ${words}`);
    }
    // The panel for one metric: 5,003 to 5,009 add up to 35,042.
    assert.match(week, /5,006 daily average .*Total 35,042 Days at 10K or more 0 of 7 Best day 5,009, Dec 21/);
    // Bars unless a chart's own cookie says lines, and only 'line' is understood.
    const chosen = async (cookie) => {
      const { body } = await ask('/admin/health', { host, cookie: `${session}; ${cookie}` });
      return [...body.matchAll(/<input[^>]*type="radio"[^>]*>/g)]
        .filter(([input]) => /\schecked/.test(input))
        .map(([input]) => `${/name="([^"]*)"/.exec(input)[1]}:${/value="([^"]*)"/.exec(input)[1]}`);
    };
    assert.deepEqual(await chosen('x=1'), ['chart-wide:bar', 'chart-grid:bar']);
    assert.deepEqual(await chosen('chart-wide=line'), ['chart-wide:line', 'chart-grid:bar']);
    assert.deepEqual(await chosen('chart-grid=line; chart-wide=junk'), ['chart-wide:bar', 'chart-grid:line']);
    assert.ok(week.indexOf('Steps and strain') < week.indexOf('Recovery Green'));

    // Sixteen saved days, so a longer view has real numbers and many gaps.
    for (const [view, title] of [
      ['2weeks', 'Dec 21, 2026 – Jan 3, 2027'],
      ['month', 'December 2026'],
      ['quarter', 'Q4 2026'],
      ['half', 'July – December 2026'],
      ['year', '2026 Choose dates'],
    ]) {
      const text = await read(`/admin/health?view=${view}&date=2026-12-23`);
      assert.ok(text.includes(title), `missing: ${title}`);
      assert.match(text, /Asleep 7h 30m/, view);
    }

    // Dec 21 to 24 by hand: steps of 5,009 to 5,006 make 5,007.5.
    const range = await read('/admin/health?from=2026-12-24&to=2026-12-21');
    assert.match(range, /Dec 21 – Dec 24, 2026/);
    assert.match(range, /compared with the 4 days before\. Steps 5,008/);
    for (const odd of ['from=2026-12-01', 'from=x&to=y', 'from=0001-01-01&to=9999-12-31', 'from=2026-12-24&to=2026-12-24']) {
      assert.match(await read(`/admin/health?${odd}`), /Steps/, odd);
    }

    const day = await read('/admin/health?view=day&date=2026-12-27');
    for (const words of ['Sunday, December 27, 2026', 'Steps 5,003', 'Deep 1h 30m 20%', 'Running, 17:00 1h 00m 8.0 strain 140 bpm average',
      'Consistency 80%', 'Awake in bed 30m', 'Zone 3 20m 33%']) {
      assert.ok(day.includes(words), `missing: ${words}`);
    }
    assert.match(day, /60% Yellow/);
    // Body measurements begin the day they are first read, so not on an earlier one.
    assert.doesNotMatch(day, /Weight/);
    assert.match(await read('/admin/health'), /Weight 75\.0 kg \(165\.3 lb\) Height 180 cm/);
    for (const odd of ['?view=decade', '?date=2026-02-30', '?view=day&date=9999-01-01', '?date=2020-01-01', '?date=%00']) {
      assert.match(await read(`/admin/health${odd}`), /Steps/, odd);
    }
    // Just imported, so opening it must not start another update.
    assert.doesNotMatch((await ask('/admin/health', { host, cookie: session })).body, /refresh[^"]*\.js/);
    const accept = { ...headers, accept: 'application/json' };
    const quiet = await ask('/api/admin/health/sync', { host, cookie: session, method: 'POST', headers: accept });
    assert.deepEqual(JSON.parse(quiet.body), { outcome: 'synced' });

    whoop.state.body = null; // WHOOP answers 404, and the update still counts
    const without = await ask('/api/admin/health/sync', { host, cookie: session, method: 'POST', headers: accept });
    assert.deepEqual(JSON.parse(without.body), { outcome: 'synced' });

    const off = await ask('/api/admin/whoop/disconnect', { host, cookie: session, method: 'POST', headers });
    assert.match(off.headers.location, /whoop=disconnected$/);
    assert.ok(whoop.state.revoked);
    const kept = await read('/admin/health?view=week&date=2026-12-23');
    assert.match(kept, /WHOOP is disconnected/);
    assert.match(kept, /5,006/);
    assert.match((await ask('/admin/health/connection', { host, cookie: session })).body, /Connect WHOOP/);
  });
}

server.close();

/* -- the public build ------------------------------------------------------- */

console.log('\nThe public build');
const out = mkdtempSync(path.join(tmpdir(), 'admin-public-'));
try {
  build(['--outDir', out], {});
  await check('jinhyuk.org has no admin page and no admin code', () => {
    const files = filesUnder(out);
    assert.ok(files.some((file) => file.endsWith('index.html')), 'the site did not build');
    for (const file of files) {
      assert.doesNotMatch(path.relative(out, file), /admin/i);
      if (!/\.(html|css|js|json|xml|txt)$/.test(file)) continue;
      assert.doesNotMatch(readFileSync(file, 'utf8'), /\/admin\b|admin\.jinhyuk|admin-main/, file);
    }
  });
} finally {
  rmSync(out, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
