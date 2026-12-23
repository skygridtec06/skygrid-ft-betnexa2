/**
 * Callback Routes
 * Handles Daraja payment callbacks
 */

const express = require('express');
const router = express.Router();
const supabase = require('../services/database.js');
const paymentCache = require('../services/paymentCache.js');
const { ensureAdminDarajaTestFunding } = require('../services/adminDarajaTestFundingService');
const { ensureUserDarajaFunding, persistUserDarajaTerminalStatus } = require('../services/userDarajaFundingService');
const { sendDepositSms, sendAdminDepositNotification } = require('../services/smsService.js');
const { completeAdminDepositNotification } = require('../services/adminDepositNotificationService');
const { requestAccountBalanceQuery } = require('../services/darajaB2CService');
const { findUserByBetnexaId, findUserByPhoneNumber } = require('../services/betnexaIdService.js');
const { getC2bPayerPhone } = require('../utils/c2bPhoneUtils.js');

// PayHero callback endpoint has been removed - all deposits now use Daraja (Safaricom direct)

async function requestC2BBalanceRefresh(mpesaReceipt) {
  try {
    await requestAccountBalanceQuery({
      remarks: `C2B ${mpesaReceipt || 'deposit'}`.substring(0, 100),
    });
  } catch (error) {
    console.error('[C2B] Could not request a paybill balance refresh:', error.message);
  }
}

router.post('/daraja-admin-test', async (req, res) => {
  try {
    const stkCallback = req.body?.Body?.stkCallback || req.body?.stkCallback || req.body;
    const checkoutRequestId = stkCallback?.CheckoutRequestID;
    const merchantRequestId = stkCallback?.MerchantRequestID;
    const resultCode = stkCallback?.ResultCode;
    const resultDesc = stkCallback?.ResultDesc;
    const metadataItems = Array.isArray(stkCallback?.CallbackMetadata?.Item)
      ? stkCallback.CallbackMetadata.Item
      : [];

    const metadata = metadataItems.reduce((acc, item) => {
      if (item?.Name) {
        acc[item.Name] = item.Value;
      }
      return acc;
    }, {});

    console.log('\n🔔 Daraja Admin Test Callback Received:', JSON.stringify(req.body, null, 2));

    // Respond to Safaricom immediately — prevents timeout and retry loops
    res.json({ ResponseCode: '00000000', ResponseDesc: 'Accepted' });

    if (checkoutRequestId) {
      const isCancelled = `${resultCode}` === '1032' || /cancel|insufficient\s*funds|balance\s+is\s+insufficient/i.test(`${resultDesc || ''}`);
      const normalizedStatus = `${resultCode}` === '0'
        ? 'Success'
        : (isCancelled ? 'Cancelled' : 'Failed');

      paymentCache.storeCallback(checkoutRequestId, {
        status: normalizedStatus,
        resultCode,
        resultDesc,
        merchantRequestId,
        mpesaReceipt: metadata.MpesaReceiptNumber || null,
        amount: metadata.Amount || null,
        phoneNumber: metadata.PhoneNumber || null,
        transactionDate: metadata.TransactionDate || null,
      });

      if (normalizedStatus === 'Success') {
        const fundingResult = await ensureAdminDarajaTestFunding({
          checkoutRequestId,
          mpesaReceipt: metadata.MpesaReceiptNumber || null,
          resultCode,
          resultDesc,
          amount: metadata.Amount || null,
          phoneNumber: metadata.PhoneNumber || null,
          transactionDate: metadata.TransactionDate || null,
        });

        if (!fundingResult.success) {
          console.error('Admin Daraja test funding error:', fundingResult.error || 'Unknown funding error');
        }
      }
    }
  } catch (error) {
    console.error('Daraja admin test callback error:', error.message || error);
    if (!res.headersSent) {
      res.status(200).json({ ResponseCode: '00000000', ResponseDesc: 'Accepted with error' });
    }
  }
});

/**
 * POST /api/callbacks/daraja-user
 * Receive Daraja callbacks for user deposits, activation fees, and priority fees.
 */
router.post('/daraja-user', async (req, res) => {
  try {
    const stkCallback = req.body?.Body?.stkCallback || req.body?.stkCallback || req.body;
    const checkoutRequestId = stkCallback?.CheckoutRequestID;
    const merchantRequestId = stkCallback?.MerchantRequestID;
    const resultCode = stkCallback?.ResultCode;
    const resultDesc = stkCallback?.ResultDesc;
    const metadataItems = Array.isArray(stkCallback?.CallbackMetadata?.Item)
      ? stkCallback.CallbackMetadata.Item
      : [];

    const metadata = metadataItems.reduce((acc, item) => {
      if (item?.Name) acc[item.Name] = item.Value;
      return acc;
    }, {});

    console.log('\n🔔 Daraja User Callback Received:', JSON.stringify(req.body, null, 2));

    // Respond to Safaricom immediately — prevents their timeout (8s) and retry loops
    // Vercel keeps the async handler alive until the Promise resolves, so processing continues.
    res.json({ ResponseCode: '00000000', ResponseDesc: 'Accepted' });

    if (checkoutRequestId) {
      const isCancelled = `${resultCode}` === '1032'
        || /cancel|insufficient\s*funds|balance\s+is\s+insufficient/i.test(`${resultDesc || ''}`);
      const normalizedStatus = `${resultCode}` === '0'
        ? 'Success'
        : (isCancelled ? 'Cancelled' : 'Failed');

      paymentCache.storeCallback(checkoutRequestId, {
        status: normalizedStatus,
        resultCode,
        resultDesc,
        merchantRequestId,
        mpesaReceipt: metadata.MpesaReceiptNumber || null,
        amount: metadata.Amount || null,
        phoneNumber: metadata.PhoneNumber || null,
        transactionDate: metadata.TransactionDate || null,
      });

      if (normalizedStatus === 'Success') {
        const fundingResult = await ensureUserDarajaFunding({
          checkoutRequestId,
          mpesaReceipt: metadata.MpesaReceiptNumber || null,
          resultCode,
          resultDesc,
          amount: metadata.Amount || null,
          phoneNumber: metadata.PhoneNumber || null,
          transactionDate: metadata.TransactionDate || null,
        });

        if (!fundingResult.success) {
          console.error('User Daraja funding error in callback:', fundingResult.error || 'Unknown error');
        } else {
          console.log(`✅ User Daraja callback: Credited KSH ${fundingResult.creditedAmount} to user ${fundingResult.userId}. New balance: ${fundingResult.newBalance}`);
        }
      } else {
        const terminalStatus = normalizedStatus === 'Cancelled' ? 'cancelled' : 'failed';
        const terminalResult = await persistUserDarajaTerminalStatus({
          checkoutRequestId,
          status: terminalStatus,
          resultCode,
          resultDesc,
          mpesaReceipt: metadata.MpesaReceiptNumber || null,
          amount: metadata.Amount || null,
          phoneNumber: metadata.PhoneNumber || null,
          transactionDate: metadata.TransactionDate || null,
        });

        if (!terminalResult.success) {
          console.error('User Daraja terminal status persist error:', terminalResult.error || 'Unknown error');
        } else {
          console.log(`✅ User Daraja callback: Marked transaction as ${terminalStatus} for checkout ${checkoutRequestId}`);
        }
      }
    }
  } catch (error) {
    console.error('Daraja user callback error:', error.message || error);
    if (!res.headersSent) {
      res.status(200).json({ ResponseCode: '00000000', ResponseDesc: 'Accepted with error' });
    }
  }
});

// ─────────────────────────────────────────────────────────────────
// B2C (SEND MONEY) + ACCOUNT BALANCE CALLBACKS
// ─────────────────────────────────────────────────────────────────

router.post('/b2c/timeout', async (req, res) => {
  console.warn('⌛ [B2C] Queue timeout callback:', JSON.stringify(req.body));
  res.json({ ResponseCode: '00000000', ResponseDesc: 'Accepted' });
  try {
    const originatorConversationId = req.body?.Result?.OriginatorConversationID;
    if (originatorConversationId && supabase) {
      await supabase
        .from('b2c_transactions')
        .update({ status: 'failed', result_description: 'Timed out', completed_at: new Date().toISOString() })
        .eq('originator_conversation_id', originatorConversationId);
    }
  } catch (error) {
    console.error('❌ [B2C] Timeout handling error:', error.message);
  }
});

router.post('/b2c/result', async (req, res) => {
  console.log('🔔 [B2C] Result callback:', JSON.stringify(req.body));
  res.json({ ResponseCode: '00000000', ResponseDesc: 'Accepted' });
  try {
    const result = req.body?.Result;
    if (!result || !supabase) return;

    const originatorConversationId = result.OriginatorConversationID;
    const resultCode = result.ResultCode;
    const resultDescription = `${resultCode}` === '504'
      ? '504 error: Safaricom blocked transaction, user MMWANZIA is blocked'
      : result.ResultDesc;
    const resultParams = result.ResultParameters?.ResultParameter || [];
    const getParam = (key) => resultParams.find((p) => p.Key === key)?.Value;

    await supabase
      .from('b2c_transactions')
      .update({
        status: `${resultCode}` === '0' ? 'completed' : 'failed',
        result_code: `${resultCode}`,
        result_description: resultDescription,
        mpesa_transaction_id: result.TransactionID || getParam('TransactionReceipt') || null,
        recipient_mpesa_name: getParam('ReceiverPartyPublicName') || null,
        completed_at: new Date().toISOString(),
      })
      .eq('originator_conversation_id', originatorConversationId);
  } catch (error) {
    console.error('❌ [B2C] Result handling error:', error.message);
  }
});

router.post('/accountbalance/timeout', (req, res) => {
  console.warn('⌛ [AccountBalance] Queue timeout callback:', JSON.stringify(req.body));
  res.json({ ResponseCode: '00000000', ResponseDesc: 'Accepted' });
});

router.post('/accountbalance/result', async (req, res) => {
  console.log('🔔 [AccountBalance] Result callback:', JSON.stringify(req.body));
  res.json({ ResponseCode: '00000000', ResponseDesc: 'Accepted' });
  try {
    const result = req.body?.Result;
    if (!result || !supabase) return;
    if (`${result.ResultCode}` !== '0') {
      console.warn('⚠️ [AccountBalance] Query failed:', result.ResultDesc);
      return;
    }

    const resultParams = result.ResultParameters?.ResultParameter;
    const accountBalance = Array.isArray(resultParams)
      ? resultParams.find((parameter) => parameter.Key === 'AccountBalance')?.Value
      : null;
    const rawBalances = typeof accountBalance === 'string' ? accountBalance : '';
    if (!rawBalances.trim()) {
      throw new Error('Daraja account balance callback did not contain AccountBalance data');
    }

    const accounts = {};
    rawBalances.split('&').forEach((entry) => {
      const parts = entry.split('|').map((part) => part.trim());
      const label = parts[0];
      const available = Number.parseFloat(parts[2]);
      if (label && parts[1] && Number.isFinite(available)) {
        accounts[label] = { currency: parts[1], available };
      }
    });

    const utilityAccount = Object.entries(accounts)
      .find(([name]) => name.toLowerCase() === 'utility account')?.[1];
    if (!utilityAccount) {
      throw new Error('Daraja account balance callback did not contain Utility Account');
    }

    const snapshot = {
      accounts,
      utilityAvailable: utilityAccount.available,
      fetchedAt: new Date().toISOString(),
    };

    const { error: saveError } = await supabase
      .from('settings')
      .upsert({ setting_key: 'mpesa_paybill_balance_snapshot', setting_value: JSON.stringify(snapshot), data_type: 'json' }, { onConflict: 'setting_key' });
    if (saveError) throw saveError;
    console.log('✅ [AccountBalance] Stored latest paybill balance snapshot');

    const notificationResult = await completeAdminDepositNotification({
      originatorConversationId: result.OriginatorConversationID,
      conversationId: result.ConversationID,
      paybillBalance: utilityAccount.available,
    });
    if (notificationResult.found && notificationResult.sent) {
      console.log('✅ [AccountBalance] Sent admin deposit notification with confirmed paybill balance');
    }
  } catch (error) {
    console.error('❌ [AccountBalance] Result handling error:', error.message);
  }
});

// ─────────────────────────────────────────────────────────────────
// C2B (CUSTOMER TO BUSINESS) OFFLINE PAYMENT CALLBACKS
// ─────────────────────────────────────────────────────────────────

/**
 * POST /api/callbacks/c2b-validation
 * Safaricom sends this BEFORE completing the transaction.
 * We validate the account number (BETNEXA ID) exists.
 */
router.post('/c2b-validation', async (req, res) => {
  try {
    console.log('\n🔔 [C2B VALIDATION] Request received:', JSON.stringify(req.body, null, 2));

    const payload = req.body?.Body || req.body || {};
    const { BillRefNumber, InvoiceNumber, TransAmount, Amount, MSISDN, TransID } = payload;
    const accountNumber = String(BillRefNumber || InvoiceNumber || '').replace(/\s+/g, '').toUpperCase();
    const amount = parseFloat(TransAmount ?? Amount) || 0;
    if (amount < 1) {
      console.log(`❌ [C2B VALIDATION] Invalid amount: ${amount}`);
      return res.json({ ResultCode: 'C2B00013', ResultDesc: 'Invalid Amount' });
    }

    // Do not reject an otherwise valid payment because the account cannot be
    // matched. Confirmation must arrive so the payment can be stored for review.
    const user = accountNumber
      ? await findUserByBetnexaId(accountNumber)
      : await findUserByPhoneNumber(MSISDN);
    if (!user) {
      console.warn(`⚠️ [C2B VALIDATION] Unmatched account "${accountNumber}" or phone "${MSISDN}". Accepting for manual review.`);
    } else {
      console.log(`✅ [C2B VALIDATION] Valid - User: ${user.username}, BETNEXA ID: ${accountNumber}, Amount: ${amount}, Phone: ${MSISDN}, TransID: ${TransID}`);
    }

    // Accept the transaction
    return res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
  } catch (error) {
    console.error('❌ [C2B VALIDATION] Error:', error.message);
    // Accept on error to avoid blocking payments
    return res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
  }
});

/**
 * POST /api/callbacks/c2b-confirmation
 * Safaricom sends this AFTER the transaction is completed.
 * We credit the user's account and record the transaction.
 */
router.post('/c2b-confirmation', async (req, res) => {
  try {
    console.log('\n🔔 [C2B CONFIRMATION] Payment received:', JSON.stringify(req.body, null, 2));

    const payload = req.body?.Body || req.body || {};
    const {
      TransactionType,
      TransID,
      TransTime,
      TransAmount,
      BusinessShortCode,
      BillRefNumber,
      InvoiceNumber,
      OrgAccountBalance,
      ThirdPartyTransID,
      MSISDN,
      FirstName,
      MiddleName,
      LastName,
      Amount,
    } = payload;

    const accountNumber = String(BillRefNumber || InvoiceNumber || '').replace(/\s+/g, '').toUpperCase();
    const amount = parseFloat(TransAmount ?? Amount) || 0;
    const rawOrgAccountBalance = String(OrgAccountBalance ?? '').replace(/,/g, '').trim();
    const orgAccountBalance = /^\d+(?:\.\d+)?$/.test(rawOrgAccountBalance)
      ? Number(rawOrgAccountBalance)
      : NaN;
    const hasConfirmedOrgBalance = Number.isFinite(orgAccountBalance) && orgAccountBalance >= 0;
    let phoneNumber = '';
    try {
      phoneNumber = await getC2bPayerPhone(payload, supabase) || String(MSISDN || '');
    } catch (phoneLookupError) {
      console.error('❌ [C2B] Could not resolve callback MSISDN:', phoneLookupError.message);
      phoneNumber = String(MSISDN || '');
    }
    const mpesaReceipt = TransID || '';
    const payerName = [FirstName, MiddleName, LastName].filter(Boolean).join(' ');

    console.log(`📋 [C2B] Account: ${accountNumber}, Amount: KSH ${amount}, Phone: ${phoneNumber}, Receipt: ${mpesaReceipt}, Payer: ${payerName}`);

    if (amount <= 0) {
      console.log('❌ [C2B CONFIRMATION] Invalid data - skipping');
      return res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
    }

    const externalRef = `C2B-${mpesaReceipt}`;

    // Idempotency check - don't process same TransID or duplicate external reference twice
    const { data: existingReceiptTx } = await supabase
      .from('transactions')
      .select('id, status')
      .eq('mpesa_receipt', mpesaReceipt)
      .maybeSingle();

    const { data: existingExtTx } = await supabase
      .from('transactions')
      .select('id, status')
      .eq('external_reference', externalRef)
      .maybeSingle();

    if ((existingReceiptTx && existingReceiptTx.status === 'completed') ||
        (existingExtTx && existingExtTx.status === 'completed')) {
      console.log(`⚠️ [C2B] Transaction ${mpesaReceipt} already processed - idempotency guard`);
      return res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
    }

    // A supplied account reference must match exactly; only fall back to phone
    // lookup when Safaricom did not provide an account reference.
    const user = accountNumber
      ? await findUserByBetnexaId(accountNumber)
      : await findUserByPhoneNumber(phoneNumber);

    if (!user) {
      console.error(`❌ [C2B CONFIRMATION] No account matched BETNEXA ID "${accountNumber}" or phone "${phoneNumber}". Cannot credit.`);
      // Keep unmatched receipts separate because transactions require a user_id.
      try {
        const mismatch = {
          transaction_id: `C2B-UNMATCHED-${mpesaReceipt}`,
          mpesa_receipt: mpesaReceipt || null,
          account_reference: accountNumber || null,
          phone_number: phoneNumber || null,
          amount,
          payer_name: payerName || null,
          transaction_type: TransactionType || null,
          business_short_code: BusinessShortCode || null,
          transaction_time: TransTime || null,
          raw_payload: payload,
          created_at: new Date().toISOString(),
        };
        const { error: mismatchInsertError } = await supabase
          .from('c2b_mismatches')
          .upsert(mismatch, { onConflict: 'transaction_id' });

        if (mismatchInsertError) {
          console.error('❌ Failed to persist unmatched C2B payment:', mismatchInsertError.message);
          return res.status(500).json({ ResultCode: '1', ResultDesc: 'Unable to record unmatched payment' });
        } else {
          console.log(`✅ [C2B] Unmatched payment stored for admin review: ${mpesaReceipt}`);
        }
      } catch (logErr) {
        console.error('❌ Failed to log unmatched C2B transaction:', logErr.message);
        return res.status(500).json({ ResultCode: '1', ResultDesc: 'Unable to record unmatched payment' });
      }

      try {
        const smsSent = await sendAdminDepositNotification(
          phoneNumber || 'Unavailable',
          payerName || 'Unmatched C2B payer',
          amount,
          'mismatch',
          null,
          mpesaReceipt,
          {
            accountNumber: accountNumber || 'Unavailable',
            paybillBalance: hasConfirmedOrgBalance ? orgAccountBalance : null,
            transactionDate: TransTime,
            validC2B: true,
          },
        );
        if (!smsSent) console.error('[C2B] Admin mismatch notification SMS failed');
      } catch (notificationError) {
        console.error('[C2B] Could not send admin mismatch notification:', notificationError.message);
      }

      if (!hasConfirmedOrgBalance) await requestC2BBalanceRefresh(mpesaReceipt);
      return res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
    }

    console.log(`✅ [C2B] User found: ${user.username} (ID: ${user.id})`);

    // Credit the user's balance
    const prevBalance = parseFloat(user.account_balance) || 0;
    const prevStakeable = parseFloat(user.stakeable_balance) || 0;
    const newBalance = prevBalance + amount;
    const newStakeable = prevStakeable + amount;

    const { error: updateError } = await supabase
      .from('users')
      .update({
        account_balance: newBalance,
        stakeable_balance: newStakeable,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id);

    if (updateError) {
      console.error(`❌ [C2B] Failed to update balance for user ${user.id}:`, updateError.message);
      return res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
    }

    console.log(`✅ [C2B] Balance updated: KSH ${prevBalance} → KSH ${newBalance} (stakeable: ${prevStakeable} → ${newStakeable})`);

    // Record or update the transaction
    try {
      const { data: existingTx } = await supabase
        .from('transactions')
        .select('id, status')
        .or(`mpesa_receipt.eq.${mpesaReceipt},external_reference.eq.${externalRef}`)
        .maybeSingle();

      if (existingTx) {
        if (existingTx.status === 'completed') {
          console.log(`⚠️ [C2B] Existing transaction already completed: ${externalRef}`);
        } else {
          const { error: updateError } = await supabase
            .from('transactions')
            .update({
              status: 'completed',
              balance_before: prevBalance,
              balance_after: newBalance,
              mpesa_receipt: mpesaReceipt,
              description: `Offline M-Pesa deposit via Paybill (Account: ${accountNumber}, Payer: ${payerName})`,
              updated_at: new Date().toISOString(),
              completed_at: new Date().toISOString()
            })
            .eq('id', existingTx.id);

          if (updateError) {
            console.error('⚠️ [C2B] Failed to update existing transaction record:', updateError.message);
          } else {
            console.log(`✅ [C2B] Existing transaction updated to completed: ${externalRef}`);
          }
        }
      } else {
        const { error: insertError } = await supabase.from('transactions').insert({
          transaction_id: externalRef,
          user_id: user.id,
          type: 'deposit',
          amount,
          balance_before: prevBalance,
          balance_after: newBalance,
          status: 'completed',
          method: 'M-Pesa C2B Paybill',
          phone_number: phoneNumber,
          mpesa_receipt: mpesaReceipt,
          external_reference: externalRef,
          description: `Offline M-Pesa deposit via Paybill (Account: ${accountNumber}, Payer: ${payerName})`,
          created_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
        });
        if (insertError) {
          console.error(`❌ [C2B] Failed to create transaction record ${externalRef}:`, insertError.message);
        } else {
          console.log(`✅ [C2B] Transaction record created: ${externalRef}`);
        }
      }
    } catch (txErr) {
      console.error('⚠️ [C2B] Failed to create/update transaction record:', txErr.message);
    }

    // Create or update deposit record for consistency
    try {
      const { data: existingDeposit } = await supabase
        .from('deposits')
        .select('id, status')
        .eq('external_reference', externalRef)
        .maybeSingle();

      if (existingDeposit) {
        if (existingDeposit.status === 'completed') {
          console.log(`⚠️ [C2B] Existing deposit record already completed: ${externalRef}`);
        } else {
          const { error: updateDepositError } = await supabase
            .from('deposits')
            .update({
              status: 'completed',
              method: 'M-Pesa C2B Paybill',
              description: `Offline deposit - Account: ${accountNumber}, Payer: ${payerName}`,
              mpesa_receipt: mpesaReceipt,
              updated_at: new Date().toISOString()
            })
            .eq('id', existingDeposit.id);

          if (updateDepositError) {
            console.warn('⚠️ [C2B] Failed to update existing deposit record:', updateDepositError.message);
          } else {
            console.log(`✅ [C2B] Existing deposit record updated to completed: ${externalRef}`);
          }
        }
      } else {
        const { error: insertDepositError } = await supabase.from('deposits').insert({
          user_id: user.id,
          amount,
          phone_number: phoneNumber,
          external_reference: externalRef,
          status: 'completed',
          method: 'M-Pesa C2B Paybill',
          description: `Offline deposit - Account: ${accountNumber}, Payer: ${payerName}`,
          mpesa_receipt: mpesaReceipt,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        if (insertDepositError) {
          console.error(`❌ [C2B] Failed to create deposit record ${externalRef}:`, insertDepositError.message);
        } else {
          console.log(`✅ [C2B] Deposit record created`);
        }
      }
    } catch (depErr) {
      console.warn('⚠️ [C2B] Failed to create/update deposit record:', depErr.message);
    }

    // Send SMS notification to user (fire-and-forget)
    try {
      sendDepositSms(user.phone_number, amount, newBalance).catch(() => {});
    } catch (_) {}

    // Send the C2B notification from the confirmation callback; the account-balance
    // result is asynchronous and must not gate delivery.
    try {
      const smsSent = await sendAdminDepositNotification(
        user.phone_number,
        user.username || 'Unknown',
        amount,
        'C2B',
        null,
        mpesaReceipt,
        {
          accountCreatedAt: user.created_at,
          accountNumber,
          paybillBalance: hasConfirmedOrgBalance ? orgAccountBalance : null,
          transactionDate: TransTime,
          validC2B: true,
        },
      );
      if (!smsSent) console.error('[C2B] Admin deposit notification SMS failed');

      if (hasConfirmedOrgBalance) {
        const { error: snapshotError } = await supabase
          .from('settings')
          .upsert({
            setting_key: 'mpesa_paybill_balance_snapshot',
            setting_value: JSON.stringify({
              accounts: { 'Utility Account': { currency: 'KES', available: orgAccountBalance } },
              utilityAvailable: orgAccountBalance,
              fetchedAt: new Date().toISOString(),
            }),
            data_type: 'json',
          }, { onConflict: 'setting_key' });
        if (snapshotError) {
          console.error('[C2B] Failed to update cached paybill balance from confirmation:', snapshotError.message);
        }
      }
    } catch (notificationError) {
      console.error('[C2B] Could not send admin deposit notification:', notificationError.message);
    }
    if (!hasConfirmedOrgBalance) await requestC2BBalanceRefresh(mpesaReceipt);

    console.log(`✅ [C2B CONFIRMATION] Complete - ${user.username} credited KSH ${amount}. New balance: KSH ${newBalance}`);
    return res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
  } catch (error) {
    console.error('❌ [C2B CONFIRMATION] Error:', error.message);
    // Always return success to Safaricom to acknowledge
    return res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
  }
});

module.exports = router;
