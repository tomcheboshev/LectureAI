// Cookie `secure` flags used to be tied directly to `NODE_ENV === "production"`
// — an unset or misconfigured NODE_ENV in a real deployment silently
// downgraded every auth-critical cookie (refresh token, CSRF, OAuth state) to
// non-Secure with no warning, a complete account-takeover primitive over an
// unencrypted connection. Flipped so the safe behavior (Secure) is the
// default regardless of NODE_ENV; a local dev environment (served over plain
// http://localhost, where a Secure cookie is silently dropped by the
// browser) must opt out explicitly via ALLOW_INSECURE_COOKIES=true. See
// index.js's startup check, which hard-fails if this opt-out is combined
// with NODE_ENV=production.
export const COOKIES_SECURE = process.env.ALLOW_INSECURE_COOKIES !== "true";
