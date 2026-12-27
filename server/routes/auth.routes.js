/**
 * Authentication Routes
 * Handles user login and signup
 */

const express = require('express');
const router = express.Router();
const supabase = require('../services/database.js');
const { sendWelcomeSms } = require('../services/smsService.js');
const { generateUniqueBetnexaId } = require('../services/betnexaIdService.js');
const { normalizeKenyanPhone } = require('../utils/phoneUtils.js');
const { isCanonicalKenyanPhone } = require('../utils/authPhoneUtils.js');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const withRetry = async (operation, attempts = 2, delayMs = 250) => {
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await wait(delayMs);
      }
    }
  }

  throw lastError;
};

const findUserByPhone = async (phone) => {
  const normalizedPhone = normalizeKenyanPhone(phone);
  if (!normalizedPhone) {
    return { user: null, error: null };
  }
  const internationalPhone = `254${normalizedPhone.slice(1)}`;
  const phoneVariants = [normalizedPhone, internationalPhone, `+${internationalPhone}`];

  const result = await withRetry(async () => (
    supabase
      .from('users')
      .select('*')
      .in('phone_number', phoneVariants)
      .limit(3)
  ));

  if (result.error) {
    return { user: null, error: result.error };
  }

  const user = Array.isArray(result.data) && result.data.length > 0
    ? result.data.find((candidate) => normalizeKenyanPhone(candidate.phone_number) === normalizedPhone) || result.data[0]
    : null;
  return { user, error: null };
};

const findUserByEmail = async (email) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) {
    return { user: null, error: null };
  }

  const emailPattern = normalizedEmail.replace(/[\\%_]/g, '\\$&');
  const result = await withRetry(async () => (
    supabase
      .from('users')
      .select('*')
      .ilike('email', emailPattern)
      .limit(2)
  ));

  if (result.error) {
    return { user: null, error: result.error };
  }
  return {
    user: Array.isArray(result.data) && result.data.length > 0 ? result.data[0] : null,
    error: null,
  };
};

const toAuthUser = (user) => ({
  id: user.id,
  name: user.username,
  email: user.email || '',
  phone: user.phone_number,
  password: user.password,
  username: user.username,
  verified: Boolean(user.is_verified),
  level: user.role === 'admin' ? 'Admin' : 'Member',
  joinDate: new Date(user.created_at || Date.now()).toLocaleDateString(),
  totalBets: Number(user.total_bets) || 0,
  totalWinnings: Number(user.total_winnings) || 0,
  accountBalance: Number(user.account_balance) || 0,
  stakeableBalance: Number(user.stakeable_balance) || Number(user.account_balance) || 0,
  withdrawableBalance: Number(user.withdrawable_balance) || 0,
  withdrawalActivated: Boolean(user.withdrawal_activated),
  withdrawalActivationDate: user.withdrawal_activation_date || null,
  isAdmin: Boolean(user.is_admin),
  betnexaId: user.betnexa_id || null,
});

const respondWithExistingAccount = (res, user, password) => {
  if (user.is_banned) {
    return res.status(403).json({
      success: false,
      message: 'Your account has been banned. Please contact support for assistance.',
    });
  }

  if (user.password !== password) {
    return res.status(409).json({
      success: false,
      message: 'An account with this phone number already exists. Log in with your password or recover your account.',
    });
  }

  return res.status(200).json({
    success: true,
    alreadyRegistered: true,
    user: toAuthUser(user),
  });
};

/**
 * GET /api/auth/ban-check
 * Check if a user is banned (lightweight endpoint for periodic checks)
 */
router.get('/ban-check', async (req, res) => {
  try {
    const phone = req.query.phone;
    if (!phone) return res.json({ banned: false });

    const { user } = await findUserByPhone(phone);
    if (!user) return res.json({ banned: false });

    return res.json({ banned: !!user.is_banned });
  } catch (error) {
    return res.json({ banned: false });
  }
});

/**
 * POST /api/auth/login
 * Login user with phone and password
 */
router.post('/login', async (req, res) => {
  try {
    const { phone, password } = req.body;

    if (!phone || !password) {
      return res.status(400).json({
        success: false,
        message: 'Phone and password are required'
      });
    }

    if (!isCanonicalKenyanPhone(phone)) {
      return res.status(400).json({
        success: false,
        message: 'Phone number must be exactly 10 digits and start with 07 or 01'
      });
    }

    console.log(`\n🔐 [POST /api/auth/login] Login attempt for phone: ${phone}`);

    // Query Supabase for user by phone (supports 07..., 254..., +254... variants)
    const { user, error } = await findUserByPhone(phone);

    if (error) {
      console.error('❌ Login lookup error:', error.message);
      return res.status(500).json({
        success: false,
        message: 'Login failed',
        error: error.message,
      });
    }

    if (!user) {
      console.error(`❌ User not found: ${phone}`);
      return res.status(401).json({
        success: false,
        message: 'User not found'
      });
    }

    // Check password
    if (user.password !== password) {
      console.error(`❌ Invalid password for user: ${phone}`);
      return res.status(401).json({
        success: false,
        message: 'Invalid password'
      });
    }

    // Check if user is banned
    if (user.is_banned) {
      console.error(`🚫 Banned user attempted login: ${phone}`);
      return res.status(403).json({
        success: false,
        banned: true,
        message: 'Your account has been banned. Please contact support for assistance.',
        userInfo: {
          username: user.username,
          phone: user.phone_number,
          email: user.email || '',
          betnexaId: user.betnexa_id || '',
        }
      });
    }

    console.log(`✅ Login successful for ${phone}`);
    console.log(`   Balance from DB: KSH ${user.account_balance}`);
    console.log(`   Total Winnings from DB: KSH ${user.total_winnings}`);
    console.log(`   Total Bets: ${user.total_bets}`);

    // Track last login time for inactivity reminders (fire-and-forget)
    supabase.from('users')
      .update({ last_login_at: new Date().toISOString() })
      .eq('id', user.id)
      .then(() => {})
      .catch(() => {});

    // Return user data
    return res.json({
      success: true,
      user: toAuthUser(user),
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({
      success: false,
      message: 'Login failed',
      error: error.message
    });
  }
});

/**
 * POST /api/auth/signup
 * Register new user
 */
router.post('/signup', async (req, res) => {
  try {
    const { username, email, phone, password } = req.body;

    if (!username || !phone || !password) {
      return res.status(400).json({
        success: false,
        message: 'Username, phone, and password are required'
      });
    }
    const normalizedPhone = normalizeKenyanPhone(phone);
    if (!normalizedPhone) {
      return res.status(400).json({
        success: false,
        message: 'Phone number must start with 07 or 01 and contain 10 digits'
      });
    }
    if (!isCanonicalKenyanPhone(phone)) {
      return res.status(400).json({
        success: false,
        message: 'Phone number must be exactly 10 digits and start with 07 or 01'
      });
    }

    // Check if user already exists (across common phone formats)
    const { user: existingUser, error: existingUserError } = await findUserByPhone(normalizedPhone);

    if (existingUserError) {
      return res.status(500).json({
        success: false,
        message: 'Failed to validate phone number',
        error: existingUserError.message,
      });
    }

    if (existingUser) {
      return respondWithExistingAccount(res, existingUser, password);
    }

    const { user: existingEmailUser, error: existingEmailError } = await findUserByEmail(email);
    if (existingEmailError) {
      return res.status(500).json({
        success: false,
        message: 'Failed to validate email address',
        error: existingEmailError.message,
      });
    }
    if (existingEmailUser) {
      if (normalizeKenyanPhone(existingEmailUser.phone_number) === normalizedPhone) {
        return respondWithExistingAccount(res, existingEmailUser, password);
      }
      return res.status(409).json({
        success: false,
        message: 'An account with this email address already exists. Log in or use a different email.',
      });
    }

    // Generate unique BETNEXA ID for this user
    let betnexaId;
    try {
      betnexaId = await generateUniqueBetnexaId();
      console.log(`🆔 Generated BETNEXA ID: ${betnexaId}`);
    } catch (idError) {
      console.warn('⚠️ Failed to generate betnexa_id, will assign later:', idError.message);
      betnexaId = null;
    }

    // Create new user
    const { data: newUser, error: createError } = await supabase
      .from('users')
      .insert([
        {
          username,
          email: email || null,
          phone_number: normalizedPhone,
          password,
          account_balance: 0,
          total_bets: 0,
          total_winnings: 0,
          is_verified: false,
          is_admin: false,
          role: 'user',
          status: 'active',
          betnexa_id: betnexaId,
        },
      ])
      .select()
      .single();

    if (createError || !newUser) {
      console.error('Signup insert error:', createError);
      if (createError?.code === '23505') {
        const [
          { user: duplicatePhoneUser, error: duplicatePhoneError },
          { user: duplicateEmailUser, error: duplicateEmailError },
        ] = await Promise.all([
          findUserByPhone(normalizedPhone),
          findUserByEmail(email),
        ]);
        if (duplicatePhoneError || duplicateEmailError) {
          return res.status(500).json({
            success: false,
            message: 'Account creation could not be confirmed. Please retry with the same details.',
          });
        }
        if (duplicatePhoneUser) {
          return respondWithExistingAccount(res, duplicatePhoneUser, password);
        }
        if (duplicateEmailUser) {
          if (normalizeKenyanPhone(duplicateEmailUser.phone_number) === normalizedPhone) {
            return respondWithExistingAccount(res, duplicateEmailUser, password);
          }
          return res.status(409).json({
            success: false,
            message: 'An account with this email address already exists. Log in or use a different email.',
          });
        }
        return res.status(409).json({
          success: false,
          message: 'Account creation encountered a system identifier conflict. Please retry with the same details.',
        });
      }

      return res.status(500).json({
        success: false,
        message: 'Failed to create user. Please try again.',
      });
    }

    // Send welcome SMS (fire-and-forget — never blocks the response)
    sendWelcomeSms(newUser.phone_number, newUser.username).catch(() => {});

    return res.status(201).json({
      success: true,
      user: toAuthUser(newUser),
    });
  } catch (error) {
    console.error('Signup error:', error);
    return res.status(500).json({
      success: false,
      message: 'Signup failed',
      error: error.message
    });
  }
});

/**
 * GET /api/auth/profile/:phone
 * Fetch user profile by phone number
 * Used for refreshing user data after admin updates
 */
router.get('/profile/:phone', async (req, res) => {
  try {
    const { phone } = req.params;

    if (!phone) {
      return res.status(400).json({
        success: false,
        message: 'Phone number is required'
      });
    }

    // Query Supabase for user by phone (supports 07..., 254..., +254... variants)
    const { user, error } = await findUserByPhone(phone);

    if (error) {
      return res.status(500).json({
        success: false,
        message: 'Failed to fetch profile',
        error: error.message
      });
    }

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Return formatted user data
    return res.json({
      success: true,
      user: {
        id: user.id,
        name: user.username,
        email: user.email || '',
        phone: user.phone_number,
        password: user.password,
        username: user.username,
        verified: user.is_verified,
        level: user.role === 'admin' ? 'Admin' : 'Member',
        joinDate: new Date(user.created_at).toLocaleDateString(),
        totalBets: user.total_bets || 0,
        totalWinnings: user.total_winnings || 0,
        accountBalance: parseFloat(user.account_balance) || 0,
        stakeableBalance: parseFloat(user.stakeable_balance) || parseFloat(user.account_balance) || 0,
        withdrawableBalance: parseFloat(user.withdrawable_balance) || 0,
        withdrawalActivated: user.withdrawal_activated || false,
        withdrawalActivationDate: user.withdrawal_activation_date,
        isAdmin: user.is_admin || false,
        betnexaId: user.betnexa_id || null,
      }
    });
  } catch (error) {
    console.error('Get profile error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch profile',
      error: error.message
    });
  }
});

/**
 * PUT /api/auth/update-profile
 * Update user profile fields (e.g., withdrawal activation)
 */
router.put('/update-profile', async (req, res) => {
  try {
    const { userId, withdrawal_activated, withdrawal_activation_date } = req.body;

    if (!userId) {
      return res.status(400).json({ success: false, message: 'User ID required' });
    }

    const updates = { updated_at: new Date().toISOString() };
    if (typeof withdrawal_activated === 'boolean') {
      updates.withdrawal_activated = withdrawal_activated;
    }
    if (withdrawal_activation_date) {
      updates.withdrawal_activation_date = withdrawal_activation_date;
    }

    const { data, error } = await supabase
      .from('users')
      .update(updates)
      .eq('id', userId)
      .select('id, withdrawal_activated, withdrawal_activation_date')
      .single();

    if (error) {
      console.error('Update profile error:', error.message);
      return res.status(500).json({ success: false, message: error.message });
    }

    console.log(`✅ Profile updated for ${userId}:`, updates);
    return res.json({ success: true, user: data });
  } catch (error) {
    console.error('Update profile error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
