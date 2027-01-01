# The private admin

Pages only the owner can open, at <https://admin.jinhyuk.org/admin>. It ships
in the editor build on Vercel. The public site on GitHub Pages has none of it.

| File | What it is |
| --- | --- |
| `routes.mjs` | Every admin route and who may have it. `astro.config.mjs` mounts from it |
| `server/gate.ts` | The middleware in front of every admin route |
| `server/owner.ts` | Asks GitHub whose session this is |
| `whoop/` | Signing in to WHOOP, copying its records, and turning them into days |
| `routes/health.astro` | The dashboard. `whoop/period.ts` and `whoop/summary.ts` do its sums |
| `Columns.astro` | One chart, as bars and as lines. No chart library |
| `Figures.astro`, `Workouts.astro` | The lists under the charts |
| `whoop/body.ts` | Weight and height. WHOOP keeps no history, so each change is written down here |
| `Detail.astro` | One metric on its own, opened from its tile. Shaped like a phone screen, for sharing |
| `DateRange.astro`, `calendar.js` | The calendar for picking any dates. Works as two date fields without the script |
| `ChartStyle.astro` | The bars or lines toggle. A cookie remembers it |
| `AdminLayout.astro` | The page frame. No analytics, no inline script |
| `verify.ts` | The gate's cases, offline. Part of `npm run cms:check` |
| `verify-build.mjs` | The same questions asked of the real builds |

## Rules

1. **Add a route in `routes.mjs`, never in `src/pages/`.** Files there are
   published on the public site. A route missing from the table is refused.
2. **A page for the owner calls `ownerOf(Astro.locals)`**, an endpoint calls
   `ownerOf(locals)`. It throws if the gate did not run.
3. **Do not use `requireToken` or `authStatus` to protect anything here.** The
   first accepts any cookie. The second accepts any GitHub account.
4. **This repository is public.** No personal data in code, fixtures, logs or
   commit messages, and no secrets.
5. **No inline scripts.** The page's security policy refuses them.

6. **WHOOP errors carry a kind, never a body.** A body can hold a token or
   health data, and errors end up in Vercel's logs.
7. **Only `whoop/client.ts` refreshes a token**, and only while holding the
   stored row. WHOOP kills both old tokens on every refresh.
8. **Records are saved as WHOOP sent them.** The rules for what a day is live
   in `whoop/days.ts` and run on reading, so changing one needs no new import.

## Running it

```
CMS_DEV_TOKEN=$(gh auth token) npm run dev
```

then <http://localhost:4321/admin>.

## Setup it depends on

- DNS: a CNAME for `admin` pointing at Vercel.
- Vercel: `admin.jinhyuk.org` added to the `jinhyuk-editor` project.
- The GitHub App `jinhyuk.org Keystatic`: the callback URL
  `https://admin.jinhyuk.org/api/cms/auth/callback`.
- Vercel, `jinhyuk-editor`, Production: `WHOOP_CLIENT_ID`,
  `WHOOP_CLIENT_SECRET`, and `DATABASE_URL`, which the Neon integration sets.
  Replacing the client secret means reconnecting WHOOP, because the key that
  encrypts the stored tokens is derived from it.
- WHOOP Developer Dashboard: the redirect URL
  `https://jinhyuk-editor.vercel.app/api/admin/whoop/callback`. Connecting from
  another address needs that address registered there too.

## Testing against a real Postgres

The checks run without a database and say what they skipped. To run it all, use
a throwaway one. **Its `whoop_*` tables are
dropped.**

```
TEST_DATABASE_URL=postgres://localhost/scratch node src/admin/whoop/verify.ts
TEST_DATABASE_URL=postgres://localhost/scratch node src/admin/verify-build.mjs
```
