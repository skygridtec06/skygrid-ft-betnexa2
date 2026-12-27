import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isExplicitPause,
  isExplicitPauseResponse,
  shouldSendPauseAlert,
} from './vercel-deployment-monitor.mjs';

test('treats a Vercel payment-required response as a pause', () => {
  assert.equal(isExplicitPause(402, {}), true);
});

test('requires a billing-related signal for an authorization error', () => {
  assert.equal(isExplicitPause(403, { error: { message: 'Project access denied' } }), false);
  assert.equal(isExplicitPause(403, { error: { message: 'Team suspended due to billing' } }), true);
});

test('recognizes explicit paused project state', () => {
  assert.equal(isExplicitPause(200, { paused: true }), true);
  assert.equal(isExplicitPause(200, { status: 'paused' }), true);
  assert.equal(isExplicitPause(200, { status: 'READY' }), false);
});

test('does not mistake ordinary payment text for a site pause', () => {
  assert.equal(isExplicitPauseResponse(200, '<p>Make a payment to deposit funds.</p>'), false);
  assert.equal(isExplicitPauseResponse(402, 'Payment Required'), true);
  assert.equal(isExplicitPauseResponse(503, 'This deployment is paused due to billing.'), true);
});

test('sends an SMS only on the transition into paused state', () => {
  assert.equal(shouldSendPauseAlert(true, 'active'), true);
  assert.equal(shouldSendPauseAlert(true, null), true);
  assert.equal(shouldSendPauseAlert(true, 'paused'), false);
  assert.equal(shouldSendPauseAlert(false, 'paused'), false);
});