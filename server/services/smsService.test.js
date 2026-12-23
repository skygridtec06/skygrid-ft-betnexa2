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
  assert.equal(created, 'Account Created: 02/01/2024, 13:00:00');
  assert.equal(balance, 'Paybill Balance: KSH 592,954');
  assert.equal(message.includes('Total Revenue'), false);
});

test('admin deposit SMS does not present missing balance or account date as confirmed values', () => {
  const message = buildAdminDepositMessage('254712345678', 'Example User', 500, 'deposit', null);

  assert.match(message, /Account Created: Unavailable/);
  assert.match(message, /Paybill Balance: KSH Unavailable/);
});

test('admin C2B SMS identifies the transaction type and account number', () => {
  const message = buildAdminDepositMessage(
    '254712345678',
    'Example User',
    500,
    'C2B',
    'ABC123XYZ',
    {
      accountNumber: 'BNX001234',
      paybillBalance: 1200,
      validC2B: true,
    },
  );

  assert.match(message, /^KSH: 500 C2B!/);
  assert.match(message, /Account Number: BNX001234/);
  assert.ok(message.endsWith('Valid C2B'));
});

test('admin mismatch SMS identifies the mismatch and ends with Valid C2B', () => {
  const message = buildAdminDepositMessage(
    '254712345678',
    'Unmatched C2B payer',
    500,
    'mismatch',
    'ABC123XYZ',
    {
      accountNumber: 'WRONG-ACCOUNT',
      validC2B: true,
    },
  );

  assert.match(message, /^KSH: 500 MISMATCH!/);
  assert.match(message, /Account Number: WRONG-ACCOUNT/);
  assert.ok(message.endsWith('Valid C2B'));
});

test('admin withdrawal activation SMS uses the requested transaction label', () => {
  const message = buildAdminDepositMessage(
    '254712345678',
    'Example User',
    199,
    'withdrawal activation',
    'ABC123XYZ',
  );

  assert.match(message, /^KSH: 199 WITHDRAWAL ACTIVATION!/);
});

test('admin SMS keeps the user and phone lines together when the name contains newlines', () => {
  const message = buildAdminDepositMessage(
    '254712345678',
    'NEL\r\n',
    34,
    'C2B',
    'ULNMP7K418',
  );
  const lines = message.split('\n');

  assert.equal(lines[1], 'User: NEL');
  assert.equal(lines[2], 'Phone: 254712345678');
  assert.equal(message.includes('\n\n'), false);
});
