import assert from 'node:assert/strict';
import test from 'node:test';
import { copyToAttendance, forwardHeaders, handleRequest, MAX_COPY_BYTES, sameSecret, type RelayDeps, type RelayEnv } from './src/index';

const RECEIPTS = 'https://receipts.example.test/functions/v1/whatsapp-webhook';
const ATTENDANCE = 'https://school.example.test/api/attendance/webhook';
const env: RelayEnv = { RECEIPTS_URL: RECEIPTS, ATTENDANCE_URL: ATTENDANCE };

interface Call { url: string; method: string; headers: Headers; body: ArrayBuffer | null }
type Responder = (call: Call) => Response | Promise<Response>;

/** A pretend network: records every call and answers with whatever the test says for that address. */
function network(answers: Record<string, Responder | Responder[]>) {
  const calls: Call[] = [];
  const used = new Map<string, number>();
  const sleeps: number[] = [];
  const logs: string[] = [];
  const deps: RelayDeps = {
    fetch: (async (input: unknown, init: RequestInit = {}) => {
      const url = String(input);
      const call: Call = { url, method: init.method ?? 'GET', headers: new Headers(init.headers), body: init.body ? (init.body as ArrayBuffer) : null };
      calls.push(call);
      const key = Object.keys(answers).find(k => url.startsWith(k));
      if (!key) throw new Error(`unexpected call to ${url}`);
      const list = Array.isArray(answers[key]) ? (answers[key] as Responder[]) : [answers[key] as Responder];
      const n = used.get(key) ?? 0;
      used.set(key, n + 1);
      return list[Math.min(n, list.length - 1)](call);
    }) as typeof fetch,
    sleep: async ms => { sleeps.push(ms); },
    log: line => logs.push(line),
  };
  return { calls, deps, sleeps, logs, to: (prefix: string) => calls.filter(c => c.url.startsWith(prefix)) };
}

function context() {
  const pending: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (p: Promise<unknown>) => { pending.push(p); } }, settle: () => Promise.all(pending) };
}

const ok = (body = 'EVENT_RECEIVED') => new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
const status = (code: number) => () => new Response('x', { status: code });

// A body with characters that a careless program would change: emoji, a non-breaking space, a trailing newline.
const BODY = new TextEncoder().encode('{"entry":[{"changes":[{"value":{"messages":[{"from":"9198XXXXXX","text":{"body":"IN \u{1F44D} "}}]}}]}]}\n');
const SIGNATURE = 'sha256=0123456789abcdef';
const post = (init: RequestInit = {}, path = '/') => new Request(`https://relay.example.test${path}`, {
  method: 'POST', body: BODY, headers: { 'content-type': 'application/json', 'x-hub-signature-256': SIGNATURE, 'user-agent': 'facebookexternalua', 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8', ...(init.headers as Record<string, string> ?? {}) }, ...init,
});
const same = (a: ArrayBuffer | null, b: Uint8Array) => a !== null && Buffer.from(a).equals(Buffer.from(b));

test('a message goes to the receipts function byte for byte, and its answer goes back to Meta', async () => {
  const net = network({ [RECEIPTS]: () => ok('RECEIPT_OK'), [ATTENDANCE]: () => ok() });
  const { ctx, settle } = context();
  const response = await handleRequest(post(), env, ctx, net.deps);
  await settle();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'RECEIPT_OK', "the receipts function's own answer");
  const sent = net.to(RECEIPTS)[0];
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, RECEIPTS);
  assert.ok(same(sent.body, BODY), 'the exact bytes, so the signature still matches');
  assert.equal(sent.headers.get('x-hub-signature-256'), SIGNATURE);
  assert.equal(sent.headers.get('content-type'), 'application/json');
  assert.equal(sent.headers.get('x-relay-source'), null, 'the receipts function gets nothing extra');
});

test('hop and network headers are not passed on, the signature and content type are', () => {
  const out = forwardHeaders(new Headers({
    host: 'relay.example.test', 'content-length': '10', connection: 'keep-alive', 'cf-ray': 'abc', 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8',
    'accept-encoding': 'gzip', 'content-type': 'application/json', 'x-hub-signature-256': SIGNATURE, 'user-agent': 'facebookexternalua',
  }));
  const kept: string[] = [];
  out.forEach((_value, key) => kept.push(key));
  assert.deepEqual(kept.sort(), ['content-type', 'user-agent', 'x-hub-signature-256']);
});

test('attendance gets a copy of the same bytes and signature, after Meta has its answer', async () => {
  const net = network({ [RECEIPTS]: () => ok(), [ATTENDANCE]: () => ok() });
  const { ctx, settle } = context();
  await handleRequest(post(), env, ctx, net.deps);
  await settle();
  const copy = net.to(ATTENDANCE)[0];
  assert.ok(copy, 'a copy was sent');
  assert.equal(copy.method, 'POST');
  assert.ok(same(copy.body, BODY), 'identical bytes');
  assert.equal(copy.headers.get('x-hub-signature-256'), SIGNATURE, 'so our own signature check passes');
  assert.equal(copy.headers.get('x-relay-source'), 'whatsapp-relay');
  assert.equal(copy.headers.get('cf-connecting-ip'), null);
  assert.deepEqual(net.logs, ['attendance copy delivered']);
});

test('if the attendance app is down, Meta still gets the receipts answer and nothing else is affected', async () => {
  const net = network({ [RECEIPTS]: () => ok('RECEIPT_OK'), [ATTENDANCE]: status(503) });
  const { ctx, settle } = context();
  const response = await handleRequest(post(), env, ctx, net.deps);
  const answer = await response.text();
  await settle();
  assert.equal(response.status, 200);
  assert.equal(answer, 'RECEIPT_OK');
  assert.equal(net.to(ATTENDANCE).length, 3, 'one try and two more');
  assert.deepEqual(net.sleeps, [500, 1500], 'with a short wait between tries');
  assert.deepEqual(net.logs, ['attendance copy failed']);
  assert.equal(net.to(RECEIPTS).length, 1, 'receipts were sent exactly once');
});

test('if the attendance app cannot even be reached, the same: receipts are unaffected', async () => {
  const net = network({ [RECEIPTS]: () => ok('RECEIPT_OK'), [ATTENDANCE]: () => { throw new Error('network down'); } });
  const { ctx, settle } = context();
  const response = await handleRequest(post(), env, ctx, net.deps);
  await settle();
  assert.equal(response.status, 200);
  assert.deepEqual(net.logs, ['attendance copy failed']);
});

test('a copy that recovers on the second try is delivered once and stops', async () => {
  const net = network({ [RECEIPTS]: () => ok(), [ATTENDANCE]: [status(500), () => ok()] });
  const { ctx, settle } = context();
  await handleRequest(post(), env, ctx, net.deps);
  await settle();
  assert.equal(net.to(ATTENDANCE).length, 2);
  assert.deepEqual(net.logs, ['attendance copy delivered']);
});

test('a copy the attendance app refuses (for example a wrong signature) is not tried again', async () => {
  const net = network({ [RECEIPTS]: () => ok(), [ATTENDANCE]: status(401) });
  const { ctx, settle } = context();
  await handleRequest(post(), env, ctx, net.deps);
  await settle();
  assert.equal(net.to(ATTENDANCE).length, 1);
  assert.deepEqual(net.logs, ['attendance copy refused']);
});

test('if the receipts function is down, Meta is told to try later, and attendance still gets its copy', async () => {
  const net = network({ [RECEIPTS]: () => { throw new Error('down'); }, [ATTENDANCE]: () => ok() });
  const { ctx, settle } = context();
  const response = await handleRequest(post(), env, ctx, net.deps);
  await settle();
  assert.equal(response.status, 502, 'an error makes Meta retry the delivery');
  assert.equal(net.to(ATTENDANCE).length, 1, 'attendance carries on');
});

test('an error from the receipts function is passed back as it is (Meta retries, as it does today)', async () => {
  const net = network({ [RECEIPTS]: status(500), [ATTENDANCE]: () => ok() });
  const { ctx, settle } = context();
  const response = await handleRequest(post(), env, ctx, net.deps);
  await settle();
  assert.equal(response.status, 500);
});

test('the verification handshake goes to the receipts function with its query, and attendance is not involved', async () => {
  const net = network({ [RECEIPTS]: call => ok(new URL(call.url).searchParams.get('hub.challenge') ?? ''), [ATTENDANCE]: () => ok() });
  const { ctx, settle } = context();
  const response = await handleRequest(
    new Request('https://relay.example.test/?hub.mode=subscribe&hub.verify_token=THE_EXISTING_TOKEN&hub.challenge=12345'), env, ctx, net.deps,
  );
  await settle();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '12345');
  assert.equal(net.to(RECEIPTS)[0].url, `${RECEIPTS}?hub.mode=subscribe&hub.verify_token=THE_EXISTING_TOKEN&hub.challenge=12345`);
  assert.equal(net.to(ATTENDANCE).length, 0);
});

test('a refused handshake is passed back as a refusal', async () => {
  const net = network({ [RECEIPTS]: status(403) });
  const { ctx } = context();
  const response = await handleRequest(new Request('https://relay.example.test/?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1'), env, ctx, net.deps);
  assert.equal(response.status, 403);
});

test('the copy switch turns attendance copies off without touching receipts', async () => {
  const net = network({ [RECEIPTS]: () => ok('RECEIPT_OK'), [ATTENDANCE]: () => ok() });
  const { ctx, settle } = context();
  const response = await handleRequest(post(), { ...env, ATTENDANCE_COPY: 'off' }, ctx, net.deps);
  await settle();
  assert.equal(await response.text(), 'RECEIPT_OK');
  assert.equal(net.to(ATTENDANCE).length, 0);
});

test('with no attendance address set, receipts work as normal and nothing is copied', async () => {
  const net = network({ [RECEIPTS]: () => ok('RECEIPT_OK') });
  const { ctx, settle } = context();
  const response = await handleRequest(post(), { RECEIPTS_URL: RECEIPTS }, ctx, net.deps);
  await settle();
  assert.equal(response.status, 200);
  assert.equal(net.calls.length, 1);
});

test('a large message still goes to receipts but is not copied', async () => {
  const net = network({ [RECEIPTS]: () => ok(), [ATTENDANCE]: () => ok() });
  const { ctx, settle } = context();
  const big = new Uint8Array(MAX_COPY_BYTES + 1).fill(65);
  const response = await handleRequest(new Request('https://relay.example.test/', { method: 'POST', body: big, headers: { 'content-type': 'application/json' } }), env, ctx, net.deps);
  await settle();
  assert.equal(response.status, 200);
  assert.equal(net.to(RECEIPTS).length, 1);
  assert.equal(net.to(ATTENDANCE).length, 0);
});

test('a missing or unsafe receipts address fails loudly instead of dropping messages', async () => {
  const net = network({});
  const { ctx } = context();
  for (const bad of [undefined, '', 'not a url', 'http://insecure.example.test/hook']) {
    const response = await handleRequest(post(), { ATTENDANCE_URL: ATTENDANCE, RECEIPTS_URL: bad }, ctx, net.deps);
    assert.equal(response.status, 500, String(bad));
  }
  assert.equal(net.calls.length, 0);
});

test('other paths and methods are refused, and the health page says what is set without revealing it', async () => {
  const net = network({});
  const { ctx } = context();
  assert.equal((await handleRequest(new Request('https://relay.example.test/admin'), env, ctx, net.deps)).status, 404);
  assert.equal((await handleRequest(new Request('https://relay.example.test/', { method: 'DELETE' }), env, ctx, net.deps)).status, 405);
  assert.equal((await handleRequest(post({}, '/webhook'), env, ctx, network({ [RECEIPTS]: () => ok() }).deps)).status, 200, '/webhook is accepted too');
  const health = await handleRequest(new Request('https://relay.example.test/health'), env, ctx, net.deps);
  const body = await health.json() as Record<string, unknown>;
  assert.deepEqual(body, { ok: true, receiptsConfigured: true, attendanceConfigured: true, copiesOn: true, ownVerifyToken: false });
  assert.ok(!JSON.stringify(body).includes('example.test'), 'no addresses are shown');
  const off = await (await handleRequest(new Request('https://relay.example.test/health'), { RECEIPTS_URL: RECEIPTS }, ctx, net.deps)).json() as Record<string, unknown>;
  assert.equal(off.copiesOn, false);
  assert.equal(net.calls.length, 0, 'the health page calls nobody');
});

test('copying never throws, whatever goes wrong', async () => {
  const net = network({ [ATTENDANCE]: () => { throw new Error('boom'); } });
  assert.equal(await copyToAttendance(ATTENDANCE, BODY.buffer.slice(0) as ArrayBuffer, new Headers(), net.deps, 0), 'failed');
});

// ── Proof with the real signature check from the attendance app ──────────────
import { createHmac } from 'node:crypto';
import { verifyMetaSignature } from '../artifacts/api-server/src/lib/attendance/webhookSecurity';

test("the copy passes the attendance app's own signature check, so Meta's signature survives the relay", async () => {
  const secret = 'test-app-secret-not-real';
  const signature = `sha256=${createHmac('sha256', secret).update(BODY).digest('hex')}`;
  const net = network({ [RECEIPTS]: () => ok(), [ATTENDANCE]: () => ok() });
  const { ctx, settle } = context();
  await handleRequest(post({ headers: { 'x-hub-signature-256': signature } }), env, ctx, net.deps);
  await settle();
  for (const target of [RECEIPTS, ATTENDANCE]) {
    const call = net.to(target)[0];
    assert.equal(verifyMetaSignature(Buffer.from(call.body as ArrayBuffer), call.headers.get('x-hub-signature-256') ?? undefined, secret), true, `${target} receives a valid signature`);
  }
  // And a tampered body would not pass: the check is real.
  assert.equal(verifyMetaSignature(Buffer.from('tampered'), signature, secret), false);
});
