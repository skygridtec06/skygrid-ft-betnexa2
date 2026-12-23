/**
 * SMS Service — TextSMS Kenya (sms.textsms.co.ke)
 *
 * Required environment variables:
 *   TEXTSMS_API_KEY    — API key from your TextSMS dashboard
 *   TEXTSMS_PARTNER_ID — Partner ID from your TextSMS dashboard
 *   TEXTSMS_SHORTCODE  — Sender name / shortcode (e.g. "BETNEXA")
 */

const https = require('https');
const supabase = require('./database');

const TEXTSMS_ENDPOINT_HOSTNAME = 'sms.textsms.co.ke';
const TEXTSMS_ENDPOINT_PATH = '/api/services/sendsms/';
const TEXTSMS_BALANCE_PATH = '/api/services/getbalance/';

/**
 * Normalize a Kenyan phone number to 254XXXXXXXXX format.
 */
function normalizePhone(phone) {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, '');
  if (digits.startsWith('254') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return '254' + digits.slice(1);
  if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) return '254' + digits;
  // Return as-is if it doesn't match expected patterns (let API decide)
  return digits;
}

/**
 * Low-level HTTPS request to the TextSMS API.
 * Returns the parsed response object, or null on network error.
 */
function postToTextSmsApi(payload, path = TEXTSMS_ENDPOINT_PATH) {
  return new Promise((resolve) => {
    const bodyData = JSON.stringify(payload);
    const options = {
      hostname: TEXTSMS_ENDPOINT_HOSTNAME,
      path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyData),
      },
    };

    console.log(`[SMS_DEBUG] Sending request to ${TEXTSMS_ENDPOINT_HOSTNAME}${path}`);
    console.log(`[SMS_DEBUG] Payload keys: ${Object.keys(payload).join(', ')}`);

    const req = https.request(options, (res) => {
      console.log(`[SMS_DEBUG] Response status code: ${res.statusCode}`);
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        console.log(`[SMS_DEBUG] Raw response: ${raw.substring(0, 500)}`);
        try {
          const parsed = JSON.parse(raw);
          console.log(`[SMS_DEBUG] Parsed response:`, JSON.stringify(parsed).substring(0, 300));
          resolve(parsed);
        } catch (e) {
          console.error(`[SMS_DEBUG] Failed to parse JSON response: ${e.message}`);
          resolve({ raw, parseError: true });
        }
      });
    });

    req.on('error', (err) => {
      console.error('❌ [SMS] HTTPS request error:', err.message);
      console.error('[SMS_DEBUG] Error details:', err);
      resolve(null);
    });

    req.setTimeout(10000, () => {
      console.error('[SMS_DEBUG] Request timeout after 10s');
      req.destroy();
      resolve(null);
    });

    req.write(bodyData);
    req.end();
  });
}

/**
 * Send an SMS message.
 * This is fire-and-forget — it never throws; it only logs on failure.
 *
 * @param {string} phone   Recipient phone (any common Kenyan format)
 * @param {string} message Text to send
 * @returns {Promise<boolean>} true if sent successfully
 */
async function sendSms(phone, message) {
  const apiKey = (process.env.TEXTSMS_API_KEY || '').trim();
  const partnerId = (process.env.TEXTSMS_PARTNER_ID || '').trim();
  const shortcode = (process.env.TEXTSMS_SHORTCODE || '').trim() || 'TextSMS';
  const mobile = normalizePhone(phone);
  const log = await createSmsHistoryEntry({
    recipient: String(phone || ''),
    normalizedRecipient: mobile,
    message: String(message || ''),
    shortcode,
  });

  const finish = async (status, details = {}) => {
    if (log?.id) await updateSmsHistoryEntry(log.id, { status, ...details });
    return status === 'sent';
  };

  console.log(`\n[SMS] ========== SEND SMS ==========`);
  console.log(`[SMS] To: ${phone}`);
  console.log(`[SMS] Message length: ${message.length} chars`);
  console.log(`[SMS] API Key set: ${apiKey ? '✅ YES' : '❌ NO'}`);
  console.log(`[SMS] API Key length: ${apiKey.length}`);
  console.log(`[SMS] Partner ID set: ${partnerId ? '✅ YES' : '❌ NO'}`);
  console.log(`[SMS] Partner ID: ${partnerId}`);
  console.log(`[SMS] Shortcode: ${shortcode}`);

  if (!apiKey || !partnerId) {
    console.error('❌ [SMS] TEXTSMS_API_KEY or TEXTSMS_PARTNER_ID not set — cannot send SMS.');
    console.error(`[SMS] TEXTSMS_API_KEY env: ${process.env.TEXTSMS_API_KEY ? 'SET' : 'NOT SET'}`);
    console.error(`[SMS] TEXTSMS_PARTNER_ID env: ${process.env.TEXTSMS_PARTNER_ID ? 'SET' : 'NOT SET'}`);
    console.log(`[SMS] ================================\n`);
    return finish('failed', { error_message: 'TextSMS API credentials are not configured' });
  }

  console.log(`[SMS] Phone normalization: ${phone} → ${mobile}`);

  if (!mobile || mobile.length < 10) {
    console.error(`❌ [SMS] Invalid phone number after normalization: ${phone} → ${mobile}`);
    console.log(`[SMS] ================================\n`);
    return finish('failed', { error_message: 'Invalid recipient phone number' });
  }

  const payload = {
    apikey: apiKey,
    partnerID: String(partnerId),
    message,
    shortcode,
    mobile,
  };

  console.log(`[SMS] Payload ready - sending to TextSMS API...`);
  const result = await postToTextSmsApi(payload);

  if (!result) {
    console.error(`❌ [SMS] No response from TextSMS API for mobile: ${mobile}`);
    console.log(`[SMS] ================================\n`);
    return finish('failed', { error_message: 'No response from TextSMS API' });
  }

  console.log(`[SMS] Result received:`, typeof result, Object.keys(result || {}).slice(0, 5));

  const response = Array.isArray(result.responses) ? result.responses[0] : result;
  const responseCode = response?.['response-code'] ?? response?.['respose-code'] ??
    response?.response_code ?? response?.status ?? null;
  const responseDescription = response?.['response-description'] ??
    response?.response_description ?? response?.message ?? null;
  const normalizedCode = String(responseCode ?? '').trim();
  let success = ['200', '0'].includes(normalizedCode) ||
    response?.status === 'success' || response?.success === true ||
    result.status === 'success' || result.success === true;
  const providerErrorText = String(responseDescription || result.raw || result.error || '');
  const lowCredits = normalizedCode === '1004' || /1004|low.*credits|insufficient.*credits/i.test(providerErrorText);

  if (!success && typeof result.raw === 'string') {
    const rawUpper = result.raw.toUpperCase();
    success = /\bSUCCESS\b|\bOK\b/.test(rawUpper) &&
      !/\bFAIL(?:ED)?\b|\bERROR\b|\bNOT SENT\b/.test(rawUpper);
  }

  const providerMessageId = response?.messageid ?? response?.messageId ?? null;
  const errorMessage = lowCredits
    ? 'TextSMS account has low bulk SMS credits'
    : String(responseDescription || result.error || result.raw || 'TextSMS rejected the message');
  const historyDetails = {
    provider_message_id: providerMessageId === null ? null : String(providerMessageId),
    response_code: normalizedCode || null,
    response_description: responseDescription ? String(responseDescription) : null,
    provider_response: result,
    error_message: success ? null : errorMessage,
  };

  if (success) {
    console.log(`✅ [SMS] Message sent successfully → ${mobile} (Code: ${responseCode})`);
    console.log(`[SMS] ================================\n`);
    return finish('sent', historyDetails);
  }

  console.error(`❌ [SMS] TextSMS failed for ${mobile}`);
  console.error(`[SMS] Full response:`, JSON.stringify(result).substring(0, 500));
  console.log(`[SMS] ================================\n`);
  return finish('failed', historyDetails);
}

async function createSmsHistoryEntry({ recipient, normalizedRecipient, message, shortcode }) {
  if (!supabase) {
    console.error('[SMS_HISTORY] Cannot save SMS history: Supabase client is unavailable');
    return null;
  }

  try {
    const { data, error } = await supabase
      .from('sms_history')
      .insert({
        recipient,
        normalized_recipient: normalizedRecipient,
        message,
        shortcode,
        provider: 'TextSMS',
        status: 'pending',
      })
      .select('id')
      .single();

    if (error) {
      console.error('[SMS_HISTORY] Failed to save pending SMS:', error.message);
      return null;
    }
    return data;
  } catch (error) {
    console.error('[SMS_HISTORY] Failed to save pending SMS:', error.message);
    return null;
  }
}

async function updateSmsHistoryEntry(id, updates) {
  try {
    const { error } = await supabase
      .from('sms_history')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) console.error('[SMS_HISTORY] Failed to update SMS status:', error.message);
  } catch (error) {
    console.error('[SMS_HISTORY] Failed to update SMS status:', error.message);
  }
}

// ---------------------------------------------------------------------------
// Message templates
// ---------------------------------------------------------------------------

/**
 * Sent when a new user registers.
 */
async function sendWelcomeSms(phone, username) {
  const msg =
    `Welcome to BETNEXA, Cheers${username} ! ` +
    `You have successfully signed up. Deposit via M-Pesa to start betting. Good luck and welcome to the site of winners!`;
  return sendSms(phone, msg);
}

/**
 * Sent when a bet is placed successfully.
 */
async function sendBetPlacedSms(phone, betId, stake, potentialWin, newBalance) {
  const msg =
    `Confirmed Bet ${betId} successfully placed. ` +
    `Stake: KSH ${Number(stake).toFixed(0)}. ` +
    `Potential win: KSH ${Number(potentialWin).toFixed(0)}. ` +
    `Your BETNEXA balance: KSH ${Number(newBalance).toFixed(0)}.`;
  return sendSms(phone, msg);
}

/**
 * Sent when a bet is settled as Won.
 */
async function sendBetWonSms(phone, betId, amountWon) {
  const msg =
    `Congratulations! Your BETNEXA Bet ${betId} has WON! ` +
    `KSH ${Number(amountWon).toFixed(0)} added to your winnings balance. ` +
    `Withdraw anytime from your account.`;
  return sendSms(phone, msg);
}

/**
 * Sent after a deposit is confirmed (M-Pesa callback success).
 */
async function sendDepositSms(phone, amount, newBalance) {
  const msg =
    `Received a deposit of KSH ${Number(amount).toFixed(0)} on your Betnexa wallet. ` +
    `New balance: KSH ${Number(newBalance).toFixed(0)}. ` +
    `Place your bets now! on https://Betnexa.co.ke`;
  return sendSms(phone, msg);
}

/**
 * Sent when a withdrawal is initiated.
 */
async function sendWithdrawalSms(phone, amount, newBalance) {
  const balancePart = (newBalance !== undefined && newBalance !== null && !isNaN(Number(newBalance)))
    ? ` Your new account balance is KSH ${Number(newBalance).toFixed(0)}.`
    : '';
  const msg =
    `Hooray!!! Your Withdrawal of KSH ${Number(amount).toFixed(0)} at BETNEXA is being processed. ` +
    `Funds will arrive on your M-Pesa as soon as our team reviews it.${balancePart} Thanks for choosing Betnexa.`;
  return sendSms(phone, msg);
}

/**
 * Sent when a user's withdrawal account is activated.
 * If amount/newBalance are provided, include the activation payment credit details.
 */
async function sendActivationSms(phone, username, amount, newBalance) {
  const hasAmount = amount !== undefined && amount !== null && !isNaN(Number(amount));
  const hasBalance = newBalance !== undefined && newBalance !== null && !isNaN(Number(newBalance));
  const depositPart = hasAmount
    ? ` Activation payment of KSH ${Number(amount).toFixed(0)} received successfully.`
    : '';
  const balancePart = hasBalance
    ? ` New wallet balance: KSH ${Number(newBalance).toFixed(0)}.`
    : '';

  const msg =
    `Hey ${username}, your BETNEXA account has been activated successfully!` +
    `${depositPart}${balancePart} Withdrawal is now enabled on your account. ` +
    `You can now withdraw your winnings directly to M-Pesa. Login now: https://Betnexa.co.ke`;
  return sendSms(phone, msg);
}

/**
 * Sent when an admin updates a user's account balance.
 */
async function sendUserBalanceUpdateSms(phone, newBalance, updatedAt = new Date()) {
  const timestamp = new Date(updatedAt).toLocaleString('en-KE', {
    timeZone: 'Africa/Nairobi',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const msg =
    `Your BETNEXA account balance was updated on ${timestamp} EAT. ` +
    `Your new balance is KSH ${Number(newBalance).toLocaleString('en-KE', { maximumFractionDigits: 2 })}.`;
  return sendSms(phone, msg);
}

/**
 * Sent to users who have been inactive for a while (inactivity reminder cron).
 */
async function sendInactivityReminderSms(phone, username) {
  const msg =
    `Hi ${username}, we miss you at BETNEXA! ` +
    `Log in now to check today's matches and amazing odds. Big wins await! https://Betnexa.co.ke`;
  return sendSms(phone, msg);
}

/**
 * Sent to a user when their account is banned.
 */
async function sendBanSms(phone, username) {
  const msg =
    `Hi ${username}, your BETNEXA account has been suspended due to a violation of our terms and conditions. ` +
    `If you believe this is a mistake, please login your account on https://Betnexa.co.ke and reach out to support.`;
  return sendSms(phone, msg);
}

function formatAccountCreatedAt(value) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return 'Unavailable';
  return date.toLocaleString('en-GB', {
    timeZone: 'Africa/Nairobi',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
}

function formatSingleLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function formatTransactionTime(value) {
  const raw = value === null || value === undefined ? '' : String(value).trim();
  if (/^\d{14}$/.test(raw)) {
    return `${raw.slice(6, 8)}/${raw.slice(4, 6)}/${raw.slice(0, 4)}, ${raw.slice(8, 10)}:${raw.slice(10, 12)}:${raw.slice(12, 14)}`;
  }

  const date = raw ? new Date(raw) : new Date();
  const validDate = Number.isFinite(date.getTime()) ? date : new Date();
  return validDate.toLocaleString('en-GB', {
    timeZone: 'Africa/Nairobi',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
}

function buildAdminDepositMessage(userPhone, username, amount, transactionType, mpesaReceipt, {
  accountCreatedAt,
  paybillBalance,
  transactionDate,
  accountNumber,
  validC2B,
} = {}) {
  const formattedAmount = Number(amount).toFixed(0);
  const numericBalance = paybillBalance === null || paybillBalance === undefined || paybillBalance === ''
    ? NaN
    : Number(paybillBalance);
  const formattedBalance = Number.isFinite(numericBalance) && numericBalance >= 0
    ? numericBalance.toLocaleString('en-KE', { maximumFractionDigits: 2 })
    : 'Unavailable';
  const timestamp = formatTransactionTime(transactionDate);
  const normalizedType = String(transactionType || '').trim().toLowerCase();
  const formattedUsername = formatSingleLine(username) || 'Unknown';
  const formattedPhone = formatSingleLine(userPhone) || 'Unavailable';

  let typeLabel = 'DEPOSIT';
  if (normalizedType === 'activation' || normalizedType === 'withdrawal activation') {
    typeLabel = 'WITHDRAWAL ACTIVATION';
  } else if (normalizedType === 'c2b' || normalizedType === 'c2b paybill') {
    typeLabel = 'C2B';
  } else if (normalizedType === 'mismatch') {
    typeLabel = 'MISMATCH';
  } else if (normalizedType === 'priority') {
    typeLabel = 'PRIORITY FEE';
  } else if (normalizedType === 'admin-deposit') {
    typeLabel = 'ADMIN DEPOSIT';
  }

  return (
    `KSH: ${formattedAmount} ${typeLabel}!\n` +
    `User: ${formattedUsername}\n` +
    `Phone: ${formattedPhone}\n` +
    `Time: ${timestamp}\n` +
    `Code: ${mpesaReceipt ? String(mpesaReceipt).trim() : 'N/A'}\n` +
    `Account Created: ${formatAccountCreatedAt(accountCreatedAt)}\n` +
    `Paybill Balance: KSH ${formattedBalance}` +
    (accountNumber ? `\nAccount Number: ${String(accountNumber).trim()}` : '') +
    (validC2B ? '\nValid C2B' : '')
  );
}

/**
 * Sends the admin a deposit notification with the confirmed paybill balance.
 * The legacy revenue argument is retained for existing callers but is no longer included.
 */
async function sendAdminDepositNotification(userPhone, username, amount, transactionType, _legacyRevenue, mpesaReceipt, details = {}) {
  const adminPhone = process.env.ADMIN_SMS_PHONE || '0740176944';

  console.log(`\n[ADMIN_SMS] ========== ADMIN DEPOSIT NOTIFICATION ==========`);
  console.log(`[ADMIN_SMS] Admin Phone: ${adminPhone}`);
  console.log(`[ADMIN_SMS] User Phone: ${userPhone}`);
  console.log(`[ADMIN_SMS] Username: ${username}`);
  console.log(`[ADMIN_SMS] Amount: KSH ${Number(amount).toFixed(0)}`);
  console.log(`[ADMIN_SMS] Transaction Type: ${transactionType}`);
  console.log(`[ADMIN_SMS] M-Pesa Receipt: ${mpesaReceipt || 'N/A'}`);

  const msg = buildAdminDepositMessage(userPhone, username, amount, transactionType, mpesaReceipt, details);
  console.log(`[ADMIN_SMS] Message prepared (${msg.length} chars)`);
  console.log(`[ADMIN_SMS] FULL MESSAGE:\n${msg}`);
  console.log(`[ADMIN_SMS] Sending to: ${adminPhone}`);
  
  try {
    const result = await sendSms(adminPhone, msg);
    console.log(`[ADMIN_SMS] ✅ sendSms returned: ${result}`);
    if (result) {
      console.log(`[ADMIN_SMS] ✅ SUCCESS - Admin notification SMS sent to ${adminPhone}`);
    } else {
      console.error(`[ADMIN_SMS] ❌ FAILED - sendSms returned false`);
    }
    console.log(`[ADMIN_SMS] ====================================================\n`);
    return result;
  } catch (err) {
    console.error(`[ADMIN_SMS] ❌ EXCEPTION:`, err.message);
    console.error(`[ADMIN_SMS] Stack:`, err.stack);
    console.log(`[ADMIN_SMS] ====================================================\n`);
    return false;
  }
}

/**
 * Fetch the remaining SMS unit/credit balance from the TextSMS dashboard account.
 * @returns {Promise<{ success: boolean, balance?: number, raw?: any, error?: string }>}
 */
async function getSmsBalance() {
  const apiKey = (process.env.TEXTSMS_API_KEY || '').trim();
  const partnerId = (process.env.TEXTSMS_PARTNER_ID || '').trim();

  if (!apiKey || !partnerId) {
    return { success: false, error: 'TEXTSMS_API_KEY or TEXTSMS_PARTNER_ID not set' };
  }

  const payload = {
    apikey: apiKey,
    partnerID: String(partnerId),
  };

  const result = await postToTextSmsApi(payload, TEXTSMS_BALANCE_PATH);

  if (!result) {
    return { success: false, error: 'No response from TextSMS API' };
  }

  if (result.parseError) {
    return { success: false, error: 'Failed to parse TextSMS API response', raw: result.raw };
  }

  // The exact field name isn't documented; probe the likely candidates,
  // checking both the top level and a possible `responses[0]` wrapper.
  const candidateSources = [result, ...(Array.isArray(result.responses) ? result.responses : [])];
  const candidateKeys = ['balance', 'credit', 'credits', 'creditBalance', 'credit_balance', 'sms_balance', 'smsBalance'];

  for (const source of candidateSources) {
    if (!source || typeof source !== 'object') continue;
    for (const key of candidateKeys) {
      if (source[key] !== undefined && source[key] !== null && !isNaN(Number(source[key]))) {
        return { success: true, balance: Number(source[key]), raw: result };
      }
    }
  }

  console.warn('[SMS] getSmsBalance: no recognizable balance field in response:', JSON.stringify(result).substring(0, 300));
  return { success: false, error: 'Balance field not found in TextSMS response', raw: result };
}

module.exports = {
  sendSms,
  sendWelcomeSms,
  sendBetPlacedSms,
  sendBetWonSms,
  sendDepositSms,
  sendWithdrawalSms,
  sendActivationSms,
  sendUserBalanceUpdateSms,
  sendInactivityReminderSms,
  sendBanSms,
  buildAdminDepositMessage,
  sendAdminDepositNotification,
  getSmsBalance,
};
