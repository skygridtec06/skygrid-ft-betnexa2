const crypto = require('crypto');

const DEFAULT_B2C_RECIPIENT = '254740176944';

function isValidRecipientChangePin(candidate) {
  const configuredPin = process.env.DARAJA_B2C_ADMIN_PIN;
  if (typeof candidate !== 'string' || !configuredPin) return false;

  const candidateBuffer = Buffer.from(candidate);
  const configuredBuffer = Buffer.from(configuredPin);
  return candidateBuffer.length === configuredBuffer.length
    && crypto.timingSafeEqual(candidateBuffer, configuredBuffer);
}

module.exports = {
  DEFAULT_B2C_RECIPIENT,
  isValidRecipientChangePin,
};
