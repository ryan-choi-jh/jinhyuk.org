// @ts-check
/**
 * src/admin/routes.mjs
 *
 * Every route of the private admin, and who may have it.
 *
 * astro.config.mjs injects from this table and src/admin/server/gate.ts
 * enforces it, so a route cannot be mounted without somebody deciding how it
 * is protected. An admin route that is NOT in here is refused outright.
 *
 * Plain .mjs rather than TypeScript because astro.config.mjs imports it, and
 * the config is loaded before anything has been compiled.
 */

/** The host the admin is served from. The CMS stays on its vercel.app address. */
export const ADMIN_HOST = 'admin.jinhyuk.org';

export const ADMIN_ROOT = '/admin';
export const SIGN_IN_PATH = '/admin/sign-in';

/**
 * `owner`   the signed-in owner, checked against GitHub.
 * `public`  anyone. Such a route must not hold anything private.
 *
 * @typedef {'owner' | 'public'} Protection
 * @type {ReadonlyArray<{ pattern: string, entrypoint: string, protection: Protection }>}
 */
export const ADMIN_ROUTES = [
  { pattern: ADMIN_ROOT, entrypoint: './src/admin/routes/index.astro', protection: 'owner' },
  { pattern: '/admin/health', entrypoint: './src/admin/routes/health.astro', protection: 'owner' },
  { pattern: '/admin/health/connection', entrypoint: './src/admin/routes/health-connection.astro', protection: 'owner' },
  { pattern: '/admin/health/steps', entrypoint: './src/admin/routes/health-steps.astro', protection: 'owner' },
  { pattern: '/admin/health/days', entrypoint: './src/admin/routes/health-days.astro', protection: 'owner' },
  { pattern: '/api/admin/health/sync', entrypoint: './src/admin/routes/health-sync.ts', protection: 'owner' },
  { pattern: '/api/admin/whoop/login', entrypoint: './src/admin/routes/whoop-login.ts', protection: 'owner' },
  { pattern: '/api/admin/whoop/callback', entrypoint: './src/admin/routes/whoop-callback.ts', protection: 'owner' },
  { pattern: '/api/admin/whoop/disconnect', entrypoint: './src/admin/routes/whoop-disconnect.ts', protection: 'owner' },
  { pattern: SIGN_IN_PATH, entrypoint: './src/admin/routes/sign-in.astro', protection: 'public' },
  // Public because signing out must work when the session is already dead.
  // The gate still refuses a POST that came from another site.
  { pattern: '/api/admin/signout', entrypoint: './src/admin/routes/signout.ts', protection: 'public' },
];
