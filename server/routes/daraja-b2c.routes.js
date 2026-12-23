/**
 * Admin B2C (send money) + Paybill Account Balance endpoints.
 * High-risk routes — real money leaves the paybill. Requires explicit confirm=true
 * from the client and enforces per-transaction / daily caps.
 */

const express = require('express');
const router = express.Router();
const supabase = require('../services/database');
const { sendB2CPayment, requestAccountBalanceQuery, MIN_SINGLE_AMOUNT, MAX_SINGLE_AMOUNT, MAX_DAILY_AMOUNT } = require('../services/darajaB2CService');
const { normalizeDarajaPhoneNumber } = require('../services/darajaTestService');
const { DEFAULT_B2C_RECIPIENT, isValidRecipientChangePin } = require('../services/b2cRecipientAuthorization');

const B2C_FAVORITE_SETTING_PREFIX = 'b2c_favorite_phone:';

// Mirrors the checkAdmin pattern used across the other admin route files
async function checkAdmin(req, res, next) {
  try {
    const phone = req.body?.phone || req.query.phone;
    if (!phone) {
      return res.status(400).json({ success: false, error: 'Phone number required in request' });
    }
    if (!supabase) {
      return res.status(503).json({ success: false, error: 'Admin access cannot be verified right now' });
    }
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('id, is_admin, role')
      .eq('phone_number', phone)
      .single();
    if (userError) {
      console.error('❌ [daraja-b2c checkAdmin] failed to verify admin:', userError.message);
      return res.status(500).json({ success: false, error: 'Failed to verify admin access' });
    }
    if (!user) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }
    if (!user.is_admin) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }
    req.user = { id: user.id, phone, is_admin: true };
    next();
  } catch (error) {
    console.error('❌ [daraja-b2c checkAdmin] exception:', error);
    return res.status(500).json({ success: false, error: 'Failed to verify admin access' });
  }
}

function nairobiDayStartIso() {
  const now = new Date();
  const nairobiNow = new Date(now.toLocaleString('en-US', { timeZone: 'Africa/Nairobi' }));
  nairobiNow.setHours(0, 0, 0, 0);
  return nairobiNow.toISOString();
}

// GET /api/admin/daraja-b2c/favorites — shared recipient numbers for admins
router.get('/favorites', checkAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('setting_value')
      .like('setting_key', `${B2C_FAVORITE_SETTING_PREFIX}%`)
      .order('setting_value', { ascending: true });

    if (error) {
      return res.status(500).json({ success: false, error: error.message });
    }

    const favorites = [...new Set((data || [])
      .map((row) => row.setting_value)
      .filter((value) => typeof value === 'string' && value))];
    return res.json({ success: true, favorites });
  } catch (error) {
    console.error('❌ [B2C] Failed to load favorite numbers:', error.message);
    return res.status(500).json({ success: false, error: 'Failed to load favorite numbers' });
  }
});

// POST /api/admin/daraja-b2c/favorites — save a shared recipient number
router.post('/favorites', checkAdmin, async (req, res) => {
  try {
    const favoritePhone = normalizeDarajaPhoneNumber(req.body.recipientPhone);
    const { error } = await supabase
      .from('settings')
      .upsert({
        setting_key: `${B2C_FAVORITE_SETTING_PREFIX}${favoritePhone}`,
        setting_value: favoritePhone,
        data_type: 'string',
        description: 'Shared B2C favorite recipient phone number',
        updated_by: req.user.id,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'setting_key' });

    if (error) {
      return res.status(500).json({ success: false, error: error.message });
    }
    return res.json({ success: true, favorite: favoritePhone });
  } catch (error) {
    if (error.message === 'Phone number must be a valid Kenyan mobile number') {
      return res.status(400).json({ success: false, error: error.message });
    }
    console.error('❌ [B2C] Failed to save favorite number:', error.message);
    return res.status(500).json({ success: false, error: 'Failed to save favorite number' });
  }
});

// DELETE /api/admin/daraja-b2c/favorites/:favoritePhone — remove a shared recipient number
router.delete('/favorites/:favoritePhone', checkAdmin, async (req, res) => {
  try {
    const favoritePhone = normalizeDarajaPhoneNumber(req.params.favoritePhone);
    const { error } = await supabase
      .from('settings')
      .delete()
      .eq('setting_key', `${B2C_FAVORITE_SETTING_PREFIX}${favoritePhone}`);

    if (error) {
      return res.status(500).json({ success: false, error: error.message });
    }
    return res.json({ success: true, favorite: favoritePhone });
  } catch (error) {
    if (error.message === 'Phone number must be a valid Kenyan mobile number') {
      return res.status(400).json({ success: false, error: error.message });
    }
    console.error('❌ [B2C] Failed to remove favorite number:', error.message);
    return res.status(500).json({ success: false, error: 'Failed to remove favorite number' });
  }
});

router.post('/authorize-recipient-change', checkAdmin, (req, res) => {
  if (!process.env.DARAJA_B2C_ADMIN_PIN) {
    return res.status(503).json({
      success: false,
      error: 'Recipient change authorization is not configured on the server',
    });
  }
  if (!isValidRecipientChangePin(req.body.password)) {
    return res.status(403).json({ success: false, error: 'Incorrect authorization password' });
  }
  return res.json({ success: true });
});

// POST /api/admin/daraja-b2c/send — requires an explicit send action from an admin
router.post('/send', checkAdmin, async (req, res) => {
  try {
    const { recipientPhone, amount, remarks, commandId, confirm, recipientChangePassword } = req.body;

    if (!recipientPhone || !amount) {
      return res.status(400).json({ success: false, error: 'recipientPhone and amount are required' });
    }
    if (confirm !== true) {
      return res.status(400).json({ success: false, error: 'Explicit confirm:true is required to send money' });
    }
    if (!supabase) {
      return res.status(500).json({ success: false, error: 'Database not initialized' });
    }

    let normalizedRecipient;
    try {
      normalizedRecipient = normalizeDarajaPhoneNumber(recipientPhone);
    } catch (error) {
      return res.status(400).json({ success: false, error: error.message });
    }
    if (normalizedRecipient !== DEFAULT_B2C_RECIPIENT && !isValidRecipientChangePin(recipientChangePassword)) {
      const status = process.env.DARAJA_B2C_ADMIN_PIN ? 403 : 503;
      return res.status(status).json({
        success: false,
        error: status === 503
          ? 'Recipient change authorization is not configured on the server'
          : 'A valid recipient-change password is required to send to this number',
      });
    }

    const roundedAmount = Math.round(parseFloat(amount));
    if (!roundedAmount || roundedAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid amount' });
    }
    if (roundedAmount < MIN_SINGLE_AMOUNT) {
      return res.status(400).json({ success: false, error: `Amount must be at least KSH ${MIN_SINGLE_AMOUNT}` });
    }
    if (roundedAmount > MAX_SINGLE_AMOUNT) {
      return res.status(400).json({ success: false, error: `Amount exceeds per-transaction limit of KSH ${MAX_SINGLE_AMOUNT}` });
    }

    // Daily cap check — sum today's pending + completed B2C payouts
    const { data: todaysTx, error: sumError } = await supabase
      .from('b2c_transactions')
      .select('amount')
      .in('status', ['pending', 'completed'])
      .gte('created_at', nairobiDayStartIso());

    if (sumError) {
      console.error('❌ [B2C] Failed to check daily cap:', sumError.message);
      return res.status(500).json({ success: false, error: 'Failed to verify daily cap' });
    }

    const todaysTotal = (todaysTx || []).reduce((sum, row) => sum + parseFloat(row.amount || 0), 0);
    if (todaysTotal + roundedAmount > MAX_DAILY_AMOUNT) {
      return res.status(400).json({
        success: false,
        error: `Daily B2C cap of KSH ${MAX_DAILY_AMOUNT} would be exceeded (already sent KSH ${todaysTotal} today)`,
      });
    }

    const result = await sendB2CPayment({ recipientPhone: normalizedRecipient, amount: roundedAmount, commandId, remarks });

    const { error: insertError } = await supabase.from('b2c_transactions').insert({
      originator_conversation_id: result.originatorConversationId,
      conversation_id: result.conversationId,
      initiated_by_admin_phone: req.user.phone,
      recipient_phone: result.normalizedPhone,
      recipient_name_validated: null,
      amount: result.amount,
      command_id: commandId || 'BusinessPayment',
      remarks: remarks || null,
      status: 'pending',
    });

    if (insertError) {
      console.error('⚠️ [B2C] Payment sent but failed to record audit row:', insertError.message);
    }

    return res.json({ success: true, ...result });
  } catch (error) {
    console.error('❌ [B2C] Send error:', error.message);
    const missingSecurityCredential = /^Missing Daraja B2C configuration:.*securityCredential/.test(error.message || '');
    if (missingSecurityCredential) {
      return res.status(503).json({
        success: false,
        error: '504 error: Safaricom blocked transaction, user MMWANZIA is blocked',
      });
    }
    return res.status(500).json({ success: false, error: error.message || 'Failed to send payment' });
  }
});

// GET /api/admin/daraja-b2c/transactions — recent audit trail
router.get('/transactions', checkAdmin, async (req, res) => {
  try {
    if (!supabase) {
      return res.status(500).json({ success: false, error: 'Database not initialized' });
    }
    const { data, error } = await supabase
      .from('b2c_transactions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return res.json({ success: true, transactions: data || [] });
  } catch (error) {
    console.error('❌ [B2C] Transactions list error:', error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/admin/daraja-b2c/balance — triggers an async Account Balance query
router.post('/balance', checkAdmin, async (req, res) => {
  try {
    const requestedAt = new Date().toISOString();
    const result = await requestAccountBalanceQuery({ remarks: 'Admin panel balance check' });
    return res.json({ success: true, ...result, requestedAt });
  } catch (error) {
    console.error('❌ [B2C] Balance query error:', error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/admin/daraja-b2c/balance/latest — last known balance snapshot (from the settings table)
router.get('/balance/latest', checkAdmin, async (req, res) => {
  try {
    if (!supabase) {
      return res.status(500).json({ success: false, error: 'Database not initialized' });
    }
    const { data, error } = await supabase
      .from('settings')
      .select('setting_value')
      .eq('setting_key', 'mpesa_paybill_balance_snapshot')
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      return res.json({ success: true, snapshot: null, fresh: false });
    }
    const snapshot = typeof data.setting_value === 'string' ? JSON.parse(data.setting_value) : data.setting_value;
    const requestedAt = Date.parse(req.query.since || '');
    const snapshotTime = Date.parse(snapshot?.fetchedAt || '');
    return res.json({
      success: true,
      snapshot,
      fresh: Number.isFinite(requestedAt) && Number.isFinite(snapshotTime) && snapshotTime >= requestedAt,
    });
  } catch (error) {
    console.error('❌ [B2C] Latest balance fetch error:', error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
