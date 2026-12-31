/**
 * POST /api/admin/signout  ->  303 to the sign-in page
 *
 * The CMS has a sign-out already, but it answers in JSON for the editor's
 * script. This one is a plain form post, so it works with no script at all.
 */

import type { APIRoute } from 'astro';

import { signOut } from '../../cms/server/auth.ts';
import { SIGN_IN_PATH } from '../routes.mjs';
import { forgetOwner } from '../server/owner.ts';

export const prerender = false;

export const POST: APIRoute = ({ cookies }) => {
  signOut(cookies);
  forgetOwner();
  return new Response(null, { status: 303, headers: { Location: SIGN_IN_PATH } });
};
