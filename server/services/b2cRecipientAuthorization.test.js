const assert = require('node:assert/strict');
const { test } = require('node:test');
const { isValidRecipientChangePin } = require('./b2cRecipientAuthorization');

test('recipient-change password must match the server-side configured value exactly', (t) => {
  const previousPin = process.env.DARAJA_B2C_ADMIN_PIN;
  t.after(() => {
    if (previousPin === undefined) delete process.env.DARAJA_B2C_ADMIN_PIN;
    else process.env.DARAJA_B2C_ADMIN_PIN = previousPin;
  });

  process.env.DARAJA_B2C_ADMIN_PIN = 'private-test-pin';
  assert.equal(isValidRecipientChangePin('private-test-pin'), true);
  assert.equal(isValidRecipientChangePin('wrong-pin'), false);
  assert.equal(isValidRecipientChangePin('private-test-pin '), false);
  assert.equal(isValidRecipientChangePin(undefined), false);

  delete process.env.DARAJA_B2C_ADMIN_PIN;
  assert.equal(isValidRecipientChangePin('private-test-pin'), false);
});
