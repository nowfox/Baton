import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isExpiredSend,
  NewSessionRequests,
  SEND_EXPIRY_MS,
} from '../../bridge/client-send-guard.mjs';

test('sends held longer than the expiry window are rejected', () => {
  const now = Date.parse('2026-11-25T09:54:38Z');
  const morning = Date.parse('2026-11-25T02:30:00Z');
  assert.equal(isExpiredSend({ sentAt: morning }, now), true);
  assert.equal(isExpiredSend({ sentAt: now - SEND_EXPIRY_MS - 1 }, now), true);
  assert.equal(isExpiredSend({ sentAt: now - SEND_EXPIRY_MS }, now), false);
  assert.equal(isExpiredSend({ sentAt: now + 60_000 }, now), false);
});

test('sends without a client time are never expired', () => {
  assert.equal(isExpiredSend({}), false);
  assert.equal(isExpiredSend({ sentAt: 'x' }), false);
  assert.equal(isExpiredSend(null), false);
});

test('later sends from one new-session view join the first Session', () => {
  const requests = new NewSessionRequests();
  assert.equal(requests.get('req-1'), '');
  requests.set('req-1', 'session-a');
  for (let i = 0; i < 4; i++) assert.equal(requests.get('req-1'), 'session-a');
  assert.equal(requests.get('req-2'), '');
  assert.equal(requests.get(''), '');
});

test('a failed creation releases its request, but not a newer one', () => {
  const requests = new NewSessionRequests();
  requests.set('req-1', 'session-a');
  requests.delete('req-1', 'session-b');
  assert.equal(requests.get('req-1'), 'session-a');
  requests.delete('req-1', 'session-a');
  assert.equal(requests.get('req-1'), '');
});

test('request mappings expire and stay bounded', () => {
  const requests = new NewSessionRequests({ ttlMs: 1000, limit: 2 });
  requests.set('req-1', 'a', 0);
  assert.equal(requests.get('req-1', 1001), '');
  requests.set('req-1', 'a', 0);
  requests.set('req-2', 'b', 0);
  requests.set('req-3', 'c', 0);
  assert.equal(requests.get('req-1', 0), '');
  assert.equal(requests.get('req-3', 0), 'c');
});
