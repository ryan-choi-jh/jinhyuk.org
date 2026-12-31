/** The one-time value that ties WHOOP's answer to the browser that asked. */
export const STATE_COOKIE = 'whoop-state';
/** Lax, because WHOOP's answer arrives as a navigation from another site. */
export const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/api/admin/whoop',
} as const;
