const supabase = require('./database');
const { sendSms } = require('./smsService.js');

class BetSmsServiceError extends Error {
  constructor(statusCode, message, details) {
    super(message);
    this.name = 'BetSmsServiceError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

async function sendBetDetailsSms({
  betId,
  adminId,
  adminPhone,
  db = supabase,
  sendSmsFn = sendSms,
  scheduledExecution = false,
}) {
  if (!betId) {
    throw new BetSmsServiceError(400, 'betId is required');
  }

  const { data: bet, error: betError } = await db
    .from('bets')
    .select('id, bet_id, user_id, stake, potential_win, total_odds, status, created_at')
    .eq('id', betId)
    .single();

  if (betError || !bet) {
    throw new BetSmsServiceError(404, 'Bet not found');
  }

  const betRef = bet.bet_id || bet.id;
  const previousStatus = String(bet.status || 'Open');
  const currentStatus = 'Won';
  const payoutAmount = Number(bet.potential_win || 0);

  const { data: priorTrigger, error: triggerError } = await db
    .from('admin_logs')
    .select('id')
    .eq('action', 'send_bet_sms')
    .eq('target_type', 'bet')
    .eq('target_id', bet.id)
    .limit(1)
    .maybeSingle();

  if (triggerError) {
    throw new BetSmsServiceError(500, 'Failed to check whether the bet SMS was already triggered', triggerError.message);
  }

  const alreadyTriggered = Boolean(priorTrigger);
  if (scheduledExecution && alreadyTriggered) {
    return { success: true, alreadyTriggered: true, skipped: true, reason: 'Bet SMS was already triggered.' };
  }
  if (scheduledExecution && previousStatus.toLowerCase() === 'lost') {
    return { success: true, skipped: true, reason: 'Bet is no longer eligible for a scheduled win SMS.' };
  }

  let phoneNumber = null;
  let username = 'Customer';
  let updatedBalance = null;
  let updatedWinningsBalance = null;
  let creditApplied = false;

  if (bet.user_id) {
    const { data: userRow } = await db
      .from('users')
      .select('phone_number, username, account_balance')
      .eq('id', bet.user_id)
      .maybeSingle();
    phoneNumber = userRow?.phone_number || null;
    username = userRow?.username || username;
    if (userRow?.account_balance !== undefined && userRow?.account_balance !== null) {
      updatedBalance = Number(userRow.account_balance || 0);
    }
  }

  if (!phoneNumber && bet.user_id) {
    const { data: txWithPhone } = await db
      .from('transactions')
      .select('phone_number')
      .eq('user_id', bet.user_id)
      .not('phone_number', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    phoneNumber = txWithPhone?.phone_number || null;
  }

  const shouldCredit = !alreadyTriggered &&
    previousStatus.toLowerCase() !== 'won' &&
    Boolean(bet.user_id) &&
    payoutAmount > 0;

  if (shouldCredit) {
    let { data: userForCredit, error: userCreditErr } = await db
      .from('users')
      .select('account_balance, winnings_balance, total_winnings')
      .eq('id', bet.user_id)
      .single();

    if (userCreditErr && `${userCreditErr.message || ''}`.includes('winnings_balance')) {
      const fallbackUserResult = await db
        .from('users')
        .select('account_balance, total_winnings')
        .eq('id', bet.user_id)
        .single();
      userForCredit = fallbackUserResult.data;
      userCreditErr = fallbackUserResult.error;
    }

    if (userCreditErr || !userForCredit) {
      throw new BetSmsServiceError(500, 'Failed to fetch user for payout', userCreditErr?.message);
    }

    const currentBalance = Number(userForCredit.account_balance || 0);
    const nextBalance = currentBalance + payoutAmount;
    const currentWinnings = Number(userForCredit.winnings_balance ?? userForCredit.total_winnings ?? 0) || 0;
    const nextWinningsBalance = currentWinnings + payoutAmount;
    const totalWinnings = Number(userForCredit.total_winnings || 0) + payoutAmount;
    const userBalanceUpdate = {
      account_balance: nextBalance,
      winnings_balance: nextWinningsBalance,
      total_winnings: totalWinnings,
      updated_at: new Date().toISOString(),
    };

    let { error: balanceError } = await db
      .from('users')
      .update(userBalanceUpdate)
      .eq('id', bet.user_id);

    if (balanceError && `${balanceError.message || ''}`.includes('winnings_balance')) {
      const fallbackUpdate = { ...userBalanceUpdate };
      delete fallbackUpdate.winnings_balance;
      const fallbackResult = await db
        .from('users')
        .update(fallbackUpdate)
        .eq('id', bet.user_id);
      balanceError = fallbackResult.error;
    }

    if (balanceError) {
      throw new BetSmsServiceError(500, 'Failed to apply payout', balanceError.message);
    }

    const betSettlementUpdate = {
      status: currentStatus,
      amount_won: payoutAmount,
      settled_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    let { error: betUpdateError } = await db
      .from('bets')
      .update(betSettlementUpdate)
      .eq('id', bet.id);

    if (betUpdateError && `${betUpdateError.message || ''}`.includes('amount_won')) {
      const fallbackSettlementUpdate = { ...betSettlementUpdate };
      delete fallbackSettlementUpdate.amount_won;
      const fallbackResult = await db
        .from('bets')
        .update(fallbackSettlementUpdate)
        .eq('id', bet.id);
      betUpdateError = fallbackResult.error;
    }

    if (betUpdateError) {
      throw new BetSmsServiceError(500, 'Failed to update bet status', betUpdateError.message);
    }

    const { error: historyError } = await db.from('balance_history').insert([{
      user_id: bet.user_id,
      balance_before: currentBalance,
      balance_after: nextBalance,
      change: payoutAmount,
      reason: `Admin SMS trigger payout: bet ${betRef}`,
      created_by: adminPhone || 'admin',
      created_at: new Date().toISOString(),
    }]);
    if (historyError) {
      console.warn('Bet SMS payout balance-history insert failed:', historyError.message);
    }

    creditApplied = true;
    updatedBalance = nextBalance;
    updatedWinningsBalance = nextWinningsBalance;
  }

  if (previousStatus !== currentStatus) {
    const statusOnlyUpdate = {
      status: currentStatus,
      settled_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const { error: statusUpdateError } = await db
      .from('bets')
      .update(statusOnlyUpdate)
      .eq('id', bet.id);

    if (statusUpdateError) {
      throw new BetSmsServiceError(500, 'Failed to reconcile bet status', statusUpdateError.message);
    }
  }

  const potentialWin = payoutAmount;
  const payoutText = Number.isInteger(potentialWin) ? String(potentialWin) : potentialWin.toFixed(2);
  const balanceText = updatedBalance !== null
    ? (Number.isInteger(Number(updatedBalance)) ? String(Number(updatedBalance)) : Number(updatedBalance).toFixed(2))
    : '0';
  const smsMessage = `Congratulations ${username}! You WON KSH${payoutText} on BETNEXA from your bet ID:${betRef}. Your new balance is KSH${balanceText}, Login at https://betnexa.co.ke to view your account`;

  const sent = phoneNumber ? await sendSmsFn(phoneNumber, smsMessage) : false;

  if (!alreadyTriggered) {
    const { error: logError } = await db.from('admin_logs').insert([{
      admin_id: adminId && adminId !== 'unknown' ? adminId : null,
      action: 'send_bet_sms',
      target_type: 'bet',
      target_id: bet.id,
      changes: {
        previous_status: previousStatus,
        current_status: currentStatus,
        payout_amount: payoutAmount,
        sms_sent: sent,
        phone_number: phoneNumber || null,
      },
      description: `${scheduledExecution ? 'Scheduled' : 'Manual'} bet SMS trigger for bet ${betRef}`,
      created_at: new Date().toISOString(),
    }]);
    if (logError) {
      console.error('Bet SMS admin log insert failed:', logError.message);
    }
  }

  return {
    success: true,
    alreadyTriggered,
    creditApplied,
    phoneNumber,
    betId: betRef,
    betStatus: currentStatus,
    smsSent: sent,
    updatedBalance,
    updatedWinningsBalance,
    draftedMessage: smsMessage,
    sent,
  };
}

async function processDueScheduledBetSms({
  db = supabase,
  now = new Date(),
  sendBetSms = sendBetDetailsSms,
} = {}) {
  const nowIso = now.toISOString();
  const staleBefore = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
  const { error: resetError } = await db
    .from('scheduled_bet_sms')
    .update({ status: 'pending', execution_started_at: null, updated_at: nowIso })
    .eq('status', 'processing')
    .lt('execution_started_at', staleBefore);

  if (resetError) {
    throw new Error(`Failed to recover stale scheduled bet SMS: ${resetError.message}`);
  }

  const { data: dueJobs, error: dueError } = await db
    .from('scheduled_bet_sms')
    .select('id, bet_id, scheduled_at, created_by')
    .eq('status', 'pending')
    .lte('scheduled_at', nowIso)
    .order('scheduled_at', { ascending: true })
    .limit(25);

  if (dueError) {
    throw new Error(`Failed to load due scheduled bet SMS: ${dueError.message}`);
  }

  const result = { success: true, due: (dueJobs || []).length, processed: 0, sent: 0, failed: 0, skipped: 0 };

  for (const job of dueJobs || []) {
    const { data: claim, error: claimError } = await db
      .from('scheduled_bet_sms')
      .update({ status: 'processing', execution_started_at: nowIso, updated_at: nowIso })
      .eq('id', job.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();

    if (claimError) {
      throw new Error(`Failed to claim scheduled bet SMS ${job.id}: ${claimError.message}`);
    }
    if (!claim) continue;

    let finalStatus = 'failed';
    let errorMessage = null;
    let smsSent = false;
    try {
      const smsResult = await sendBetSms({
        betId: job.bet_id,
        adminId: job.created_by,
        adminPhone: 'scheduled',
        db,
        scheduledExecution: true,
      });

      if (smsResult.skipped) {
        finalStatus = 'cancelled';
        errorMessage = smsResult.reason;
        result.skipped += 1;
      } else {
        smsSent = Boolean(smsResult.smsSent);
        finalStatus = smsSent ? 'sent' : 'failed';
        errorMessage = smsSent ? null : 'Payout processing completed, but SMS delivery failed.';
        if (smsSent) result.sent += 1;
        else result.failed += 1;
      }
    } catch (error) {
      errorMessage = error.message || 'Scheduled bet SMS failed.';
      result.failed += 1;
      console.error(`Scheduled bet SMS ${job.id} failed:`, errorMessage);
    }

    const { error: updateError } = await db
      .from('scheduled_bet_sms')
      .update({
        status: finalStatus,
        sms_sent: smsSent,
        error_message: errorMessage,
        executed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', job.id)
      .eq('status', 'processing');

    if (updateError) {
      throw new Error(`Failed to finish scheduled bet SMS ${job.id}: ${updateError.message}`);
    }
    result.processed += 1;
  }

  return result;
}

module.exports = {
  BetSmsServiceError,
  sendBetDetailsSms,
  processDueScheduledBetSms,
};
