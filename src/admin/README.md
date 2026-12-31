# The private admin

Pages only the owner can open, at <https://admin.jinhyuk.org/admin>. It ships
in the editor build on Vercel. The public site on GitHub Pages has none of it.

| File | What it is |
| --- | --- |
| `routes.mjs` | Every admin route and who may have it. `astro.config.mjs` mounts from it |
| `server/gate.ts` | The middleware in front of every admin route |
| `server/owner.ts` | Asks GitHub whose session this is |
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
