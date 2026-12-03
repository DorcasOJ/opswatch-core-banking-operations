// Minimal HS256 JWT so the prototype has real authentication with no extra dependencies.
// Production would use the bank's identity provider (SSO + MFA).
import { createHmac, timingSafeEqual } from 'node:crypto';

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const hmac = (data: string, secret: string) => createHmac('sha256', secret).update(data).digest('base64url');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function signToken(subject: string, secret: string, ttlSeconds = 8 * 3600, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: subject, iat, exp: iat + ttlSeconds })}`;
  return `${body}.${hmac(body, secret)}`;
}

/** Returns the user id, or null for a malformed, tampered or expired token. */
export function verifyToken(token: string, secret: string, now = Date.now()): string | null {
  const [header, payload, signature, extra] = token.split('.');
  if (!header || !payload || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, hmac(`${header}.${payload}`, secret))) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { sub?: string; exp?: number };
    return claims.sub && claims.exp && claims.exp * 1000 > now ? claims.sub : null;
  } catch {
    return null;
  }
}
