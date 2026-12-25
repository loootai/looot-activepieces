'use strict';
// Offline: checks the HTTP request each action sends. Runs against dist/, so build first.
const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const { httpClient } = require('@activepieces/pieces-common');
const { looot } = require('../dist/index.js');

const BASE = 'https://api.looot.ai';
let sent;
let answer;

beforeEach(() => {
  sent = [];
  answer = () => ({ status: 200, headers: {}, body: { ok: true } });
  httpClient.sendRequest = async (request) => {
    sent.push(request);
    return answer(request);
  };
});

const run = (name, propsValue = {}) =>
  looot.getAction(name).run({ auth: { secret_text: 'test-token' }, propsValue, run: { id: 'flow-run-1' } });

function assertSent({ method, path, queryParams, body }) {
  assert.equal(sent.length, 1);
  const [request] = sent;
  assert.equal(request.method, method);
  assert.equal(request.url, BASE + path);
  assert.deepEqual(request.headers, { Authorization: 'Bearer test-token' });
  assert.deepEqual(request.queryParams, queryParams);
  assert.deepEqual(request.body, body);
}

test('the piece exposes the five documented actions', () => {
  assert.deepEqual(Object.keys(looot.actions()).sort(), [
    'get_balance', 'get_run', 'inspect_operation', 'run_operation', 'search_catalog',
  ]);
});

test('search_catalog sends the query with its default limit and drops empty filters', async () => {
  assert.deepEqual(await run('search_catalog', { query: 'find a work email', category: '', maxPriceMicros: 0 }), { ok: true });
  assertSent({ method: 'GET', path: '/v1/catalog/search', queryParams: { q: 'find a work email', limit: '50' } });
});

test('search_catalog sends every filter', async () => {
  await run('search_catalog', {
    query: 'email', limit: 5, category: 'people', provider: 'hunter', prefer: 'cheapest', maxPriceMicros: 5000,
  });
  assertSent({
    method: 'GET',
    path: '/v1/catalog/search',
    queryParams: { q: 'email', limit: '5', category: 'people', provider: 'hunter', prefer: 'cheapest', maxPriceMicros: '5000' },
  });
});

test('inspect_operation encodes the endpoint id as one path segment', async () => {
  await run('inspect_operation', { endpointId: 'a/b c' });
  assertSent({ method: 'GET', path: '/v1/operations/a%2Fb%20c' });
});

test('run_operation posts the documented body with its defaults', async () => {
  const input = { first_name: 'Ada', last_name: 'Lovelace', domain: 'example.com' };
  await run('run_operation', { endpointId: 'job:people.email.find', input });
  assertSent({
    method: 'POST',
    path: '/v1/runs',
    body: {
      endpointId: 'job:people.email.find',
      input,
      idempotencyKey: 'activepieces-flow-run-1',
      wait: 20,
      fallback: true,
    },
  });
});

test('run_operation parses JSON text, trims the key and caps the fallback cost', async () => {
  await run('run_operation', {
    endpointId: 'x', input: '{"domain":"example.com"}', idempotencyKey: ' lead-1 ', maxCostUsd: 0.05, wait: 0,
  });
  assertSent({
    method: 'POST',
    path: '/v1/runs',
    body: {
      endpointId: 'x',
      input: { domain: 'example.com' },
      idempotencyKey: 'lead-1',
      wait: 0,
      fallback: { enabled: true, maxCostUsd: 0.05 },
    },
  });
});

test('run_operation sends no fallback when it is off, even with a max cost', async () => {
  await run('run_operation', { endpointId: 'x', input: {}, fallback: false, maxCostUsd: 1 });
  assert.equal('fallback' in sent[0].body, false);
});

test('run_operation refuses broken JSON before it sends anything', async () => {
  await assert.rejects(run('run_operation', { endpointId: 'x', input: '{bad' }), SyntaxError);
  assert.equal(sent.length, 0);
});

test('get_run and get_balance hit their routes', async () => {
  await run('get_run', { runId: 'run/1' });
  assertSent({ method: 'GET', path: '/v1/runs/run%2F1' });
  sent = [];
  await run('get_balance');
  assertSent({ method: 'GET', path: '/v1/balance' });
});

test('the connection check reads the balance and explains a 401', async () => {
  assert.deepEqual(await looot.auth.validate({ auth: 'test-token' }), { valid: true });
  assertSent({ method: 'GET', path: '/v1/balance' });

  answer = () => {
    throw Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
  };
  const rejected = await looot.auth.validate({ auth: 'test-token' });
  assert.equal(rejected.valid, false);
  assert.match(rejected.error, /rejected the token \(401\)/);
});
