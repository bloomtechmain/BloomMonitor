// Signed session cookie for the dashboard login. Uses Web Crypto so it works in the proxy too.

export const SESSION_COOKIE = "bloom_session";
export const SESSION_HOURS = 12;

const enc = new TextEncoder();

export function authEnabled() {
  return Boolean(process.env.BLOOM_USER && process.env.BLOOM_PASSWORD);
}

// Changing BLOOM_PASSWORD (or BLOOM_SESSION_SECRET) logs everyone out.
function secret() {
  return process.env.BLOOM_SESSION_SECRET || `bloommonitor-session:${process.env.BLOOM_PASSWORD ?? ""}`;
}

function toB64url(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmacKey() {
  return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function sha256(s: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

// Compares hashes so the time taken doesn't reveal how much of the input matched.
async function safeEqual(a: string, b: string) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function checkCredentials(user: string, password: string) {
  if (!authEnabled()) return false;
  const [u, p] = await Promise.all([safeEqual(user, process.env.BLOOM_USER!), safeEqual(password, process.env.BLOOM_PASSWORD!)]);
  return u && p;
}

export async function createSession(user: string) {
  const payload = toB64url(enc.encode(JSON.stringify({ u: user, exp: Date.now() + SESSION_HOURS * 3600_000 })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(payload)));
  return `${payload}.${toB64url(sig)}`;
}

/** Returns the user name for a valid, unexpired session token, or null. */
export async function readSession(token: string | undefined): Promise<string | null> {
  if (!token || !authEnabled()) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(), fromB64url(sig), enc.encode(payload));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as { u?: string; exp?: number };
    if (!data.u || !data.exp || data.exp < Date.now()) return null;
    return data.u;
  } catch {
    return null;
  }
}

/** Returns the user from an "Authorization: Basic" header if the credentials are right, else null. */
export async function readBasicAuth(header: string | null): Promise<string | null> {
  if (!header?.startsWith("Basic ")) return null;
  try {
    const [u, ...rest] = atob(header.slice(6)).split(":");
    return (await checkCredentials(u, rest.join(":"))) ? u : null;
  } catch {
    return null;
  }
}

/** Only allow redirects to a path on this site after login. */
export function safeNext(next: string | null | undefined) {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/";
}
