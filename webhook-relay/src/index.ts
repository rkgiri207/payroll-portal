/**
 * WhatsApp webhook relay (Cloudflare Worker).
 *
 * Meta calls ONE address for a WhatsApp number. This tiny program is that address. It does two things
 * with every request and nothing else (no database, no login, no logging of message contents):
 *
 *   1. It sends the request, byte for byte, to the EXISTING receipts function and passes that
 *      function's answer straight back to Meta. For receipts nothing differs from today except one hop.
 *   2. For a POST (a message or a status update) it also sends a COPY to the attendance app, after
 *      Meta has been answered, retrying a couple of times. If the attendance app is down or slow,
 *      receipts never notice: the copy is a bonus, not part of the answer.
 *
 * The Meta verification handshake (a GET): if a VERIFY_TOKEN of our own is set and Meta sends exactly that
 * token, the relay answers it itself, so nobody needs the receipts function's old token. Any other token
 * goes to the receipts function as before, so its existing token keeps working too.
 *
 * Settings (plain text variables on the Worker, none of them secret):
 *   RECEIPTS_URL     the existing receipts function address
 *   ATTENDANCE_URL   the attendance app's webhook address (https://.../api/attendance/webhook)
 *   ATTENDANCE_COPY  set to "off" to stop sending copies (receipts keep working exactly the same)
 *   VERIFY_TOKEN     optional secret: a token of your own for Meta's "Verify and save" check
 */

export interface RelayEnv {
  RECEIPTS_URL?: string;
  ATTENDANCE_URL?: string;
  ATTENDANCE_COPY?: string;
  VERIFY_TOKEN?: string;
}

/** Compare two secrets without stopping at the first difference. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export interface RelayContext { waitUntil(promise: Promise<unknown>): void }

export interface RelayDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

export const RECEIPTS_TIMEOUT_MS = 10_000;
export const COPY_TIMEOUT_MS = 6_000;
export const COPY_RETRIES = 2;
/** Our app reads at most this much; a bigger body is not copied (it would be refused anyway). */
export const MAX_COPY_BYTES = 1_000_000;

const defaults: RelayDeps = {
  fetch: (input, init) => fetch(input, init),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  log: line => console.log(line),
};

/** Headers that belong to one hop, to Cloudflare or to the sender's network: never passed on. */
const DROP = /^(host|content-length|connection|keep-alive|transfer-encoding|upgrade|te|trailer|proxy-.*|cf-.*|cdn-loop|x-forwarded-.*|x-real-ip|true-client-ip|accept-encoding)$/i;

export function forwardHeaders(source: Headers): Headers {
  const out = new Headers();
  source.forEach((value, key) => { if (!DROP.test(key)) out.set(key, value); });
  return out;
}

const text = (status: number, body: string): Response => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

const validUrl = (value: string | undefined): value is string => {
  if (!value) return false;
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
};

export type CopyOutcome = 'delivered' | 'refused' | 'failed';

/** Send the copy to the attendance app: a few tries, and only for problems that may pass. Never throws. */
export async function copyToAttendance(
  url: string, body: ArrayBuffer, headers: Headers, deps: RelayDeps, retries = COPY_RETRIES,
): Promise<CopyOutcome> {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await deps.fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(COPY_TIMEOUT_MS) });
      if (response.status < 400) return 'delivered';
      if (response.status < 500 && response.status !== 429) return 'refused';   // for example a wrong signature: trying again will not help
    } catch {
      // network problem or timeout: try again
    }
    if (attempt < retries) await deps.sleep(500 * 3 ** attempt);                  // 0.5 s, then 1.5 s
  }
  return 'failed';
}

export async function handleRequest(
  request: Request, env: RelayEnv, ctx: RelayContext, deps: RelayDeps = defaults,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/health') {
    return Response.json({
      ok: true,
      receiptsConfigured: validUrl(env.RECEIPTS_URL),
      attendanceConfigured: validUrl(env.ATTENDANCE_URL),
      copiesOn: env.ATTENDANCE_COPY !== 'off' && validUrl(env.ATTENDANCE_URL),
      ownVerifyToken: Boolean(env.VERIFY_TOKEN),
    }, { headers: { 'cache-control': 'no-store' } });
  }
  if (path !== '/' && path !== '/webhook') return text(404, 'Not found');
  if (request.method !== 'GET' && request.method !== 'POST') return text(405, 'Method not allowed');

  // Without the receipts address we cannot do the one thing that must never fail. Say so loudly:
  // an error makes Meta try again later, and nothing is silently dropped.
  if (!validUrl(env.RECEIPTS_URL)) return text(500, 'Relay is not configured');

  // The verification handshake. A token of our own, if set and exactly right, is answered here;
  // anything else goes to the receipts function, which answers as it always has.
  if (request.method === 'GET') {
    const challenge = url.searchParams.get('hub.challenge');
    if (env.VERIFY_TOKEN && url.searchParams.get('hub.mode') === 'subscribe' && challenge !== null
        && sameSecret(url.searchParams.get('hub.verify_token') ?? '', env.VERIFY_TOKEN)) {
      return text(200, challenge);
    }
    try {
      const upstream = await deps.fetch(`${env.RECEIPTS_URL}${url.search}`, {
        method: 'GET', headers: forwardHeaders(request.headers), signal: AbortSignal.timeout(RECEIPTS_TIMEOUT_MS),
      });
      return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: { 'content-type': upstream.headers.get('content-type') ?? 'text/plain', 'cache-control': 'no-store' } });
    } catch {
      return text(502, 'Receipts function unreachable');
    }
  }

  // A message or a status update: keep the exact bytes (the signature is made from them).
  const body = await request.arrayBuffer();
  const headers = forwardHeaders(request.headers);

  // The copy for attendance goes out whatever happens to the receipts call, and never changes the answer.
  if (env.ATTENDANCE_COPY !== 'off' && validUrl(env.ATTENDANCE_URL) && body.byteLength <= MAX_COPY_BYTES) {
    const copyHeaders = new Headers(headers);
    copyHeaders.set('x-relay-source', 'whatsapp-relay');
    ctx.waitUntil(
      copyToAttendance(env.ATTENDANCE_URL, body.slice(0), copyHeaders, deps)
        .then(outcome => deps.log(`attendance copy ${outcome}`))
        .catch(() => deps.log('attendance copy failed')),
    );
  }

  try {
    const upstream = await deps.fetch(env.RECEIPTS_URL, { method: 'POST', headers, body, signal: AbortSignal.timeout(RECEIPTS_TIMEOUT_MS) });
    return new Response(await upstream.arrayBuffer(), {
      status: upstream.status, headers: { 'content-type': upstream.headers.get('content-type') ?? 'text/plain', 'cache-control': 'no-store' },
    });
  } catch {
    // The receipts function did not answer. Tell Meta, which will try this delivery again later.
    return text(502, 'Receipts function unreachable');
  }
}

export default {
  async fetch(request: Request, env: RelayEnv, ctx: RelayContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
};
