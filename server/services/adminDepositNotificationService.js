const supabase = require('./database');
const { requestAccountBalanceQuery } = require('./darajaB2CService');
const { sendAdminDepositNotification } = require('./smsService');

const PENDING_NOTIFICATION_PREFIX = 'pending_admin_deposit_balance:';

function getPendingNotificationKey(correlationId) {
  return `${PENDING_NOTIFICATION_PREFIX}${correlationId}`;
}

async function queueAdminDepositNotification({
  userId,
  userPhone,
  username,
  amount,
  transactionType,
  mpesaReceipt,
  accountCreatedAt,
  transactionDate,
}) {
  if (!supabase) throw new Error('Database not initialized');

  const balanceRequest = await requestAccountBalanceQuery({
    remarks: `Deposit ${mpesaReceipt || userId}`.substring(0, 100),
  });
  const correlationId = balanceRequest.originatorConversationId || balanceRequest.conversationId;
  if (!correlationId) {
    throw new Error('Safaricom did not return an account-balance query ID');
  }

  const notification = {
    userId,
    userPhone,
    username,
    amount,
    transactionType,
    mpesaReceipt: mpesaReceipt || null,
    accountCreatedAt: accountCreatedAt || null,
    transactionDate: transactionDate || null,
    queuedAt: new Date().toISOString(),
  };
  const { error } = await supabase
    .from('settings')
    .upsert({
      setting_key: getPendingNotificationKey(correlationId),
      setting_value: JSON.stringify(notification),
      data_type: 'json',
    }, { onConflict: 'setting_key' });
  if (error) throw new Error(`Failed to store pending admin deposit notification: ${error.message}`);

  console.log(`[ADMIN_SMS] Waiting for Safaricom balance callback for deposit ${mpesaReceipt || userId}`);
}

async function completeAdminDepositNotification({ originatorConversationId, conversationId, paybillBalance }) {
  if (!supabase) throw new Error('Database not initialized');
  if (!Number.isFinite(Number(paybillBalance)) || Number(paybillBalance) < 0) {
    throw new Error('A valid Safaricom paybill balance is required for the admin deposit SMS');
  }

  const correlationIds = [...new Set([originatorConversationId, conversationId].filter(Boolean))];
  for (const correlationId of correlationIds) {
    const settingKey = getPendingNotificationKey(correlationId);
    const { data, error } = await supabase
      .from('settings')
      .select('setting_value')
      .eq('setting_key', settingKey)
      .maybeSingle();
    if (error) throw new Error(`Failed to load pending admin deposit notification: ${error.message}`);
    if (!data) continue;

    const notification = typeof data.setting_value === 'string'
      ? JSON.parse(data.setting_value)
      : data.setting_value;
    const sent = await sendAdminDepositNotification(
      notification.userPhone,
      notification.username,
      notification.amount,
      notification.transactionType,
      null,
      notification.mpesaReceipt,
      {
        accountCreatedAt: notification.accountCreatedAt,
        paybillBalance: Number(paybillBalance),
        transactionDate: notification.transactionDate,
      },
    );
    if (!sent) {
      console.error(`[ADMIN_SMS] Failed to send deposit notification for ${notification.mpesaReceipt || notification.userId}`);
      return { found: true, sent: false };
    }

    const { error: deleteError } = await supabase
      .from('settings')
      .delete()
      .eq('setting_key', settingKey);
    if (deleteError) {
      console.error(`[ADMIN_SMS] Sent notification but could not remove pending record ${settingKey}: ${deleteError.message}`);
    }
    return { found: true, sent: true };
  }

  return { found: false, sent: false };
}

module.exports = {
  queueAdminDepositNotification,
  completeAdminDepositNotification,
};
