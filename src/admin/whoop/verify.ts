/**
 * src/admin/whoop/verify.ts
 *
 *   node src/admin/whoop/verify.ts
 *   TEST_DATABASE_URL=postgres://... node src/admin/whoop/verify.ts
 *
 * Connecting to WHOOP and staying connected, against an invented WHOOP. With
 * TEST_DATABASE_URL the same cases also run on a real Postgres, which is the
 * only way to see the row lock work. That database's whoop_* tables are
 * DROPPED, so never point it at the real one.
 */

import assert from 'node:assert/strict';

import pg from 'pg';

import { WhoopError, accessToken, authorizeUrl, connect, disconnect, whoopGet } from './client.ts';
import { whoopConfig } from './config.ts';
import { addDays, localDate, toDays } from './days.ts';
import type { HealthDay, RawCycle, RawSleep, Workout } from './days.ts';
import { bodyDuring, postgresBody, toBody } from './body.ts';
import { openPool } from './db.ts';
import { fakeWhoop, invented, inventedHistory } from './fake.mjs';
import { VIEWS, customPeriod, daysBetween, isDate, monday, periodOf, slotSize, slotsOf, stepOf } from './period.ts';
import { postgresRecords } from './records.ts';
import type { Kind, RecordStore, Saved, SyncState } from './records.ts';
import { open, seal } from './seal.ts';
import { stepHistory, tally } from './steps.ts';
import { postgresStore } from './store.ts';
import type { Connection, ConnectionStore } from './store.ts';
import { METRICS, average, basis, bucketOf, climb, distance, figure, height, hoursMinutes, peak, reached, recoveryBand, ticks, weight } from './summary.ts';
import { sync, syncBody } from './sync.ts';
import { totalsOf, workoutChange } from './workouts.ts';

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

function memoryRecords(): RecordStore {
  const rows = new Map<string, Saved & { kind: Kind }>();
  const states: Partial<Record<Kind, SyncState>> = {};
  const all = (kind: Kind) => [...rows.values()].filter((row) => row.kind === kind);
  const save = async (kind: Kind, records: readonly Saved[], state: SyncState) => {
    for (const record of records) rows.set(`${kind}:${record.id}`, { ...record, kind });
    states[kind] = state;
  };
  return {
    syncStates: async () => ({ ...states }),
    save,
    replace: async (kind, since, records, state) => {
      const recent = (row: Saved) => Date.parse(row.at) >= since.getTime();
      const cycles = new Set(all('cycle').filter(recent).map((row) => row.id));
      for (const row of all(kind)) {
        if (kind === 'recovery' ? cycles.has(row.id) : recent(row)) rows.delete(`${kind}:${row.id}`);
      }
      await save(kind, records, state);
    },
    between: async (kind, from, to) =>
      all(kind)
        .filter((row) => Date.parse(row.at) >= from.getTime() && Date.parse(row.at) < to.getTime())
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
        .map((row) => row.raw),
    recoveriesFor: async (ids) => ids.flatMap((id) => rows.get(`recovery:${id}`)?.raw ?? []),
    earliest: async () => all('cycle').sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0]?.raw ?? null,
    counts: async () => ({
      cycle: all('cycle').length,
      recovery: all('recovery').length,
      sleep: all('sleep').length,
      workout: all('workout').length,
    }),
  };
}

async function syncCases(label: string, fresh: () => Promise<RecordStore>): Promise<void> {
  console.log(`\nThe import, ${label}`);
  const now = new Date('2026-12-31T00:00:00Z');
  const FULL = { cycle: 90, recovery: 90, sleep: 90, workout: 30 };
  async function begin() {
    whoop = fakeWhoop({ ...config, ...inventedHistory(90) });
    const connection = memoryStore();
    whoop.state.codes.set('code', REDIRECT);
    await connect(config, connection, 'code', REDIRECT);
    return { connection, records: await fresh() };
  }
  const list = (path: string) => whoop.state.data[path] as Array<Record<string, any>>;

  await check('everything is copied, exactly as it was sent', async () => {
    const { connection, records } = await begin();
    assert.deepEqual(await sync(config, connection, records, { now }), { finished: true });
    assert.deepEqual(await records.counts(), FULL);
    const [first] = await records.between('cycle', new Date('2026-12-28T00:00:00Z'), new Date('2026-12-29T00:00:00Z'));
    assert.deepEqual(first, list('/v2/cycle').find((cycle) => cycle.id === (first as RawCycle).id));
  });
  await check('an import cut short carries on, without rereading', async () => {
    const { connection, records } = await begin();
    whoop.state.pagesLeft = 6;
    await assert.rejects(sync(config, connection, records, { now }), problem('rate-limited'));
    assert.deepEqual(await records.counts(), { cycle: 90, recovery: 50, sleep: 0, workout: 0 });
    whoop.state.pagesLeft = Infinity;
    whoop.state.lastPages.length = 0;
    await sync(config, connection, records, { now });
    assert.equal(whoop.state.lastPages[0], 'a-50');
    assert.deepEqual(await records.counts(), FULL);
  });
  await check('running out of time says so', async () => {
    const { connection, records } = await begin();
    assert.deepEqual(await sync(config, connection, records, { now, budgetMs: 0 }), { finished: false });
  });
  await check('a page token WHOOP has forgotten starts that kind over', async () => {
    const { connection, records } = await begin();
    whoop.state.pagesLeft = 2;
    await assert.rejects(sync(config, connection, records, { now }), problem('rate-limited'));
    whoop.state.pagesLeft = Infinity;
    whoop.state.tokenEpoch = 'b';
    await sync(config, connection, records, { now });
    assert.deepEqual(await records.counts(), FULL);
  });
  await check('an update adds, corrects and removes, and running it again changes nothing', async () => {
    const { connection, records } = await begin();
    await sync(config, connection, records, { now });
    const cycles = list('/v2/cycle');
    (cycles[1] as any).step_count = 12345;
    const gone = (cycles.splice(5, 1)[0] as any).id;
    const sleeps = list('/v2/activity/sleep');
    sleeps.push({ ...sleeps[0], id: 'nap', nap: true, start: '2026-12-30T22:00:00Z', end: '2026-12-30T22:30:00Z' });
    list('/v2/recovery').splice(3, 1);
    for (let run = 0; run < 2; run += 1) {
      await sync(config, connection, records, { now });
      assert.deepEqual(await records.counts(), { cycle: 89, recovery: 89, sleep: 91, workout: 30 });
    }
    const saved = (await records.between('cycle', new Date(0), now)) as RawCycle[];
    assert.ok(saved.some((cycle) => cycle.step_count === 12345));
    assert.ok(!saved.some((cycle) => cycle.id === gone));
  });
  await check('an update that breaks off removes nothing', async () => {
    const { connection, records } = await begin();
    await sync(config, connection, records, { now });
    whoop.state.pagesLeft = 1; // the window needs two pages
    await assert.rejects(sync(config, connection, records, { now }), problem('rate-limited'));
    assert.deepEqual(await records.counts(), FULL);
  });
  await check('after months away, the gap is filled', async () => {
    const { connection, records } = await begin();
    const cycles = list('/v2/cycle');
    const later = cycles.splice(0, 70);
    await sync(config, connection, records, { now: new Date('2026-10-21T00:00:00Z') });
    assert.equal((await records.counts()).cycle, 20);
    cycles.push(...later);
    await sync(config, connection, records, { now });
    assert.equal((await records.counts()).cycle, 90);
  });
}

await connectionCases('in memory', async () => memoryStore());
await syncCases('in memory', async () => memoryRecords());

const testDatabase = process.env.TEST_DATABASE_URL;
if (testDatabase === undefined) {
  console.log('\nThe connection, in Postgres: SKIPPED, TEST_DATABASE_URL is not set');
} else {
  const admin = new pg.Client(testDatabase);
  await admin.connect();
  const stores: Array<{ end(): Promise<void> }> = [];
  await connectionCases('in Postgres', async () => {
    await admin.query('drop table if exists whoop_connection');
    const pool = openPool(testDatabase);
    stores.push(pool);
    return postgresStore(pool);
  });
  await check('body measurements are written down only when they change', async () => {
    await admin.query('drop table if exists whoop_body');
    const pool = openPool(testDatabase);
    stores.push(pool);
    const store = postgresBody(pool);
    const body = { heightM: 1.8, weightKg: 75, highestHr: null };
    assert.deepEqual(await store.all(), []);
    await store.save('2026-12-01', body);
    await store.save('2026-12-02', body);
    await store.save('2026-12-03', { ...body, weightKg: 74 });
    await store.save('2026-12-03', { ...body, weightKg: 73.5 });
    assert.deepEqual(
      (await store.all()).map(({ date, weightKg }) => [date, weightKg]),
      [['2026-12-01', 75], ['2026-12-03', 73.5]],
    );
  });
  await syncCases('in Postgres', async () => {
    await admin.query('drop table if exists whoop_record, whoop_sync');
    const pool = openPool(testDatabase);
    stores.push(pool);
    return postgresRecords(pool);
  });
  await check('two servers refreshing at once still make one refresh', async () => {
    const pools = [openPool(testDatabase), openPool(testDatabase)] as const;
    stores.push(...pools);
    const [a, b] = [postgresStore(pools[0]), postgresStore(pools[1])];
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

console.log('\nDays');
{
  const cycle = (id: number, start: string, end: string | null, more: Partial<RawCycle> = {}): RawCycle => ({
    id,
    start,
    end,
    timezone_offset: '-08:00',
    score_state: 'SCORED',
    score: { strain: 10, kilojoule: 4184, average_heart_rate: 70, max_heart_rate: 150 },
    step_count: 1000,
    ...more,
  });
  const HOUR = 3_600_000;
  const night = (cycle_id: number, start: string, end: string, more: Partial<RawSleep> = {}): RawSleep => ({
    id: `s${cycle_id}-${start}`,
    cycle_id,
    start,
    end,
    timezone_offset: '-08:00',
    nap: false,
    score_state: 'SCORED',
    score: {
      stage_summary: {
        total_light_sleep_time_milli: 4 * HOUR,
        total_slow_wave_sleep_time_milli: HOUR,
        total_rem_sleep_time_milli: 2 * HOUR,
      },
      sleep_performance_percentage: 80,
    },
    ...more,
  });
  const days = (input: Partial<Parameters<typeof toDays>[0]>) =>
    toDays({ cycles: [], recoveries: [], sleeps: [], workouts: [], ...input });

  await check('a cycle that began at 11 pm Monday is Tuesday', () => {
    const cycles = [cycle(1, '2026-12-01T07:00:00Z', '2026-12-02T07:00:00Z')];
    const sleeps = [night(1, '2026-12-01T07:00:00Z', '2026-12-01T15:00:00Z')];
    assert.equal(days({ cycles, sleeps })[0]?.date, '2026-12-01');
    assert.equal(days({ cycles })[0]?.date, '2026-12-01', 'and without a sleep too');
  });
  await check('going to bed after midnight is still the day you wake', () => {
    const cycles = [cycle(1, '2026-12-01T10:00:00Z', null)];
    const sleeps = [night(1, '2026-12-01T10:00:00Z', '2026-12-01T18:00:00Z')];
    assert.equal(days({ cycles, sleeps })[0]?.date, '2026-12-01');
    assert.equal(days({ cycles })[0]?.date, '2026-12-01');
  });
  await check('a night on a plane uses the offset it woke in', () => {
    const cycles = [cycle(1, '2026-12-01T10:00:00Z', null)];
    const sleeps = [night(1, '2026-12-01T10:00:00Z', '2026-12-01T18:00:00Z', { timezone_offset: '+09:00' })];
    assert.equal(days({ cycles, sleeps })[0]?.date, '2026-12-02');
  });
  await check('a nap is counted, and never taken for the night', () => {
    const cycles = [cycle(1, '2026-12-01T07:00:00Z', null)];
    const sleeps = [
      night(1, '2026-12-01T07:00:00Z', '2026-12-01T09:00:00Z'),
      night(1, '2026-12-01T20:00:00Z', '2026-12-02T02:00:00Z', { nap: true }),
    ];
    const [day] = days({ cycles, sleeps });
    assert.equal(day?.naps, 1);
    assert.equal(day?.date, '2026-12-01');
    assert.equal(day?.asleepMs, 7 * HOUR);
  });
  await check('a workout belongs to the cycle it started in', () => {
    const cycles = [
      cycle(1, '2026-12-01T07:00:00Z', '2026-12-02T07:00:00Z'),
      cycle(2, '2026-12-02T07:00:00Z', null),
    ];
    const workout = { id: 'w', start: '2026-12-02T06:30:00Z', end: '2026-12-02T07:30:00Z', timezone_offset: '-08:00' };
    const result = days({ cycles, workouts: [{ ...workout, sport_name: 'running' }] });
    assert.deepEqual(result.map((day) => day.workouts.map(({ sport, start }) => [sport, start])), [[['running', '22:30']], []]);
    assert.deepEqual(result.map((day) => day.partial), [false, true]);
  });
  await check('two cycles on one day add steps and keep the better night', () => {
    const cycles = [
      cycle(1, '2026-12-01T09:00:00Z', '2026-12-01T15:00:00Z', { step_count: 300 }),
      cycle(2, '2026-12-01T15:00:00Z', '2026-12-02T07:00:00Z', {
        step_count: 700,
        score: { strain: 14, kilojoule: 4184, average_heart_rate: 70, max_heart_rate: 150 },
      }),
    ];
    const short = { stage_summary: { total_light_sleep_time_milli: HOUR, total_slow_wave_sleep_time_milli: 0, total_rem_sleep_time_milli: 0 } };
    const sleeps = [
      night(1, '2026-12-01T09:00:00Z', '2026-12-01T14:00:00Z'),
      night(2, '2026-12-01T17:00:00Z', '2026-12-01T18:00:00Z', { score: short }),
    ];
    const score = { user_calibrating: false, resting_heart_rate: 50, hrv_rmssd_milli: 40 };
    const recoveries = [
      { cycle_id: 1, score_state: 'SCORED', score: { ...score, recovery_score: 71 } },
      { cycle_id: 2, score_state: 'SCORED', score: { ...score, recovery_score: 22 } },
    ];
    const result = days({ cycles, sleeps, recoveries });
    assert.equal(result.length, 1);
    const [day] = result;
    assert.deepEqual([day?.steps, day?.kcal, day?.strain, day?.recovery], [1000, 2000, 14, 71]);
  });
  await check('missing, pending and unscorable stay empty, and zero stays zero', () => {
    const cycles = [
      cycle(1, '2026-12-01T10:00:00Z', '2026-12-02T10:00:00Z', { step_count: null, score_state: 'PENDING_SCORE' }),
      cycle(2, '2026-12-02T10:00:00Z', null, { step_count: 0, score_state: 'UNSCORABLE', score: null }),
    ];
    const [one, two] = days({ cycles });
    assert.deepEqual([one?.steps, one?.strain, one?.kcal, one?.recovery, one?.asleepMs], [null, null, null, null, null]);
    assert.equal(two?.steps, 0);
  });
  await check('dates move across a leap day and a clock change', () => {
    assert.equal(addDays('2028-02-28', 1), '2028-02-29');
    assert.equal(addDays('2026-03-08', 1), '2026-03-09');
    assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  });
}

await check('WHOOP’s sleep, heart rate, nap and workout details reach the day', () => {
  const { cycles, recoveries, sleeps, workouts } = inventedHistory(1);
  const night = sleeps[0] as RawSleep;
  const nap = { ...night, id: 'nap', nap: true };
  const [only] = toDays({ cycles, recoveries, sleeps: [night, nap], workouts } as unknown as Parameters<typeof toDays>[0]);
  const HOUR = 3_600_000;
  assert.deepEqual(
    [only?.awakeMs, only?.disturbances, only?.sleepConsistency, only?.sleepEfficiency, only?.debtMs],
    [0.5 * HOUR, 9, 80, 93.75, null],
  );
  assert.deepEqual([only?.averageHr, only?.highestHr, only?.naps, only?.napMs], [70, 150, 1, 7.5 * HOUR]);
  const { kcal, ...rest } = only?.workouts[0] as Workout;
  assert.equal(kcal, 500);
  assert.deepEqual(rest, {
    sport: 'running', start: '17:00', minutes: 60, strain: 8, averageHr: 140, highestHr: 171,
    distanceM: 8000, climbM: 50, zonesMs: [0, 600_000, 900_000, 1_200_000, 600_000, 300_000],
  });
  const unscored = toDays({ cycles, recoveries, sleeps, workouts: [{ ...workouts[0], score_state: 'PENDING_SCORE' }] } as unknown as Parameters<typeof toDays>[0]);
  assert.deepEqual([unscored[0]?.workouts[0]?.zonesMs, unscored[0]?.workouts[0]?.kcal], [null, null]);
});

console.log('\nPeriods');
await check('a week is Monday to Sunday, across a year end and a leap day', () => {
  assert.equal(monday('2026-12-28'), '2026-12-28');
  assert.equal(monday('2027-01-03'), '2026-12-28');
  const week = periodOf('week', '2027-01-01', '2027-06-01');
  assert.deepEqual([week.from, week.to, week.previous, week.next], ['2026-12-28', '2027-01-03', '2026-12-21', '2027-01-04']);
  assert.equal(week.title, 'Dec 28, 2026 – Jan 3, 2027');
  assert.equal(periodOf('week', '2028-02-29', '2028-06-01').from, '2028-02-28');
});
await check('nothing leads into the future', () => {
  assert.equal(periodOf('day', '2026-12-31', '2026-12-31').next, null);
  assert.equal(periodOf('week', '2026-12-31', '2026-12-31').next, null);
  assert.equal(periodOf('day', '2027-05-05', '2026-12-31').from, '2026-12-31');
});
await check('only real dates are dates', () => {
  assert.ok(isDate('2028-02-29'));
  for (const value of [null, '', '2026-02-30', '2027-02-29', '2026-13-01', '2026-1-1', 'today']) assert.ok(!isDate(value));
});

await check('the longer periods start and end where the calendar says', () => {
  const of = (view: Parameters<typeof periodOf>[0], date: string) => {
    const { from, to, title, against, next } = periodOf(view, date, '2030-01-01');
    return [from, to, title, against.from, against.to, next];
  };
  assert.deepEqual(of('2weeks', '2026-01-05'), ['2026-01-05', '2026-01-18', 'Jan 5 – Jan 18, 2026', '2025-12-22', '2026-01-04', '2026-01-19']);
  assert.deepEqual(of('2weeks', '2026-01-04').slice(0, 2), ['2025-12-22', '2026-01-04']);
  assert.deepEqual(of('month', '2028-02-29'), ['2028-02-01', '2028-02-29', 'February 2028', '2028-01-01', '2028-01-31', '2028-03-01']);
  assert.deepEqual(of('quarter', '2027-01-15'), ['2027-01-01', '2027-03-31', 'Q1 2027', '2026-10-01', '2026-12-31', '2027-04-01']);
  assert.deepEqual(of('half', '2026-12-31'), ['2026-07-01', '2026-12-31', 'July – December 2026', '2026-01-01', '2026-06-30', '2027-01-01']);
  assert.deepEqual(of('year', '2028-07-04'), ['2028-01-01', '2028-12-31', '2028', '2027-01-01', '2027-12-31', '2029-01-01']);
});
await check('every day is in exactly one period and one bar, for three years', () => {
  for (const view of VIEWS) {
    let expected = periodOf(view, '2026-01-01', '2030-01-01').from;
    while (expected < '2029-01-01') {
      const period = periodOf(view, expected, '2030-01-01');
      assert.equal(period.from, expected, view);
      assert.equal(periodOf(view, period.to, '2030-01-01').from, expected, view);
      assert.equal(periodOf(view, period.previous, '2030-01-01').next, period.from, view);
      for (const slot of slotsOf(period)) {
        assert.equal(slot.from, expected, view);
        assert.ok(slot.to >= slot.from && slot.to <= period.to, view);
        expected = periodOf('day', slot.to, '2030-01-01').next as string;
      }
      assert.equal(expected, period.next, view);
    }
  }
});
await check('weeks are clipped to the quarter, and a year is twelve months', () => {
  const quarter = slotsOf(periodOf('quarter', '2026-10-01', '2030-01-01'));
  assert.deepEqual([quarter[0]?.from, quarter[0]?.to, quarter[1]?.from], ['2026-10-01', '2026-10-04', '2026-10-05']);
  assert.equal(quarter.at(-1)?.to, '2026-12-31');
  assert.deepEqual(quarter.map(({ label }) => label).filter(Boolean), ['Oct', 'Nov', 'Dec']);
  assert.equal(slotsOf(periodOf('year', '2026-10-01', '2030-01-01')).length, 12);
});

{
  const FIRST = '2025-08-14';
  const TODAY = '2027-01-05';
  const custom = (a: string, b: string) => customPeriod(a, b, FIRST, TODAY);
  await check('a picked range works in either order and stays between the first day and today', () => {
    const range = custom('2026-12-20', '2026-12-01');
    assert.deepEqual([range.from, range.to, range.title], ['2026-12-01', '2026-12-20', 'Dec 1 – Dec 20, 2026']);
    assert.deepEqual(range.against, { from: '2026-11-11', to: '2026-11-30', name: 'the 20 days before' });
    assert.deepEqual([custom('0001-01-01', '9999-12-31').from, custom('0001-01-01', '9999-12-31').to], [FIRST, TODAY]);
    assert.equal(custom('2026-12-20', '2026-12-20').view, 'day');
    assert.equal(custom('2020-01-01', '2020-02-01').from, FIRST);
  });
  await check('its arrows move by its own length, and stop at both ends', () => {
    const range = custom('2026-12-01', '2026-12-20');
    assert.deepEqual(stepOf(range, -1, FIRST, TODAY), { from: '2026-11-11', to: '2026-11-30' });
    assert.deepEqual(stepOf(range, 1, FIRST, TODAY), { from: '2026-12-17', to: TODAY }); // still 20 days
    assert.equal(stepOf(custom('2026-12-20', TODAY), 1, FIRST, TODAY), null);
    assert.deepEqual(stepOf(custom('2025-08-20', '2025-08-29'), -1, FIRST, TODAY), { from: FIRST, to: '2025-08-23' });
    assert.equal(stepOf(custom(FIRST, '2025-08-29'), -1, FIRST, TODAY), null);
  });
  await check('its bars are days, weeks or months by length, and cover it once', () => {
    for (const [to, size] of [['2026-01-31', 'day'], ['2026-02-01', 'week'], ['2026-07-03', 'week'], ['2026-07-04', 'month']] as const) {
      assert.equal(slotSize(custom('2026-01-01', to)), size, to);
    }
    for (const [a, b] of [['2026-02-10', '2026-03-05'], ['2026-02-10', '2026-06-17'], [FIRST, TODAY]] as const) {
      const slots = slotsOf(custom(a, b));
      assert.equal(slots[0]?.from, a);
      assert.equal(slots.at(-1)?.to, b);
      assert.ok(slots.slice(1).every((slot, index) => slot.from === addDays(slots[index]?.to as string, 1)));
    }
    const months = slotsOf(custom(FIRST, TODAY));
    assert.deepEqual([months[0]?.title, months[1]?.title, months.map(({ label }) => label).filter(Boolean)], ['Aug 14 – Aug 31, 2025', 'September 2025', ['2026', '2027']]);
  });
}

console.log('\nFigures');
{
  const blank: HealthDay = {
    date: '', steps: null, strain: null, kcal: null, naps: 0, workouts: [], partial: false,
    recovery: null, calibrating: false, hrvMs: null, restingHr: null, spo2: null, skinTempC: null,
    asleepMs: null, deepMs: null, remMs: null, lightMs: null, neededMs: null, sleepPerformance: null, respiratoryRate: null,
    debtMs: null, awakeMs: null, disturbances: null, sleepConsistency: null, sleepEfficiency: null,
    averageHr: null, highestHr: null, napMs: 0,
  };
  const workout = (sport: string, minutes: number, more: Partial<Workout> = {}): Workout => ({
    sport, start: '07:00', minutes, strain: null, averageHr: null, highestHr: null,
    kcal: null, distanceM: null, climbM: null, zonesMs: null, ...more,
  });
  const day = (date: string, more: Partial<HealthDay>): HealthDay => ({ ...blank, date, ...more });
  const WEDNESDAY = '2026-12-30';
  const week = periodOf('week', WEDNESDAY, WEDNESDAY);
  // This week so far, then last week with a huge Wednesday to Sunday.
  const days = [
    day('2026-12-28', { steps: 9000, recovery: 50 }),
    day('2026-12-29', { steps: 11000, recovery: 60 }),
    day(WEDNESDAY, { steps: 100, recovery: 70, partial: true }),
    day('2026-12-21', { steps: 7000, recovery: 40 }),
    day('2026-12-22', { steps: 9000, recovery: 40 }),
    ...['23', '24', '25', '26', '27'].map((d) => day(`2026-12-${d}`, { steps: 50000, recovery: 100 })),
  ];

  await check('steps leave today out, and compare with the same days of last week', () => {
    assert.deepEqual(figure(METRICS.steps, week, days, WEDNESDAY), {
      value: '10,000', // (9,000 + 11,000) / 2
      coverage: null,
      change: '+25%', // against (7,000 + 9,000) / 2
      soFar: false,
    });
  });
  await check('recovery is final by morning, so today counts', () => {
    const { value, coverage, change } = figure(METRICS.recovery, week, days, WEDNESDAY);
    assert.equal(value, '60%');
    assert.equal(coverage, null);
    assert.equal(change, 'No change'); // (40 + 40 + 100) / 3
  });
  await check('the page says what it compares with', () => {
    assert.equal(basis(week, WEDNESDAY), 'Daily averages, compared with the same days of the week before.');
    assert.equal(basis(periodOf('week', '2026-12-21', WEDNESDAY), WEDNESDAY), 'Daily averages, compared with the week before.');
  });
  await check('a finished week is compared with a whole week', () => {
    const last = periodOf('week', '2026-12-21', WEDNESDAY);
    const { value, coverage, change } = figure(METRICS.steps, last, days, WEDNESDAY);
    assert.deepEqual([value, coverage, change], ['38,000', null, null]);
  });
  await check('on Monday there is no step average yet', () => {
    const monday28 = periodOf('week', '2026-12-28', '2026-12-28');
    const only = [day('2026-12-28', { steps: 40, partial: true })];
    assert.equal(figure(METRICS.steps, monday28, only, '2026-12-28').value, null);
  });
  await check('missing days are left out of an average and shown in its coverage', () => {
    const some = [day('2026-12-21', { steps: 0 }), day('2026-12-22', { steps: 100 }), day('2026-12-23', {})];
    assert.deepEqual(average(METRICS.steps, some, '2026-12-21', '2026-12-27'), { value: 50, days: 2, of: 7 });
  });
  await check('a recovery from calibration is not averaged', () => {
    const some = [day('2026-12-21', { recovery: 10, calibrating: true }), day('2026-12-22', { recovery: 80 })];
    assert.equal(average(METRICS.recovery, some, '2026-12-21', '2026-12-27').value, 80);
  });
  await check('a day compares with the 30 before it, but not while it runs', () => {
    const today = periodOf('day', WEDNESDAY, WEDNESDAY);
    const steps = figure(METRICS.steps, today, days, WEDNESDAY);
    assert.deepEqual([steps.value, steps.change, steps.soFar], ['100', null, true]);
    const two = [day('2026-12-28', { asleepMs: 7 * 3_600_000 }), day('2026-12-29', { asleepMs: 6.5 * 3_600_000 })];
    const asleep = figure(METRICS.asleep, periodOf('day', '2026-12-29', WEDNESDAY), two, WEDNESDAY);
    assert.deepEqual([asleep.value, asleep.change], ['6h 30m', '−30m']);
  });
  const run = (from: string, count: number, steps: number) =>
    Array.from({ length: count }, (_, index) =>
      day(new Date(Date.parse(from) + index * 86_400_000).toISOString().slice(0, 10), { steps, recovery: steps / 100 }));
  await check('months of different lengths compare whole with whole', () => {
    // February's 28 days against all 31 of January, whose last three are huge.
    const all = [...run('2026-01-01', 28, 1000), ...run('2026-01-29', 3, 32_000), ...run('2026-02-01', 28, 4000)];
    const { coverage, change } = figure(METRICS.steps, periodOf('month', '2026-02-10', '2026-06-01'), all, '2026-06-01');
    assert.deepEqual([coverage, change], [null, 'No change']); // (28,000 + 96,000) / 31 = 4,000
    // On March 31, 30 days are over. February never had that many, so all of it counts.
    const march = [...run('2026-02-01', 28, 2000), ...run('2026-03-01', 30, 3000)];
    assert.equal(figure(METRICS.steps, periodOf('month', '2026-03-31', '2026-03-31'), march, '2026-03-31').change, '+50%');
  });
  await check('no comparison with a period that is mostly missing', () => {
    const all = [...run('2025-08-14', 140, 5000), ...run('2026-01-01', 365, 6000)];
    const year = periodOf('year', '2026-05-05', '2027-02-01');
    assert.deepEqual(figure(METRICS.steps, year, all, '2027-02-01'), {
      value: '6,000', coverage: null, change: null, soFar: false,
    });
    assert.match(basis(year, '2027-02-01', false), /^Daily averages\. Not enough is saved from the year before/);
  });
  await check('the peak is the best month that is over and mostly saved', () => {
    const slots = slotsOf(periodOf('year', '2026-06-01', '2026-04-10'));
    const fill = (month: string, count: number, steps: number) =>
      Array.from({ length: count }, (_, index) => day(addDays(`2026-${month}-01`, index), { steps, asleepMs: steps * 3600 }));
    const all = [...fill('01', 31, 5000), ...fill('02', 28, 7000), ...fill('03', 10, 9000), ...fill('04', 10, 9999)];
    // March has a third of its days, and April is still running.
    assert.equal(peak(METRICS.steps, slots, all, '2026-04-10'), 'Highest in Feb, 7,000');
    assert.equal(peak(METRICS.asleep, slots, all, '2026-04-10'), 'Longest in Feb, 7h 00m');
    assert.equal(peak(METRICS.steps, slots, fill('01', 31, 5000), '2026-04-10'), null);
    const week = slotsOf(periodOf('week', '2026-01-28', '2026-04-10')); // Jan 26 to Feb 1
    assert.equal(peak(METRICS.steps, week, all, '2026-04-10'), 'Highest on Feb 1, 7,000');
    assert.equal(peak(METRICS.steps, week, all, '2026-02-01'), null); // Feb 1 is not over
    const quarter = slotsOf(periodOf('quarter', '2026-01-28', '2026-04-10'));
    assert.equal(peak(METRICS.steps, quarter, all.slice(0, 59), '2026-04-10'), 'Highest week of Feb 2, 7,000');
  });
  await check('a metric on its own adds up its finished days and finds the best', () => {
    const some = [
      day('2025-12-31', { steps: 99_999 }),
      day('2026-01-01', { steps: 10_000 }), day('2026-01-02', { steps: 9999 }), day('2026-01-03', {}),
      day('2026-01-04', { steps: 12_000 }), day('2026-01-05', { steps: 50_000, partial: true }),
    ];
    assert.deepEqual(reached(METRICS.steps, some, '2026-01-01', '2026-12-31', 10_000), {
      total: 31_999, count: 2, of: 3, best: { date: '2026-01-04', value: 12_000 },
    });
    assert.equal(reached(METRICS.steps, [], '2026-01-01', '2026-12-31', 1).best, null);
  });
  await check('the days are counted only when more than a tenth are missing', () => {
    const month = periodOf('month', '2026-04-10', '2026-06-01');
    const april = Array.from({ length: 30 }, (_, index) => day(addDays('2026-04-01', index), { steps: 1 }));
    assert.equal(figure(METRICS.steps, month, april.slice(3), '2026-06-01').coverage, null);
    assert.equal(figure(METRICS.steps, month, april.slice(4), '2026-06-01').coverage, '26 of 30 days');
  });
  await check('a bar for a week or month averages its days, and counts its bands', () => {
    const [week1] = slotsOf(periodOf('quarter', '2026-10-01', '2030-01-01')); // Oct 1 to 4
    const some = [
      day('2026-09-30', { steps: 99_999 }),
      day('2026-10-01', { steps: 1000, recovery: 70, workouts: [workout('run', 1)] }),
      day('2026-10-03', { steps: 2000, recovery: 20 }),
      day('2026-10-04', { steps: 5, recovery: 40, partial: true }),
      day('2026-10-05', { steps: 99_999 }),
    ];
    const bucket = bucketOf(week1 as NonNullable<typeof week1>, some, '2026-10-04');
    assert.equal(bucket.steps, 1500);
    assert.equal(bucket.recovery, (70 + 20 + 40) / 3);
    assert.deepEqual([bucket.bands, bucket.workouts, bucket.running], [{ green: 1, yellow: 1, red: 1 }, ['run'], true]);
  });
  await check('the highest heart rate of a period is its highest, not an average', () => {
    const some = [day('2026-12-21', { highestHr: 150 }), day('2026-12-22', { highestHr: 180 })];
    assert.equal(average(METRICS.highestHr, some, '2026-12-21', '2026-12-27').value, 180);
  });
  await check('workouts add up, and what a sport does not have stays missing', () => {
    const totals = totalsOf([
      day('2026-12-21', { workouts: [workout('run', 30, { distanceM: 5000, highestHr: 170, zonesMs: [0, 1, 2, 3, 4, 5] })] }),
      day('2026-12-22', { workouts: [workout('yoga', 50, { highestHr: 120 }), workout('run', 40, { distanceM: 7000, zonesMs: [1, 1, 1, 1, 1, 1] })] }),
    ]);
    assert.deepEqual(totals, {
      count: 3, minutes: 120, kcal: null, distanceM: 12_000, climbM: null, highestHr: 170, zonesMs: [1, 2, 3, 4, 5, 6],
      sports: [{ sport: 'run', count: 2, minutes: 70 }, { sport: 'yoga', count: 1, minutes: 50 }],
    });
    assert.equal(totalsOf([day('2026-12-21', {})]).count, 0);
  });
  await check('a running week compares workouts with the same days, and only if those are saved', () => {
    const now = [day('2026-12-28', { workouts: [workout('run', 30)] }), day('2026-12-29', {}), day(WEDNESDAY, {})];
    const before = ['21', '22', '23', '24', '25'].map((d) => day(`2026-12-${d}`, { workouts: [workout('run', 20)] }));
    assert.deepEqual(workoutChange(week, [...before, ...now], WEDNESDAY), { count: '−2', time: '−30m' }); // 1 and 30 against 3 and 60
    assert.equal(workoutChange(week, [...before.slice(0, 1), ...now], WEDNESDAY), null);
  });
  await check('body measurements stand until the next change', () => {
    const entry = (date: string, weightKg: number) => ({ date, weightKg, heightM: 1.8, highestHr: 190 });
    const entries = [entry('2026-12-10', 75), entry('2026-12-20', 74)];
    assert.equal(bodyDuring(entries, '2026-11-01', '2026-11-30'), null);
    assert.deepEqual(bodyDuring(entries, '2026-12-01', '2026-12-31'), { body: entries[1], weightBefore: 75 });
    assert.deepEqual(bodyDuring(entries, '2027-01-01', '2027-01-31'), { body: entries[1], weightBefore: null });
    assert.deepEqual(toBody({ height_meter: 1.8, weight_kilogram: 0 }), { heightM: 1.8, weightKg: null, highestHr: null });
    assert.equal(toBody({}), null);
    assert.equal(toBody(null), null);
  });
  await check('both units are right', () => {
    assert.equal(distance(10_000), '10.0 km (6.2 mi)');
    assert.equal(climb(100), '100 m (328 ft)');
    assert.equal(weight(75), '75.0 kg (165.3 lb)');
    assert.equal(height(1.8288), '183 cm (6′0″)');
  });
  await check('durations, bands and axes round the way they read', () => {
    assert.deepEqual([hoursMinutes(3_599_000), hoursMinutes(59.4 * 60_000), hoursMinutes(0)], ['1h 00m', '59m', '0m']);
    assert.deepEqual([33, 34, 66, 67].map(recoveryBand), ['red', 'yellow', 'yellow', 'green']);
    assert.deepEqual(ticks(9100, [1000, 2500, 5000]), [0, 2500, 5000, 7500, 10000]);
    assert.ok((ticks(1e6, [1000]).at(-1) as number) >= 1e6);
  });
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
  assert.deepEqual(whoop.state.lastPages, [null, 'a-25', 'a-50']);

  const part = await stepHistory(config, store, { maxPages: 1 });
  assert.equal(total(part), 25);
  const rest = await stepHistory(config, store, { before: part.continueBefore ?? undefined });
  assert.equal(total(part) + total(rest), 60, 'nothing lost or counted twice');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
