const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildAdminDepositMessage } = require('./smsService');

test('admin deposit SMS includes the requested dynamic fields and confirmed balance', () => {
  const message = buildAdminDepositMessage(
    '254712345678',
    'Example User',
    500,
    'deposit',
    'ABC123XYZ',
    {
      accountCreatedAt: '2024-01-02T10:00:00.000Z',
      paybillBalance: 592954,
      transactionDate: '20261223080901',
    },
  );
  const [heading, user, phone, time, code, created, balance] = message.split('\n');

  assert.equal(heading, 'KSH: 500 DEPOSIT!');
  assert.equal(user, 'User: Example User');
  assert.equal(phone, 'Phone: 254712345678');
  assert.equal(time, 'Time: 23/12/2026, 08:09:01');
  assert.equal(code, 'Code: ABC123XYZ');
  assert.equal(created, 'Account Created: 02/01/2024');
  assert.equal(balance, 'Paybill Balance: KSH 592,954');
  assert.equal(message.includes('Total Revenue'), false);
});

test('admin deposit SMS does not present missing balance or account date as confirmed values', () => {
  const message = buildAdminDepositMessage('254712345678', 'Example User', 500, 'deposit', null);

  assert.match(message, /Account Created: Unavailable/);
  assert.match(message, /Paybill Balance: KSH Unavailable/);
});
