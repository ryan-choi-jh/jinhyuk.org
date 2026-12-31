/**
 * src/admin/whoop/seal.ts
 *
 * Encrypts the WHOOP tokens before they reach the database (AES-256-GCM).
 *
 * The key is derived from the WHOOP client secret, which lives in Vercel and
 * not in the database, so a copy of the database alone opens nothing. It also
 * means one secret to look after instead of two. If the client secret is ever
 * replaced, the stored tokens stop opening and WHOOP has to be reconnected.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 'v1';

function keyFrom(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, '', 'jinhyuk.org whoop tokens v1', 32));
}

/** `label` is bound in, so one column's value cannot be passed off as another's. */
export function seal(secret: string, label: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret), iv);
  cipher.setAAD(Buffer.from(label));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

/** Null when it was sealed with another key, altered, or is not ours. */
export function open(secret: string, label: string, sealed: string): string | null {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || body === undefined) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret), Buffer.from(iv, 'base64url'), {
      authTagLength: 16,
    });
    decipher.setAAD(Buffer.from(label));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
