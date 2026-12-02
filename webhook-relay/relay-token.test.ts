import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest, sameSecret, type RelayDeps, type RelayEnv } from './src/index';

const RECEIPTS = 'https://receipts.example.test/functions/v1/whatsapp-webhook';
const ATTENDANCE = 'https://attendance.example.test/api/attendance/webhook';
const env: RelayEnv = { RECEIPTS_URL: RECEIPTS, ATTENDANCE_URL: ATTENDANCE, VERIFY_TOKEN: 'my-own-token' };

function network(answer: (url: string) => Response) {
  const calls: string[] = [];
  const deps: RelayDeps = {
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      return answer(url);
    }) as typeof fetch,
    sleep: async () => {},
    log: () => {},
  };
  return { calls, deps };
}
const ctx = { waitUntil: (_p: Promise<unknown>) => {} };
const handshake = (token: string, mode = 'subscribe') =>
  new Request(`https://relay.example.test/?hub.mode=${mode}&hub.verify_token=${encodeURIComponent(token)}&hub.challenge=987654`);

test('with a token of our own set, the relay answers Meta check itself and does not call receipts', async () => {
  const net = network(() => new Response('NEVER'));
  const response = await handleRequest(handshake('my-own-token'), env, ctx, net.deps);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '987654');
  assert.equal(net.calls.length, 0);
});

test('any other token still goes to the receipts function', async () => {
  const net = network(url => new Response(new URL(url).searchParams.get('hub.challenge') ?? ''));
  const response = await handleRequest(handshake('the-old-receipts-token'), env, ctx, net.deps);
  assert.equal(await response.text(), '987654');
  assert.equal(net.calls.length, 1);
});

test('near-miss token, wrong mode or empty token is not answered by the relay', async () => {
  for (const request of [handshake('my-own-toke'), handshake('my-own-token '), handshake('MY-OWN-TOKEN'), handshake('my-own-token', 'unsubscribe'), handshake('')]) {
    const net = network(() => new Response('x', { status: 403 }));
    const response = await handleRequest(request, env, ctx, net.deps);
    assert.equal(response.status, 403, request.url);
    assert.equal(net.calls.length, 1);
  }
  const net = network(() => new Response('x', { status: 403 }));
  const response = await handleRequest(handshake(''), { ...env, VERIFY_TOKEN: '' }, ctx, net.deps);
  assert.equal(response.status, 403);
});

test('sameSecret is exact and handles different lengths', () => {
  assert.equal(sameSecret('abc', 'abc'), true);
  assert.equal(sameSecret('abc', 'abd'), false);
  assert.equal(sameSecret('abc', 'abcd'), false);
  assert.equal(sameSecret('', ''), true);
});

test('health says whether an own token is set, without showing it', async () => {
  const net = network(() => new Response('x'));
  const body = await (await handleRequest(new Request('https://relay.example.test/health'), env, ctx, net.deps)).json() as Record<string, unknown>;
  assert.equal(body.ownVerifyToken, true);
  assert.ok(!JSON.stringify(body).includes('my-own-token'));
});
