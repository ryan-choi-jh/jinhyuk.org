/**
 * src/admin/whoop/config.ts
 *
 * The WHOOP addresses, and every environment variable this folder reads.
 */

import { env } from '../../cms/server/config.ts';

export const AUTHORIZE_URL = 'https://api.prod.whoop.com/oauth/oauth2/auth';
export const TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token';
export const API_ROOT = 'https://api.prod.whoop.com/developer';

export const CALLBACK_PATH = '/api/admin/whoop/callback';
export const HEALTH_PATH = '/admin/health';
export const CONNECTION_PATH = '/admin/health/connection';

/** `offline` is what makes WHOOP return a refresh token at all. */
export const SCOPES = [
  'offline',
  'read:cycles',
  'read:recovery',
  'read:sleep',
  'read:workout',
  'read:body_measurement',
] as const;

export type WhoopConfig = { clientId: string; clientSecret: string; databaseUrl: string };

/** The settings, or the names of the ones that are missing. Never a value. */
export function whoopConfig(): { config: WhoopConfig } | { missing: string[] } {
  const clientId = env('WHOOP_CLIENT_ID')?.trim();
  const clientSecret = env('WHOOP_CLIENT_SECRET')?.trim();
  // Neon's Vercel integration sets DATABASE_URL.
  const databaseUrl = env('DATABASE_URL')?.trim();
  if (clientId && clientSecret && databaseUrl) return { config: { clientId, clientSecret, databaseUrl } };
  const missing: string[] = [];
  if (!clientId) missing.push('WHOOP_CLIENT_ID');
  if (!clientSecret) missing.push('WHOOP_CLIENT_SECRET');
  if (!databaseUrl) missing.push('DATABASE_URL');
  return { missing };
}
