/**
 * src/admin/whoop/verify.ts
 *
 *   node src/admin/whoop/verify.ts
 *   TEST_DATABASE_URL=postgres://... node src/admin/whoop/verify.ts
 *
 * Connecting to WHOOP and staying connected, against an invented WHOOP. With
 * TEST_DATABASE_URL the same cases also run on a real Postgres, which is the
 * only way to see the row lock work. That database's whoop_connection table is
 * DROPPED, so never point it at the real one.
 */

import assert from 'node:assert/strict';

import pg from 'pg';

import { WhoopError, accessToken, authorizeUrl, connect, disconnect, whoopGet } from './client.ts';
import { whoopConfig } from './config.ts';
import { fakeWhoop, invented } from './fake.mjs';
import { open, seal } from './seal.ts';
import { localDate, stepHistory, tally } from './steps.ts';
import { postgresStore } from './store.ts';
import type { Connection, ConnectionStore } from './store.ts';

const config = { clientId: 'client', clientSecret: 'client-secret', databaseUrl: 'unused' };
const REDIRECT = 'https://jinhyuk-editor.vercel.app/api/admin/whoop/callback';

let failed = 0;
let passed = 0;
async function check(name: string, run: () => void | Promise<void>): Promise<void> {
  try {
    await run();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${error instanceof Error ? error.message : String(error)}`);
  }
}

let whoop = fakeWhoop(config);
globalThis.fetch = async (input, init) => {
  const answer = await whoop.handle(input, init);
  assert.ok(answer, `unexpected request to ${String(input)}`);
  return answer;
};

function memoryStore(): ConnectionStore {
  let row: Connection | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  return {
    read: async () => row,
    save: async (next) => void (row = next),
    clear: async () => void (row = null),
    locked: (work) => {
      const run = queue.then(async () => {
        const { save, result } = await work(row);
        if (save !== null) row = save;
        return result;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}

const problem = (name: string) => (error: unknown) => error instanceof WhoopError && error.problem === name;

async function expire(store: ConnectionStore): Promise<void> {
  await store.save({ ...((await store.read()) as Connection), expiresAt: new Date(Date.now() - 1000) });
}

console.log('\nEncryption');
await check('a sealed token opens, and is not readable as stored', () => {
  const sealed = seal('key', 'access', 'token-value');
  assert.equal(open('key', 'access', sealed), 'token-value');
  assert.ok(!sealed.includes('token-value'));
  assert.notEqual(sealed, seal('key', 'access', 'token-value'));
});
await check('the wrong key, the wrong column or a changed byte opens nothing', () => {
  const sealed = seal('key', 'access', 'token-value');
  assert.equal(open('other', 'access', sealed), null);
  assert.equal(open('key', 'refresh', sealed), null);
  const [version, iv, tag, body] = sealed.split('.') as [string, string, string, string];
  const flipped = (body.startsWith('A') ? 'B' : 'A') + body.slice(1);
  assert.equal(open('key', 'access', [version, iv, tag, flipped].join('.')), null);
  // A tag cut short would be far easier to guess.
  const short = Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url');
  assert.equal(open('key', 'access', [version, iv, short, body].join('.')), null);
  assert.equal(open('key', 'access', 'nonsense'), null);
});

console.log('\nSettings');
await check('missing settings are named, never quoted', () => {
  for (const name of ['WHOOP_CLIENT_ID', 'WHOOP_CLIENT_SECRET', 'DATABASE_URL']) delete process.env[name];
  process.env.WHOOP_CLIENT_SECRET = 'very-secret';
  assert.deepEqual(whoopConfig(), { missing: ['WHOOP_CLIENT_ID', 'DATABASE_URL'] });
  delete process.env.WHOOP_CLIENT_SECRET;
});
await check('the sign-in address asks for lasting access', () => {
  const url = new URL(authorizeUrl(config, REDIRECT, 'state-value'));
  assert.equal(url.origin + url.pathname, 'https://api.prod.whoop.com/oauth/oauth2/auth');
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT);
  assert.equal(url.searchParams.get('state'), 'state-value');
  assert.match(url.searchParams.get('scope') ?? '', /^offline read:cycles /);
  assert.ok(!url.href.includes(config.clientSecret));
});

async function connectionCases(label: string, fresh: () => Promise<ConnectionStore>): Promise<void> {
  console.log(`\nThe connection, ${label}`);
  async function connected(): Promise<ConnectionStore> {
    whoop = fakeWhoop({ ...config, cycles: invented(3, 3) });
    const store = await fresh();
    whoop.state.codes.set('code', REDIRECT);
    await connect(config, store, 'code', REDIRECT);
    return store;
  }

  await check('connecting stores tokens nobody can read', async () => {
    const store = await connected();
    const row = (await store.read()) as Connection;
    assert.equal(row.status, 'ok');
    assert.ok(!JSON.stringify(row).includes('access-1') && !JSON.stringify(row).includes('refresh-1'));
    assert.equal(await accessToken(config, store), 'access-1');
  });
  await check('connecting again replaces the old connection', async () => {
    const store = await connected();
    whoop.state.codes.set('again', REDIRECT);
    await connect(config, store, 'again', REDIRECT);
    assert.equal(await accessToken(config, store), 'access-2');
  });
  await check('a bad code, or no lasting access, stores nothing', async () => {
    whoop = fakeWhoop(config);
    const store = await fresh();
    await assert.rejects(connect(config, store, 'invented', REDIRECT), problem('refused'));
    whoop.state.withoutRefreshToken = true;
    whoop.state.codes.set('code', REDIRECT);
    await assert.rejects(connect(config, store, 'code', REDIRECT), problem('no-refresh-token'));
    assert.equal(await store.read(), null);
    await assert.rejects(accessToken(config, store), problem('not-connected'));
  });
  await check('ten requests with a dead token make one refresh', async () => {
    const store = await connected();
    await expire(store);
    const tokens = await Promise.all(Array.from({ length: 10 }, () => accessToken(config, store)));
    assert.deepEqual(new Set(tokens), new Set(['access-2']));
    assert.equal(whoop.state.refreshes, 1);
    await expire(store);
    assert.equal(await accessToken(config, store), 'access-3', 'the NEW refresh token was kept');
  });
  await check('a token WHOOP turns down early is replaced, once', async () => {
    const store = await connected();
    whoop.state.access = 'something-else';
    await whoopGet(config, store, '/v2/cycle');
    assert.equal(whoop.state.refreshes, 1);
  });
  await check('an outage during a refresh does not lose the connection', async () => {
    const store = await connected();
    await expire(store);
    for (const mode of ['down', 500, 429]) {
      whoop.state.mode = mode;
      await assert.rejects(accessToken(config, store), problem('unavailable'));
    }
    whoop.state.mode = 'up';
    assert.equal(await accessToken(config, store), 'access-2');
  });
  await check('a refused refresh asks for a person, and stops asking WHOOP', async () => {
    const store = await connected();
    await expire(store);
    whoop.state.refresh = 'replaced-elsewhere';
    await assert.rejects(accessToken(config, store), problem('reconnect'));
    assert.equal((await store.read())?.status, 'broken');
    whoop.state.mode = 'down';
    await assert.rejects(accessToken(config, store), problem('reconnect'));
  });
  await check('a new client secret means reconnecting, not a crash', async () => {
    const store = await connected();
    await assert.rejects(accessToken({ ...config, clientSecret: 'new' }, store), problem('reconnect'));
  });
  await check('disconnecting removes both halves, and says so when it cannot', async () => {
    let store = await connected();
    assert.equal(await disconnect(config, store), true);
    assert.ok(whoop.state.revoked);
    assert.equal(await store.read(), null);
    store = await connected();
    whoop.state.mode = 'down';
    assert.equal(await disconnect(config, store), false);
    assert.equal(await store.read(), null);
  });
  await check('an error never repeats what WHOOP sent', async () => {
    const store = await connected();
    for (const [mode, name] of [[500, 'unavailable'], [429, 'rate-limited'], [403, 'refused']] as const) {
      whoop.state.mode = mode;
      await assert.rejects(whoopGet(config, store, '/v2/cycle'), (error: Error) => {
        assert.ok(!error.message.includes('LEAK'));
        return problem(name)(error);
      });
    }
  });
}

await connectionCases('in memory', async () => memoryStore());

const testDatabase = process.env.TEST_DATABASE_URL;
if (testDatabase === undefined) {
  console.log('\nThe connection, in Postgres: SKIPPED, TEST_DATABASE_URL is not set');
} else {
  const admin = new pg.Client(testDatabase);
  await admin.connect();
  const stores: Array<{ end(): Promise<void> }> = [];
  await connectionCases('in Postgres', async () => {
    await admin.query('drop table if exists whoop_connection');
    const store = postgresStore(testDatabase);
    stores.push(store);
    return store;
  });
  await check('two servers refreshing at once still make one refresh', async () => {
    const [a, b] = [postgresStore(testDatabase), postgresStore(testDatabase)];
    stores.push(a, b);
    whoop = fakeWhoop(config);
    whoop.state.codes.set('code', REDIRECT);
    await connect(config, a, 'code', REDIRECT);
    await expire(a);
    const tokens = await Promise.all([accessToken(config, a), accessToken(config, b)]);
    assert.deepEqual(tokens, ['access-2', 'access-2']);
    assert.equal(whoop.state.refreshes, 1);
  });
  for (const store of stores) await store.end();
  await admin.end();
}

console.log('\nStep history');
await check('a day is the local day, across midnight and odd offsets', () => {
  assert.equal(localDate('2026-12-01T05:00:00.000Z', '-08:00'), '2026-11-30');
  assert.equal(localDate('2026-12-31T20:00:00.000Z', '+05:30'), '2027-01-01');
  assert.equal(localDate('2026-12-01T05:00:00.000Z', 'Z'), '2026-12-01');
});
await check('zero steps count as steps, null and absent do not', () => {
  const at = (day: string, step_count?: number | null) => ({
    start: `2026-10-${day}T12:00:00Z`,
    timezone_offset: 'Z',
    step_count,
  });
  assert.deepEqual(tally([at('09', 10), at('08', 0), at('07', null), at('06')]), {
    months: [{ month: '2026-10', cycles: 4, withSteps: 2 }],
    firstWithSteps: '2026-10-08',
  });
});
await check('every page is read, and a stop says where to go on', async () => {
  whoop = fakeWhoop({ ...config, cycles: invented(60, 40) });
  const store = memoryStore();
  whoop.state.codes.set('code', REDIRECT);
  await connect(config, store, 'code', REDIRECT);
  const total = (h: { months: Array<{ cycles: number }> }) => h.months.reduce((n, m) => n + m.cycles, 0);

  const all = await stepHistory(config, store);
  assert.equal(total(all), 60);
  assert.equal(all.firstWithSteps, '2026-11-20');
  assert.equal(all.continueBefore, null);
  assert.deepEqual(whoop.state.lastPages, [null, '25', '50']);

  const part = await stepHistory(config, store, { maxPages: 1 });
  assert.equal(total(part), 25);
  const rest = await stepHistory(config, store, { before: part.continueBefore ?? undefined });
  assert.equal(total(part) + total(rest), 60, 'nothing lost or counted twice');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
