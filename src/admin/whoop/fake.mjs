/**
 * src/admin/whoop/fake.mjs
 *
 * A stand-in for WHOOP that is as strict as WHOOP documents itself to be: a
 * code works once, and a refresh kills both old tokens. For the tests only.
 * Every number in it is invented.
 */

const TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token';
const API = 'https://api.prod.whoop.com/developer';

/**
 * @param {{ clientId: string, clientSecret: string, cycles?: any[], recoveries?: any[], sleeps?: any[], workouts?: any[] }} options
 */
export function fakeWhoop({ clientId, clientSecret, cycles = [], recoveries = [], sleeps = [], workouts = [] }) {
  /**
   * @type {{ codes: Map<any, string>, access: string | null, refresh: string | null, serial: number,
   *   refreshes: number, revoked: boolean, mode: string | number, withoutRefreshToken: boolean,
   *   body: Record<string, number> | null, lastPages: (string | null)[], pagesLeft: number, tokenEpoch: string, data: Record<string, any[]> }}
   */
  const state = {
    /** @type {Record<string, number> | null} */
    body: { height_meter: 1.8, weight_kilogram: 75, max_heart_rate: 190 },
    /** Collection pages it will still answer before saying 429. */
    pagesLeft: Infinity,
    /** Change it and every page token handed out before stops working. */
    tokenEpoch: 'a',
    data: { '/v2/cycle': cycles, '/v2/recovery': recoveries, '/v2/activity/sleep': sleeps, '/v2/activity/workout': workouts },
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
    if (url.pathname === '/developer/v2/user/measurement/body') return state.body ? json(state.body) : json({}, 404);
    const all = state.data[url.pathname.replace('/developer', '')];
    if (all !== undefined) {
      if (state.pagesLeft <= 0) return json({}, 429);
      state.pagesLeft -= 1;
      const pageToken = url.searchParams.get('nextToken');
      state.lastPages.push(pageToken);
      const limit = Number(url.searchParams.get('limit') ?? 10);
      const [epoch, offset] = pageToken === null ? [state.tokenEpoch, '0'] : pageToken.split('-');
      if (limit > 25 || epoch !== state.tokenEpoch) return json({}, 400);
      const time = (record) => Date.parse(record.start ?? record.created_at);
      const start = url.searchParams.get('start');
      const end = url.searchParams.get('end');
      const matching = all
        .filter((record) => start === null || time(record) >= Date.parse(start))
        .filter((record) => end === null || time(record) < Date.parse(end))
        .sort((a, b) => time(b) - time(a));
      const from = Number(offset);
      const next = from + limit < matching.length ? { next_token: `${epoch}-${from + limit}` } : {};
      return json({ records: matching.slice(from, from + limit), ...next });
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

/** The same days with a night, a recovery and, every third day, a workout. */
export function inventedHistory(count) {
  const cycles = invented(count, count).map((cycle, index) => ({
    ...cycle,
    start: new Date(Date.parse(cycle.start) - 3_600_000).toISOString(), // 10 pm the evening before
    end: index === 0 ? null : new Date(Date.parse(cycle.start) + 82_800_000).toISOString(),
    score_state: 'SCORED',
    score: { strain: 10 + (index % 5), kilojoule: 8368, average_heart_rate: 70, max_heart_rate: 150 },
  }));
  const hours = (start, n) => new Date(Date.parse(start) + n * 3_600_000).toISOString();
  const recoveries = cycles.map((cycle) => ({
    cycle_id: cycle.id,
    sleep_id: `sleep-${cycle.id}`,
    created_at: hours(cycle.start, 9),
    score_state: 'SCORED',
    score: { user_calibrating: false, recovery_score: 60, resting_heart_rate: 55, hrv_rmssd_milli: 48.4 },
  }));
  const sleeps = cycles.map((cycle) => ({
    id: `sleep-${cycle.id}`,
    cycle_id: cycle.id,
    start: cycle.start,
    end: hours(cycle.start, 8),
    timezone_offset: '-08:00',
    nap: false,
    score_state: 'SCORED',
    score: {
      stage_summary: {
        total_light_sleep_time_milli: 4 * 3_600_000,
        total_slow_wave_sleep_time_milli: 1.5 * 3_600_000,
        total_rem_sleep_time_milli: 2 * 3_600_000,
        total_awake_time_milli: 0.5 * 3_600_000,
        disturbance_count: 9,
      },
      sleep_performance_percentage: 90,
      sleep_consistency_percentage: 80,
      sleep_efficiency_percentage: 93.75,
    },
  }));
  const workouts = cycles
    .filter((_, index) => index % 3 === 0)
    .map((cycle) => ({
      id: `workout-${cycle.id}`,
      start: hours(cycle.start, 19),
      end: hours(cycle.start, 20),
      timezone_offset: '-08:00',
      sport_name: 'running',
      score_state: 'SCORED',
      score: {
        strain: 8,
        average_heart_rate: 140,
        max_heart_rate: 171,
        kilojoule: 2092,
        distance_meter: 8000,
        altitude_gain_meter: 50,
        zone_durations: {
          zone_zero_milli: 0,
          zone_one_milli: 600_000,
          zone_two_milli: 900_000,
          zone_three_milli: 1_200_000,
          zone_four_milli: 600_000,
          zone_five_milli: 300_000,
        },
      },
    }));
  return { cycles, recoveries, sleeps, workouts };
}
