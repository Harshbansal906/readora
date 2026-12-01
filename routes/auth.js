const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const dns = require('dns').promises;
const rateLimit = require('express-rate-limit');
const { OAuth2Client } = require('google-auth-library');
const { db } = require('../db/database');
const {
  authMiddleware,
  optionalAuthMiddleware,
  requirePostingAllowed,
  resolveUserModerationState,
  isConfiguredAdminEmail,
  JWT_SECRET
} = require('../middleware/authMiddleware');
const { moderateText, enforceModerationOutcome } = require('../utils/moderation');
const { sendVerificationEmail } = require('../utils/mailer');

const IS_PROD = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test';

// Brute-force protection rate limiters
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skip: () => isTest,
  message: { success: false, message: 'Too many authentication attempts from this IP. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false
});

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 6,
  skip: () => isTest,
  message: { success: false, message: 'Too many verification code requests. Please wait 15 minutes before requesting again.' },
  standardHeaders: true,
  legacyHeaders: false
});

// Helper function to verify if an email has a real, active mail server (MX records)
async function isEmailDomainValid(email) {
  // 1. Strict RFC 5322 Syntax Regex
  const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
  if (!emailRegex.test(email)) return false;

  const parts = email.split('@');
  if (parts.length !== 2) return false;
  const domain = parts[1].toLowerCase().trim();

  // 2. Reject obvious fake / placeholder domains
  const fakeDomains = ['test.com', 'example.com', 'fake.com', 'asdf.com', 'temp.com', 'sample.com', 'dummy.com', 'mailinator.com', 'tempmail.com', '10minutemail.com', 'guerrillamail.com'];
  if (fakeDomains.includes(domain)) return false;

  // 3. Known trusted mail services (instant pass)
  const trusted = ['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'proton.me', 'protonmail.com', 'zoho.com', 'aol.com', 'live.com', 'msn.com', 'rediffmail.com', 'yandex.com'];
  if (trusted.includes(domain)) return true;
  if (!IS_PROD && (domain.endsWith('.test') || domain === 'readora.app' || domain === 'localhost' || domain === 'example.org')) return true;

  // 4. Live DNS MX (Mail Exchange) lookup for custom domains
  try {
    const mxRecords = await dns.resolveMx(domain);
    return mxRecords && mxRecords.length > 0;
  } catch (error) {
    return false; // Domain has no active mail servers / does not exist
  }
}

// Simple in-memory limiter for wrong OTP guesses (max 5 tries per key per 10 minutes)
const otpAttempts = new Map();
function tooManyAttempts(key) {
  const now = Date.now();
  const entry = otpAttempts.get(key);
  if (!entry || now > entry.resetAt) return false;
  return entry.count >= 5;
}
function recordFailedAttempt(key) {
  const now = Date.now();
  const entry = otpAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    otpAttempts.set(key, { count: 1, resetAt: now + 10 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
}

// 1. POST /api/auth/send-otp - Step 1: Check Real Email Validity, Duplicates & Send Code
router.post('/send-otp', otpLimiter, async (req, res) => {
  try {
    const { email, handle } = req.body;

    if (!email || !email.includes('@')) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
    }

    const cleanEmail = email.toLowerCase().trim();

    // Check Real Email & Active Mail Server Validity
    const isValid = await isEmailDomainValid(cleanEmail);
    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: 'Invalid email! Please enter a real, valid email address (e.g. name@gmail.com, @yahoo.com, @outlook.com).'
      });
    }

    // Check if Email already exists in database
    const existingEmail = await db.getAsync(`SELECT id FROM users WHERE LOWER(email) = ?`, [cleanEmail]);
    if (existingEmail) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email already exists. Please log in instead.'
      });
    }

    // Check handle if provided in advance
    if (handle && handle.trim()) {
      let checkHandle = handle.trim().toLowerCase();
      if (!checkHandle.startsWith('@')) checkHandle = '@' + checkHandle;
      const existingHandle = await db.getAsync(`SELECT id FROM users WHERE LOWER(handle) = ?`, [checkHandle]);
      if (existingHandle) {
        return res.status(400).json({
          success: false,
          message: `Username "${checkHandle}" is already taken. Please choose another username.`
        });
      }
    }

    // Generate secure 6-digit OTP
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    // Clear previous OTPs for this email
    await db.runAsync(`DELETE FROM otps WHERE LOWER(email) = ?`, [cleanEmail]);

    // Save to database
    await db.runAsync(`
      INSERT INTO otps (id, email, otp_code, expires_at, verified)
      VALUES (?, ?, ?, ?, 0)
    `, ['otp_' + Date.now(), cleanEmail, otpCode, expiresAt]);

    // Dispatch verification email
    try {
      await sendVerificationEmail(cleanEmail, otpCode, 'verify');
    } catch (mailErr) {
      console.error('Send OTP email error:', mailErr.message);
      if (IS_PROD) {
        return res.status(500).json({ success: false, message: 'Could not send the verification email. Please try again later.' });
      }
      // Development fallback: show the code in the server terminal so you can keep testing
      console.log('=====================================================');
      console.log(`DEV MODE - OTP for ${cleanEmail} is: ${otpCode}`);
      console.log('=====================================================');
      return res.json({
        success: true,
        message: `Verification code generated! (DEV MODE code: ${otpCode})`,
        devOtp: otpCode
      });
    }

    res.json({
      success: true,
      message: `A 6-digit confirmation code has been sent to ${cleanEmail}. Please check your inbox (and spam folder)!`,
      devOtp: !IS_PROD ? otpCode : undefined
    });
  } catch (error) {
    console.error('Send OTP error:', error);
    res.status(500).json({ success: false, message: 'Failed to process request.' });
  }
});

// 2. GET /api/auth/check-username - Check if a username is available or taken
router.get('/check-username', optionalAuthMiddleware, async (req, res) => {
  try {
    const rawHandle = req.query.username || req.query.handle;
    if (!rawHandle || !rawHandle.trim()) {
      return res.status(400).json({ success: false, message: 'Username is required.' });
    }

    let cleanHandle = rawHandle.trim().toLowerCase();
    if (!cleanHandle.startsWith('@')) {
      cleanHandle = '@' + cleanHandle;
    }

    // Validate format (3 to 25 chars after @: letters, numbers, underscores, dots)
    const validPattern = /^@[a-z0-9_.]{3,25}$/;
    if (!validPattern.test(cleanHandle)) {
      return res.json({
        success: true,
        available: false,
        message: 'Username must be 3-25 characters (letters, numbers, underscores, or dots).'
      });
    }

    const existingUser = req.user && req.user.id
      ? await db.getAsync(`SELECT id FROM users WHERE LOWER(handle) = ? AND id != ?`, [cleanHandle, req.user.id])
      : await db.getAsync(`SELECT id FROM users WHERE LOWER(handle) = ?`, [cleanHandle]);

    if (existingUser) {
      return res.json({
        success: true,
        available: false,
        message: `Username "${cleanHandle}" is already taken. Please choose another username.`
      });
    }

    return res.json({
      success: true,
      available: true,
      cleanHandle,
      message: `Username "${cleanHandle}" is available!`
    });
  } catch (error) {
    console.error('Check username error:', error);
    res.status(500).json({ success: false, message: 'Error checking username availability.' });
  }
});

// 3. POST /api/auth/verify-otp - Step 2: Verify the 6-digit code
router.post('/verify-otp', async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res.status(400).json({ success: false, message: 'Email and verification code are required.' });
    }

    const cleanEmail = email.toLowerCase().trim();

    if (tooManyAttempts(cleanEmail)) {
      return res.status(429).json({ success: false, message: 'Too many wrong attempts. Please request a new code in a few minutes.' });
    }

    const otpRecord = await db.getAsync(
      `SELECT * FROM otps WHERE LOWER(email) = ? AND otp_code = ? AND verified = 0`,
      [cleanEmail, String(otp).trim()]
    );

    if (!otpRecord) {
      recordFailedAttempt(cleanEmail);
      return res.status(400).json({ success: false, message: 'Invalid verification code. Please check and try again.' });
    }

    if (Date.now() > otpRecord.expires_at) {
      return res.status(400).json({ success: false, message: 'Verification code has expired. Please request a new one.' });
    }

    // Mark verified
    await db.runAsync(`UPDATE otps SET verified = 1 WHERE id = ?`, [otpRecord.id]);
    otpAttempts.delete(cleanEmail);

    const verificationToken = jwt.sign(
      { email: cleanEmail, isVerified: true },
      JWT_SECRET,
      { expiresIn: '15m' }
    );

    res.json({
      success: true,
      message: 'Email verified successfully! Please set your password.',
      verificationToken
    });
  } catch (error) {
    console.error('Verify OTP error:', error);
    res.status(500).json({ success: false, message: 'Verification failed.' });
  }
});

// 4. POST /api/auth/complete-signup - Step 3: Set Password and Create Creator Account
router.post('/complete-signup', authLimiter, async (req, res) => {
  try {
    const { name, email, password, verificationToken, handle, bio } = req.body;

    if (!name || !email || !password || !verificationToken) {
      return res.status(400).json({ success: false, message: 'All fields and verification token are required.' });
    }

    const cleanEmail = email.toLowerCase().trim();

    // Verify token
    try {
      const decoded = jwt.verify(verificationToken, JWT_SECRET);
      if (decoded.email !== cleanEmail || !decoded.isVerified) {
        return res.status(400).json({ success: false, message: 'Invalid verification session. Please verify email again.' });
      }
    } catch (e) {
      return res.status(400).json({ success: false, message: 'Verification session expired. Please restart signup.' });
    }

    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
    }

    // Check if email is already taken
    const existingUser = await db.getAsync(`SELECT id FROM users WHERE LOWER(email) = ?`, [cleanEmail]);
    if (existingUser) {
      return res.status(400).json({ success: false, message: 'An account with this email already exists. Please log in.' });
    }

    let cleanHandle;
    if (handle && handle.trim()) {
      cleanHandle = handle.trim().toLowerCase();
      if (!cleanHandle.startsWith('@')) cleanHandle = '@' + cleanHandle;
      const existingHandle = await db.getAsync(`SELECT id FROM users WHERE LOWER(handle) = ?`, [cleanHandle]);
      if (existingHandle) {
        return res.status(400).json({ success: false, message: `Username "${cleanHandle}" is already taken. Please choose another username.` });
      }
    } else {
      let baseHandle = '@' + name.toLowerCase().replace(/[^a-z0-9_]/g, '_').substring(0, 20);
      cleanHandle = baseHandle;
      let counter = 1;
      while (await db.getAsync(`SELECT id FROM users WHERE LOWER(handle) = ?`, [cleanHandle])) {
        cleanHandle = `${baseHandle}_${counter}`;
        counter++;
      }
    }

    const userId = 'usr_' + Date.now();
    const cleanBioText = bio ? String(bio).trim() : 'Reader and creator on Readora.';
    const profileCheck = await moderateText({
      title: `${name} ${cleanHandle}`,
      text: cleanBioText,
      contentType: 'profile',
      userId: null
    });
    if (!profileCheck.allowed) {
      return res.status(profileCheck.severity === 'low' ? 400 : 403).json({
        success: false,
        message: profileCheck.reason || 'Profile name, username, or bio violates READORA safety guidelines.',
        moderation: { severity: profileCheck.severity, category: profileCheck.category, action: 'edit_required' }
      });
    }

    const avatar = name.substring(0, 2).toUpperCase();
    const passwordHash = await bcrypt.hash(password, 10);

    await db.runAsync(`
      INSERT INTO users (id, name, email, handle, password_hash, avatar, bio)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [userId, name, cleanEmail, cleanHandle, passwordHash, avatar, cleanBioText]);

    // Clear used OTPs
    await db.runAsync(`DELETE FROM otps WHERE LOWER(email) = ?`, [cleanEmail]);

    const token = jwt.sign(
      { id: userId, name, email: cleanEmail, handle: cleanHandle, avatar, tv: 1 },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.status(201).json({
      success: true,
      message: 'Account created successfully with verified email!',
      token,
      user: {
        id: userId,
        name,
        email: cleanEmail,
        handle: cleanHandle,
        avatar,
        bio: bio || 'Reader and creator on Readora.'
      }
    });
  } catch (error) {
    console.error('Complete signup error:', error);
    res.status(500).json({ success: false, message: 'Failed to complete registration.' });
  }
});

// ---------------------------------------------------------------
// FORGOT PASSWORD (new)
// Reset codes are stored in the existing "otps" table with the
// email prefixed by "reset:" so they never mix with signup codes.
// ---------------------------------------------------------------

// POST /api/auth/forgot-password - Step 1: email a 6-digit reset code
router.post('/forgot-password', otpLimiter, async (req, res) => {
  try {
    const { email } = req.body;

    if (!email || !email.includes('@')) {
      return res.status(400).json({ success: false, message: 'Please enter the email address of your account.' });
    }

    const cleanEmail = email.toLowerCase().trim();
    const genericMsg = `If an account exists for ${cleanEmail}, a 6-digit reset code has been sent. Please check your inbox (and spam folder).`;

    const user = await db.getAsync(`SELECT id FROM users WHERE LOWER(email) = ?`, [cleanEmail]);
    if (!user) {
      // Same response as success so nobody can probe which emails are registered
      return res.json({ success: true, message: genericMsg });
    }

    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000;
    const resetKey = 'reset:' + cleanEmail;

    await db.runAsync(`DELETE FROM otps WHERE LOWER(email) = ?`, [resetKey]);
    await db.runAsync(`
      INSERT INTO otps (id, email, otp_code, expires_at, verified)
      VALUES (?, ?, ?, ?, 0)
    `, ['rst_' + Date.now(), resetKey, otpCode, expiresAt]);

    try {
      await sendVerificationEmail(cleanEmail, otpCode, 'reset');
    } catch (mailErr) {
      console.error('Forgot password email error:', mailErr.message);
      if (IS_PROD) {
        return res.status(500).json({ success: false, message: 'Could not send the reset email. Please try again later.' });
      }
      console.log('=====================================================');
      console.log(`DEV MODE - PASSWORD RESET code for ${cleanEmail} is: ${otpCode}`);
      console.log('=====================================================');
      return res.json({
        success: true,
        message: `Email could not be sent (${mailErr.message}) DEV MODE: your reset code is printed in the server terminal window.`
      });
    }

    res.json({ success: true, message: genericMsg });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ success: false, message: 'Failed to process request.' });
  }
});

// POST /api/auth/reset-password - Step 2: code + new password
router.post('/reset-password', async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({ success: false, message: 'Email, reset code and new password are required.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
    }

    const cleanEmail = email.toLowerCase().trim();
    const resetKey = 'reset:' + cleanEmail;

    if (tooManyAttempts(resetKey)) {
      return res.status(429).json({ success: false, message: 'Too many wrong attempts. Please request a new code in a few minutes.' });
    }

    const record = await db.getAsync(
      `SELECT * FROM otps WHERE LOWER(email) = ? AND otp_code = ? AND verified = 0`,
      [resetKey, String(otp).trim()]
    );

    if (!record) {
      recordFailedAttempt(resetKey);
      return res.status(400).json({ success: false, message: 'Invalid reset code. Please check and try again.' });
    }
    if (Date.now() > record.expires_at) {
      return res.status(400).json({ success: false, message: 'Reset code has expired. Please request a new one.' });
    }

    const user = await db.getAsync(`SELECT id FROM users WHERE LOWER(email) = ?`, [cleanEmail]);
    if (!user) {
      return res.status(400).json({ success: false, message: 'Account not found.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await db.runAsync(`UPDATE users SET password_hash = ? WHERE id = ?`, [passwordHash, user.id]);
    await db.runAsync(`DELETE FROM otps WHERE LOWER(email) = ?`, [resetKey]);
    otpAttempts.delete(resetKey);

    res.json({ success: true, message: 'Password updated successfully! You can now log in with your new password.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset password.' });
  }
});

// Legacy POST /api/auth/signup - Direct Signup with built-in auto-safety
router.post('/signup', authLimiter, async (req, res) => {
  try {
    // In production, force all new creators to complete the 3-step OTP verification flow
    if (IS_PROD) {
      return res.status(403).json({
        success: false,
        message: 'Direct signup is disabled. Please verify your email via OTP to create a verified Readora account.'
      });
    }

    const { name, email, password, handle, bio } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'Name, email, and password are required.' });
    }

    // Check if email or handle already exists
    const existingUser = await db.getAsync(
      `SELECT * FROM users WHERE email = ? OR handle = ?`,
      [email.toLowerCase(), handle ? handle.toLowerCase() : '']
    );

    if (existingUser) {
      return res.status(400).json({ success: false, message: 'An account with this email or handle already exists.' });
    }

    const userId = 'usr_' + Date.now();
    const cleanHandle = handle ? (handle.startsWith('@') ? handle : '@' + handle) : '@' + name.toLowerCase().replace(/\s+/g, '_');
    const cleanBioText = bio ? String(bio).trim() : 'Reader and creator on Readora.';
    const profileCheck = await moderateText({
      title: `${name} ${cleanHandle}`,
      text: cleanBioText,
      contentType: 'profile',
      userId: null
    });
    if (!profileCheck.allowed) {
      return res.status(profileCheck.severity === 'low' ? 400 : 403).json({
        success: false,
        message: profileCheck.reason || 'Profile name, username, or bio violates READORA safety guidelines.',
        moderation: { severity: profileCheck.severity, category: profileCheck.category, action: 'edit_required' }
      });
    }

    const avatar = name.substring(0, 2).toUpperCase();
    const passwordHash = await bcrypt.hash(password, 10);

    await db.runAsync(`
      INSERT INTO users (id, name, email, handle, password_hash, avatar, bio)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [userId, name, email.toLowerCase(), cleanHandle, passwordHash, avatar, cleanBioText]);

    const token = jwt.sign(
      { id: userId, name, email: email.toLowerCase(), handle: cleanHandle, avatar, tv: 1 },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.status(201).json({
      success: true,
      message: 'Account created successfully!',
      token,
      user: {
        id: userId,
        name,
        email: email.toLowerCase(),
        handle: cleanHandle,
        avatar,
        bio: bio || 'Reader and creator on Readora.'
      }
    });
  } catch (error) {
    console.error('Signup error:', error);
    res.status(500).json({ success: false, message: 'Internal server error during registration.' });
  }
});

// POST /api/auth/login - User Login
router.post('/login', authLimiter, async (req, res) => {
  try {
    const { identifier, password } = req.body; // identifier can be email or username

    if (!identifier || !password) {
      return res.status(400).json({ success: false, message: 'Identifier and password are required.' });
    }

    const cleanId = identifier.trim().toLowerCase();
    const handleWithAt = cleanId.startsWith('@') ? cleanId : '@' + cleanId;
    const handleWithoutAt = cleanId.startsWith('@') ? cleanId.substring(1) : cleanId;

    const user = await db.getAsync(
      `SELECT * FROM users WHERE LOWER(email) = ? OR LOWER(handle) = ? OR LOWER(handle) = ? OR LOWER(name) = ?`,
      [cleanId, handleWithAt, handleWithoutAt, cleanId]
    );

    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid credentials. User not found.' });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid credentials. Incorrect password.' });
    }

    const modState = await resolveUserModerationState(user.id);
    if (modState && (modState.status === 'permanently_banned' || modState.status === 'temporarily_suspended')) {
      const appealToken = jwt.sign({ id: user.id, appealOnly: true, tv: modState.tokenVersion || 1 }, JWT_SECRET, { expiresIn: '2h' });
      return res.status(403).json({
        success: false,
        suspended: true,
        moderationStatus: modState.status,
        reason: modState.suspensionReason || 'Account restricted for violating safety policies.',
        suspendedUntil: modState.suspendedUntil,
        appealToken,
        message: modState.status === 'permanently_banned'
          ? `Account permanently banned. Reason: ${modState.suspensionReason || 'Severe policy violation.'}`
          : `Account temporarily suspended${modState.suspendedUntil ? ` until ${modState.suspendedUntil}` : ''}. Reason: ${modState.suspensionReason || 'Policy violation.'}`
      });
    }

    const token = jwt.sign(
      { id: user.id, name: user.name, email: user.email, handle: user.handle, avatar: user.avatar, tv: Number(user.token_version || 1) },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    const cookieOpts = getCookieSecurityOptions();
    res.cookie('token', token, {
      httpOnly: true,
      ...cookieOpts,
      maxAge: 30 * 24 * 60 * 60 * 1000
    });

    let csrfToken = req.cookies && req.cookies.readora_csrf;
    if (!csrfToken) {
      csrfToken = crypto.randomBytes(32).toString('hex');
      res.cookie('readora_csrf', csrfToken, {
        httpOnly: false,
        ...cookieOpts
      });
    }

    res.json({
      success: true,
      message: 'Welcome back to Readora!',
      token,
      csrfToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        handle: user.handle,
        avatar: user.avatar,
        bio: user.bio
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ success: false, message: 'Internal server error during login.' });
  }
});

// GET /api/auth/csrf-token - Issue or retrieve active anti-CSRF token
router.get('/csrf-token', (req, res) => {
  let token = req.cookies && req.cookies.readora_csrf;
  if (!token) {
    token = crypto.randomBytes(32).toString('hex');
    res.cookie('readora_csrf', token, {
      httpOnly: false,
      ...getCookieSecurityOptions()
    });
  }
  res.json({ success: true, csrfToken: token });
});

// POST /api/auth/logout - Clear session and CSRF cookies
router.post('/logout', (req, res) => {
  const cookieOpts = getCookieSecurityOptions();
  res.clearCookie('token', {
    httpOnly: true,
    ...cookieOpts
  });
  res.clearCookie('readora_csrf', {
    httpOnly: false,
    ...cookieOpts
  });
  res.json({ success: true, message: 'Logged out successfully.' });
});

// ============================================================================
// GOOGLE OAUTH 2.0 + VERIFIED ID TOKEN AUTHENTICATION & ONBOARDING
// ============================================================================
const OAUTH_STATE_COOKIE = 'readora_oauth_state';
const VALID_GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

function getCookieSecurityOptions() {
  const prod = process.env.NODE_ENV === 'production';
  return {
    secure: prod,
    sameSite: prod ? 'none' : 'lax',
    path: '/'
  };
}

let testGoogleAdapter = null;
if (isTest) {
  router._setTestGoogleAdapter = (adapter) => {
    testGoogleAdapter = adapter;
  };
}

function getGoogleOAuthConfig(req) {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const explicitCallback = (process.env.GOOGLE_CALLBACK_URL || process.env.CALLBACK_URL || '').trim();
  const serverUrl = (process.env.SERVER_URL || '').trim().replace(/\/$/, '');
  const host = req && typeof req.get === 'function' ? req.get('host') : '';
  const forwardedProto = req && typeof req.get === 'function' ? (req.get('x-forwarded-proto') || '').split(',')[0].trim() : '';
  const isRenderHost = /\.onrender\.com$/i.test(host || '');
  const proto = forwardedProto || (isRenderHost ? 'https' : (req && req.protocol ? req.protocol : 'http'));

  const isHttpUrl = (u) => /^https?:\/\/[^/\s]+/i.test(u);
  const isLoopbackUrl = (u) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(u);
  const isLocalHost = !host || /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const validExplicitCallback = isHttpUrl(explicitCallback) ? explicitCallback : '';
  const validServerUrl = isHttpUrl(serverUrl) && (!isLoopbackUrl(serverUrl) || isLocalHost) ? serverUrl : '';
  const usableExplicitCallback = (validExplicitCallback && (!isLoopbackUrl(validExplicitCallback) || isLocalHost))
    ? validExplicitCallback
    : '';

  const derivedCallback = validServerUrl
    ? `${validServerUrl}/api/auth/google/callback`
    : (host ? `${proto}://${host}/api/auth/google/callback` : 'http://localhost:5000/api/auth/google/callback');

  return {
    clientId,
    clientSecret,
    callbackUrl: usableExplicitCallback || derivedCallback,
    gsiConfigured: Boolean(clientId),
    redirectConfigured: Boolean(clientId && clientSecret)
  };
}

function createAuthError(message, status = 401) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function verifyGoogleIdToken(idToken, clientId) {
  if (!idToken || typeof idToken !== 'string') {
    throw createAuthError('A valid Google ID token is required.', 400);
  }
  if (!clientId) {
    throw createAuthError('Google OAuth is not configured on the server.', 503);
  }

  let payload = null;
  if (isTest && testGoogleAdapter && typeof testGoogleAdapter.verifyIdToken === 'function') {
    payload = await testGoogleAdapter.verifyIdToken(idToken, clientId);
  } else {
    const client = new OAuth2Client(clientId);
    let ticket;
    try {
      ticket = await client.verifyIdToken({
        idToken,
        audience: clientId
      });
    } catch (verifyErr) {
      throw createAuthError('Invalid or expired Google credential.', 401);
    }
    payload = ticket ? ticket.getPayload() : null;
  }

  if (!payload || !payload.sub || !payload.email) {
    throw createAuthError('Google credential did not include required account claims.', 401);
  }
  if (!VALID_GOOGLE_ISSUERS.has(payload.iss)) {
    throw createAuthError('Untrusted Google token issuer.', 401);
  }
  if (payload.aud !== clientId) {
    throw createAuthError('Google token audience mismatch.', 401);
  }
  if (payload.email_verified !== true) {
    throw createAuthError('Your Google email address must be verified to sign in to READORA.', 403);
  }

  const cleanEmail = String(payload.email).toLowerCase().trim();
  if (!cleanEmail.includes('@')) {
    throw createAuthError('Invalid email address in Google profile.', 400);
  }

  return {
    sub: String(payload.sub),
    email: cleanEmail,
    emailVerified: true,
    name: (payload.name || '').trim(),
    picture: payload.picture || null
  };
}

async function exchangeGoogleAuthorizationCode({ code, codeVerifier, redirectUri, clientId, clientSecret }) {
  if (isTest && testGoogleAdapter && typeof testGoogleAdapter.exchangeCode === 'function') {
    return testGoogleAdapter.exchangeCode({ code, codeVerifier, redirectUri, clientId, clientSecret });
  }

  const oauthClient = new OAuth2Client(clientId, clientSecret, redirectUri);
  const { tokens } = await oauthClient.getToken({
    code,
    codeVerifier,
    redirect_uri: redirectUri
  });
  return tokens;
}

function buildInitials(name, email) {
  const source = (name || email || 'RD').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return source.replace(/[^a-zA-Z0-9]/g, '').substring(0, 2).toUpperCase() || 'RD';
}

function sanitizeUserResponse(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    handle: user.handle,
    avatar: user.avatar,
    avatar_url: user.avatar_url || null,
    bio: user.bio || 'Reader & creator on Readora.',
    auth_provider: user.auth_provider || 'local',
    email_verified: Boolean(user.email_verified),
    onboarding_completed: user.onboarding_completed === undefined || user.onboarding_completed === null
      ? true
      : Boolean(Number(user.onboarding_completed)),
    moderation_status: user.moderation_status || 'active',
    suspension_reason: user.suspension_reason || null,
    suspended_until: user.suspended_until || null,
    restricted_until: user.restricted_until || null,
    violation_count: Number(user.violation_count || 0),
    is_admin: Number(user.is_admin) === 1 || isConfiguredAdminEmail(user.email)
  };
}

function issueAuthSession(req, res, user) {
  const token = jwt.sign(
    { id: user.id, name: user.name, email: user.email, handle: user.handle, avatar: user.avatar, tv: Number(user.token_version || 1) },
    JWT_SECRET,
    { expiresIn: '30d' }
  );

  const cookieOpts = getCookieSecurityOptions();
  res.cookie('token', token, {
    httpOnly: true,
    ...cookieOpts,
    maxAge: 30 * 24 * 60 * 60 * 1000
  });

  const csrfToken = crypto.randomBytes(32).toString('hex');
  res.cookie('readora_csrf', csrfToken, {
    httpOnly: false,
    ...cookieOpts
  });

  return { token, csrfToken };
}

async function findOrCreateGoogleUser(googleProfile) {
  let user = await db.getAsync(
    `SELECT * FROM users WHERE google_sub = ? OR LOWER(email) = ?`,
    [googleProfile.sub, googleProfile.email]
  );

  if (user) {
    const updates = [];
    const params = [];
    if (!user.google_sub) {
      updates.push('google_sub = ?');
      params.push(googleProfile.sub);
    }
    if (!user.email_verified) {
      updates.push('email_verified = 1');
    }
    if (!user.avatar_url && googleProfile.picture) {
      updates.push('avatar_url = ?');
      params.push(googleProfile.picture);
    }
    if (updates.length > 0) {
      params.push(user.id);
      await db.runAsync(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);
      user = await db.getAsync(`SELECT * FROM users WHERE id = ?`, [user.id]);
    }
    const needsOnboarding = user.onboarding_completed !== undefined && user.onboarding_completed !== null && Number(user.onboarding_completed) === 0;
    return { user, needsOnboarding };
  }

  const userId = 'usr_g_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const rawName = googleProfile.name || googleProfile.email.split('@')[0];
  const displayName = rawName.trim().slice(0, 50) || 'Reader';

  // Unique placeholder handle assigned until the user chooses their handle during onboarding
  let tempHandle = `@reader_${crypto.randomBytes(4).toString('hex')}`;
  while (await db.getAsync(`SELECT id FROM users WHERE LOWER(handle) = ?`, [tempHandle.toLowerCase()])) {
    tempHandle = `@reader_${crypto.randomBytes(4).toString('hex')}`;
  }

  const initials = buildInitials(displayName, googleProfile.email);
  const randomPassword = crypto.randomBytes(32).toString('hex');
  const passwordHash = await bcrypt.hash(randomPassword, 10);

  await db.runAsync(`
    INSERT INTO users (id, name, email, handle, password_hash, avatar, avatar_url, bio, google_sub, auth_provider, email_verified, onboarding_completed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'google', 1, 0)
  `, [
    userId,
    displayName,
    googleProfile.email,
    tempHandle,
    passwordHash,
    initials,
    googleProfile.picture,
    'Reader & creator on Readora.',
    googleProfile.sub
  ]);

  user = await db.getAsync(`SELECT * FROM users WHERE id = ?`, [userId]);
  return { user, needsOnboarding: true };
}

// GET /api/auth/google/config - Expose non-secret Google OAuth readiness & Client ID
router.get('/google/config', (req, res) => {
  const cfg = getGoogleOAuthConfig(req);
  res.json({
    success: true,
    configured: cfg.redirectConfigured,
    redirectFlowConfigured: cfg.redirectConfigured,
    gsiConfigured: cfg.gsiConfigured,
    clientId: cfg.clientId || null,
    callbackUrl: cfg.callbackUrl
  });
});

// GET /api/auth/google - Start real Google OAuth 2.0 Authorization Code flow with PKCE & CSRF state
router.get('/google', (req, res) => {
  const cfg = getGoogleOAuthConfig(req);
  const fallbackPath = req.query.mode === 'signup' ? '/signup' : '/login';

  if (!cfg.redirectConfigured) {
    const msg = 'Google sign-in is not configured on the server yet. Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET.';
    if (req.query.format === 'json' || (req.headers.accept && req.headers.accept.includes('application/json') && !req.headers.accept.includes('text/html'))) {
      return res.status(503).json({ success: false, message: msg });
    }
    return res.redirect(`${fallbackPath}?error=${encodeURIComponent(msg)}`);
  }

  const state = crypto.randomBytes(24).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  const stateToken = jwt.sign(
    { state, codeVerifier, callbackUrl: cfg.callbackUrl, fallbackPath },
    JWT_SECRET,
    { expiresIn: '10m' }
  );

  res.cookie(OAUTH_STATE_COOKIE, stateToken, {
    httpOnly: true,
    ...getCookieSecurityOptions(),
    maxAge: 10 * 60 * 1000
  });

  const oauthClient = new OAuth2Client(cfg.clientId, cfg.clientSecret, cfg.callbackUrl);
  const authUrl = oauthClient.generateAuthUrl({
    access_type: 'online',
    scope: ['openid', 'email', 'profile'],
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account'
  });

  return res.redirect(authUrl);
});

// GET /api/auth/google/callback - Exchange Google authorization code, verify ID token & email_verified, issue session
router.get('/google/callback', async (req, res) => {
  const cfg = getGoogleOAuthConfig(req);
  const stateCookie = req.cookies && req.cookies[OAUTH_STATE_COOKIE];
  const cookieOpts = getCookieSecurityOptions();
  res.clearCookie(OAUTH_STATE_COOKIE, { httpOnly: true, ...cookieOpts });
  // Clear legacy path-scoped cookie if present
  res.clearCookie(OAUTH_STATE_COOKIE, { httpOnly: true, secure: cookieOpts.secure, sameSite: cookieOpts.sameSite, path: '/api/auth/google' });

  let fallbackPath = '/login';
  let decodedState = null;
  if (stateCookie) {
    try {
      decodedState = jwt.verify(stateCookie, JWT_SECRET);
      if (decodedState && (decodedState.fallbackPath === '/signup' || decodedState.fallbackPath === '/login')) {
        fallbackPath = decodedState.fallbackPath;
      }
    } catch (e) {
      decodedState = null;
    }
  }

  const redirectWithError = (message) => {
    return res.redirect(`${fallbackPath}?error=${encodeURIComponent(message)}`);
  };

  if (req.query.error) {
    const msg = req.query.error === 'access_denied'
      ? 'Google sign-in was cancelled.'
      : 'Google authentication could not be completed.';
    return redirectWithError(msg);
  }

  const { code, state } = req.query;
  if (!decodedState || !code || !state || state !== decodedState.state) {
    console.warn('Google OAuth callback state check failed:', {
      hasStateCookie: Boolean(stateCookie),
      stateTokenValid: Boolean(decodedState),
      hasCode: Boolean(code),
      hasQueryState: Boolean(state),
      stateMatch: Boolean(decodedState && state === decodedState.state),
      host: req.get('host'),
      proto: req.protocol
    });
    return redirectWithError('Invalid or expired Google authentication state. Please try again.');
  }

  if (!cfg.redirectConfigured) {
    return redirectWithError('Google OAuth is not configured on the server.');
  }

  try {
    const tokens = await exchangeGoogleAuthorizationCode({
      code: String(code),
      codeVerifier: decodedState.codeVerifier,
      redirectUri: decodedState.callbackUrl || cfg.callbackUrl,
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret
    });

    if (!tokens || !tokens.id_token) {
      return redirectWithError('Google did not return a verified identity token.');
    }

    const googleProfile = await verifyGoogleIdToken(tokens.id_token, cfg.clientId);
    const { user, needsOnboarding } = await findOrCreateGoogleUser(googleProfile);

    const modState = await resolveUserModerationState(user.id);
    if (modState && (modState.status === 'permanently_banned' || modState.status === 'temporarily_suspended')) {
      const appealToken = jwt.sign({ id: user.id, appealOnly: true, tv: modState.tokenVersion || 1 }, JWT_SECRET, { expiresIn: '2h' });
      const msg = modState.status === 'permanently_banned'
        ? `Your account has been permanently banned. Reason: ${modState.suspensionReason || 'Severe safety violation.'}`
        : `Your account is temporarily suspended${modState.suspendedUntil ? ` until ${modState.suspendedUntil}` : ''}. Reason: ${modState.suspensionReason || 'Safety policy violation.'}`;
      return res.redirect(`/login?suspended=1&status=${encodeURIComponent(modState.status)}&until=${encodeURIComponent(modState.suspendedUntil || '')}&appealToken=${encodeURIComponent(appealToken)}&error=${encodeURIComponent(msg)}`);
    }

    issueAuthSession(req, res, user);

    return res.redirect(needsOnboarding ? '/onboarding' : '/');
  } catch (error) {
    console.error('Google OAuth callback error:', error.message);
    const message = error.status && error.status < 500
      ? error.message
      : 'Google authentication failed. Please verify your OAuth configuration and try again.';
    return redirectWithError(message);
  }
});

// POST /api/auth/google - Verify signed Google ID token credential & issue session
router.post('/google', authLimiter, async (req, res) => {
  try {
    const cfg = getGoogleOAuthConfig(req);
    const { credential } = req.body || {};

    if (!credential) {
      return res.status(400).json({
        success: false,
        message: 'A verified Google credential token is required.'
      });
    }

    if (!cfg.gsiConfigured) {
      return res.status(503).json({
        success: false,
        message: 'Google authentication is not configured on the server (missing GOOGLE_CLIENT_ID).'
      });
    }

    const googleProfile = await verifyGoogleIdToken(credential, cfg.clientId);
    const { user, needsOnboarding } = await findOrCreateGoogleUser(googleProfile);
    const modState = await resolveUserModerationState(user.id);
    if (modState && (modState.status === 'permanently_banned' || modState.status === 'temporarily_suspended')) {
      const appealToken = jwt.sign({ id: user.id, appealOnly: true, tv: modState.tokenVersion || 1 }, JWT_SECRET, { expiresIn: '2h' });
      return res.status(403).json({
        success: false,
        suspended: true,
        moderationStatus: modState.status,
        reason: modState.suspensionReason || 'Account restricted for violating safety policies.',
        suspendedUntil: modState.suspendedUntil,
        appealToken,
        message: 'Your account is currently suspended or banned.'
      });
    }
    const { token, csrfToken } = issueAuthSession(req, res, user);

    res.json({
      success: true,
      message: needsOnboarding ? 'Google account verified. Please choose your username.' : `Welcome back to Readora, ${user.name}!`,
      token,
      csrfToken,
      needsOnboarding,
      user: sanitizeUserResponse(user)
    });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) {
      console.error('Google auth error:', error);
    }
    res.status(status).json({
      success: false,
      message: status >= 500 ? 'Google authentication failed.' : error.message
    });
  }
});

// POST /api/auth/onboarding - Complete profile setup (unique username + editable display name) for new Google users
router.post('/onboarding', authMiddleware, requirePostingAllowed, async (req, res) => {
  try {
    const userId = req.user.id;
    const rawName = req.body && req.body.name;
    const rawUsername = req.body && (req.body.username || req.body.handle);

    const cleanName = typeof rawName === 'string' ? rawName.trim() : '';
    if (!cleanName) {
      return res.status(400).json({ success: false, message: 'Display name is required.' });
    }
    if (cleanName.length > 50) {
      return res.status(400).json({ success: false, message: 'Display name must be 50 characters or fewer.' });
    }

    let cleanHandle = typeof rawUsername === 'string' ? rawUsername.trim().toLowerCase() : '';
    if (!cleanHandle) {
      return res.status(400).json({ success: false, message: 'Username is required.' });
    }
    if (!cleanHandle.startsWith('@')) {
      cleanHandle = '@' + cleanHandle;
    }

    if (!/^@[a-z0-9_.]{3,25}$/.test(cleanHandle)) {
      return res.status(400).json({
        success: false,
        message: 'Username must be 3-25 characters using letters, numbers, underscores, or dots.'
      });
    }

    const duplicate = await db.getAsync(
      `SELECT id FROM users WHERE LOWER(handle) = ? AND id != ?`,
      [cleanHandle, userId]
    );
    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: `Username "${cleanHandle}" is already taken. Please choose another username.`
      });
    }

    const existingUser = await db.getAsync(`SELECT * FROM users WHERE id = ?`, [userId]);
    if (!existingUser) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const modVerdict = await moderateText({
      title: `${cleanName} ${cleanHandle}`,
      text: '',
      contentType: 'profile',
      userId
    });
    if (!modVerdict.allowed) {
      const outcome = await enforceModerationOutcome({
        userId,
        contentType: 'profile',
        contentId: userId,
        rawExcerpt: `${cleanName} (${cleanHandle})`,
        verdict: modVerdict
      });
      return res.status(outcome.httpStatus).json({
        success: false,
        message: modVerdict.reason || 'Name or username violates READORA community safety guidelines.',
        moderation: outcome
      });
    }

    const initials = buildInitials(cleanName, existingUser.email);

    await db.runAsync(
      `UPDATE users SET name = ?, handle = ?, avatar = ?, onboarding_completed = 1 WHERE id = ?`,
      [cleanName, cleanHandle, initials, userId]
    );

    await db.runAsync(
      `UPDATE posts SET author_name = ?, author_handle = ?, author_avatar = ? WHERE author_id = ?`,
      [cleanName, cleanHandle, initials, userId]
    );
    await db.runAsync(
      `UPDATE comments SET author_name = ? WHERE user_id = ?`,
      [cleanName, userId]
    );

    const updatedUser = await db.getAsync(`SELECT * FROM users WHERE id = ?`, [userId]);
    const { token, csrfToken } = issueAuthSession(req, res, updatedUser);

    res.json({
      success: true,
      message: 'Welcome to READORA! Your profile is ready.',
      token,
      csrfToken,
      user: sanitizeUserResponse(updatedUser)
    });
  } catch (error) {
    console.error('Onboarding error:', error);
    res.status(500).json({ success: false, message: 'Failed to save your profile details.' });
  }
});

// GET /api/auth/me - Verify and fetch logged-in user profile
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const user = await db.getAsync(
      `SELECT id, name, email, handle, avatar, avatar_url, bio, website, preferences_json, auth_provider, email_verified, onboarding_completed, moderation_status, suspension_reason, suspended_until, restricted_until, violation_count, is_admin, created_at FROM users WHERE id = ?`,
      [req.user.id]
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Parse preferences if any
    let preferences = {};
    if (user.preferences_json) {
      try { preferences = JSON.parse(user.preferences_json); } catch (e) {}
    }

    // Get user stats from database
    const thoughtsCount = await db.getAsync(`SELECT COUNT(*) as count FROM posts WHERE author_id = ? AND type = 'thought'`, [user.id]);
    const articlesCount = await db.getAsync(`SELECT COUNT(*) as count FROM posts WHERE author_id = ? AND type = 'article'`, [user.id]);
    const followersCount = await db.getAsync(`SELECT COUNT(*) as count FROM follows WHERE following_id = ?`, [user.id]);
    const followingCount = await db.getAsync(`SELECT COUNT(*) as count FROM follows WHERE follower_id = ?`, [user.id]);

    res.json({
      success: true,
      authType: req.authType,
      user: {
        ...user,
        email_verified: Boolean(user.email_verified),
        onboarding_completed: user.onboarding_completed === undefined || user.onboarding_completed === null
          ? true
          : Boolean(Number(user.onboarding_completed)),
        moderation_status: user.moderation_status || 'active',
        suspension_reason: user.suspension_reason || null,
        suspended_until: user.suspended_until || null,
        restricted_until: user.restricted_until || null,
        violation_count: Number(user.violation_count || 0),
        is_admin: Boolean((req.userModeration && req.userModeration.isAdmin) || Number(user.is_admin) === 1 || isConfiguredAdminEmail(user.email)),
        preferences,
        stats: {
          thoughts: thoughtsCount ? thoughtsCount.count : 0,
          articles: articlesCount ? articlesCount.count : 0,
          followers: followersCount ? followersCount.count : 0,
          following: followingCount ? followingCount.count : 0
        }
      }
    });
  } catch (error) {
    console.error('Fetch me error:', error);
    res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

// PUT /api/auth/profile - Update user profile (name, username/handle, bio, avatar, website)
router.put('/profile', authMiddleware, requirePostingAllowed, async (req, res) => {
  try {
    const { name, bio, avatar, website } = req.body;
    const rawHandle = req.body.handle !== undefined ? req.body.handle : req.body.username;
    const userId = req.user.id;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Name cannot be empty.' });
    }

    const cleanName = String(name).trim();
    if (cleanName.length > 50) {
      return res.status(400).json({ success: false, message: 'Name must be 50 characters or fewer.' });
    }
    const cleanBio = bio !== undefined && bio !== null ? String(bio).trim() : '';
    if (cleanBio.length > 200) {
      return res.status(400).json({ success: false, message: 'Bio must be 200 characters or fewer.' });
    }

    const currentUser = await db.getAsync(`SELECT * FROM users WHERE id = ?`, [userId]);
    if (!currentUser) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    let nextHandle = currentUser.handle;
    if (rawHandle !== undefined) {
      let cleanHandle = String(rawHandle || '').trim().toLowerCase();
      if (!cleanHandle) {
        return res.status(400).json({ success: false, message: 'Username cannot be empty.' });
      }
      if (!cleanHandle.startsWith('@')) {
        cleanHandle = '@' + cleanHandle;
      }
      if (!/^@[a-z0-9_.]{3,25}$/.test(cleanHandle)) {
        return res.status(400).json({
          success: false,
          message: 'Username must be 3-25 characters using letters, numbers, underscores, or dots.'
        });
      }
      const existingHandle = await db.getAsync(
        `SELECT id FROM users WHERE LOWER(handle) = ? AND id != ?`,
        [cleanHandle, userId]
      );
      if (existingHandle) {
        return res.status(409).json({
          success: false,
          message: `Username "${cleanHandle}" is already taken. Please choose another username.`
        });
      }
      nextHandle = cleanHandle;
    }

    let cleanWebsite = website !== undefined && website !== null ? String(website).trim() : '';
    if (cleanWebsite.length > 255) {
      return res.status(400).json({ success: false, message: 'Website URL must be 255 characters or fewer.' });
    }
    if (cleanWebsite) {
      if (!/^https?:\/\//i.test(cleanWebsite)) {
        if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(cleanWebsite)) {
          cleanWebsite = 'https://' + cleanWebsite;
        } else {
          return res.status(400).json({ success: false, message: 'Website must be a valid http:// or https:// URL.' });
        }
      }
      try {
        const parsed = new URL(cleanWebsite);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          return res.status(400).json({ success: false, message: 'Website must start with http:// or https://.' });
        }
      } catch (e) {
        return res.status(400).json({ success: false, message: 'Please enter a valid website URL.' });
      }
    }

    const cleanAvatar = avatar || buildInitials(cleanName, currentUser.email);

    const modVerdict = await moderateText({
      title: `${cleanName} ${nextHandle}`,
      text: `${cleanBio}\n${cleanWebsite}`.trim(),
      contentType: 'profile',
      userId
    });
    if (!modVerdict.allowed) {
      const outcome = await enforceModerationOutcome({
        userId,
        contentType: 'profile',
        contentId: userId,
        rawExcerpt: `${cleanName} (${nextHandle}) | ${cleanBio}`.slice(0, 280),
        verdict: modVerdict
      });
      return res.status(outcome.httpStatus).json({
        success: false,
        message: modVerdict.reason || 'Profile updates violate READORA community safety guidelines.',
        moderation: outcome
      });
    }

    await db.runAsync(
      `UPDATE users SET name = ?, handle = ?, bio = ?, avatar = ?, website = ? WHERE id = ?`,
      [cleanName, nextHandle, cleanBio, cleanAvatar, cleanWebsite, userId]
    );

    // Keep older posts and comments in sync with the new name/handle/avatar
    await db.runAsync(
      `UPDATE posts SET author_name = ?, author_handle = ?, author_avatar = ? WHERE author_id = ?`,
      [cleanName, nextHandle, cleanAvatar, userId]
    );
    await db.runAsync(`UPDATE comments SET author_name = ? WHERE user_id = ?`, [cleanName, userId]);

    const updatedUser = await db.getAsync(
      `SELECT id, name, email, handle, avatar, avatar_url, bio, website, preferences_json, auth_provider, email_verified, onboarding_completed, moderation_status, suspension_reason, suspended_until, restricted_until, violation_count, token_version, is_admin, created_at FROM users WHERE id = ?`,
      [userId]
    );

    let preferences = {};
    if (updatedUser.preferences_json) {
      try { preferences = JSON.parse(updatedUser.preferences_json); } catch (e) {}
    }

    const { token } = issueAuthSession(req, res, updatedUser);

    res.json({
      success: true,
      message: 'Profile updated successfully!',
      token,
      user: {
        ...updatedUser,
        token_version: undefined,
        email_verified: Boolean(updatedUser.email_verified),
        onboarding_completed: updatedUser.onboarding_completed === undefined || updatedUser.onboarding_completed === null
          ? true
          : Boolean(Number(updatedUser.onboarding_completed)),
        moderation_status: updatedUser.moderation_status || 'active',
        violation_count: Number(updatedUser.violation_count || 0),
        is_admin: Number(updatedUser.is_admin) === 1 || isConfiguredAdminEmail(updatedUser.email),
        preferences
      }
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ success: false, message: 'Failed to update profile.' });
  }
});

// POST /api/auth/change-password - Secure password change from Account Settings
router.post('/change-password', authMiddleware, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const userId = req.user.id;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Please provide both current and new password.' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters long.' });
    }

    const user = await db.getAsync(`SELECT password_hash FROM users WHERE id = ?`, [userId]);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password_hash);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Current password does not match.' });
    }

    const salt = await bcrypt.genSalt(10);
    const newHash = await bcrypt.hash(newPassword, salt);

    await db.runAsync(`UPDATE users SET password_hash = ? WHERE id = ?`, [newHash, userId]);

    res.json({
      success: true,
      message: 'Password changed successfully!'
    });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ success: false, message: 'Failed to change password.' });
  }
});

// GET /api/auth/preferences - Fetch stored user settings & preferences
router.get('/preferences', authMiddleware, async (req, res) => {
  try {
    const user = await db.getAsync(`SELECT preferences_json FROM users WHERE id = ?`, [req.user.id]);
    let prefs = {
      theme: 'light',
      readingFont: 'Inter',
      defaultCategory: 'General',
      emailNotifs: true,
      digestFrequency: 'weekly',
      soundEnabled: true,
      compactView: false
    };

    if (user && user.preferences_json) {
      try {
        const stored = JSON.parse(user.preferences_json);
        prefs = { ...prefs, ...stored };
      } catch (e) {}
    }

    res.json({ success: true, preferences: prefs });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch preferences.' });
  }
});

// PUT /api/auth/preferences - Update user settings & preferences
router.put('/preferences', authMiddleware, async (req, res) => {
  try {
    const newPrefs = req.body || {};
    const userId = req.user.id;

    const user = await db.getAsync(`SELECT preferences_json FROM users WHERE id = ?`, [userId]);
    let currentPrefs = {};
    if (user && user.preferences_json) {
      try { currentPrefs = JSON.parse(user.preferences_json); } catch (e) {}
    }

    const merged = { ...currentPrefs, ...newPrefs };
    await db.runAsync(`UPDATE users SET preferences_json = ? WHERE id = ?`, [JSON.stringify(merged), userId]);

    res.json({
      success: true,
      message: 'Preferences saved successfully!',
      preferences: merged
    });
  } catch (error) {
    console.error('Update preferences error:', error);
    res.status(500).json({ success: false, message: 'Failed to save preferences.' });
  }
});

// DELETE /api/auth/account - Delete user account (Danger Zone)
router.delete('/account', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;

    // Delete user's posts, comments, likes, bookmarks, follows, notifications, drafts
    await db.runAsync(`DELETE FROM posts WHERE author_id = ?`, [userId]);
    await db.runAsync(`DELETE FROM comments WHERE user_id = ?`, [userId]);
    await db.runAsync(`DELETE FROM likes WHERE user_id = ?`, [userId]);
    await db.runAsync(`DELETE FROM bookmarks WHERE user_id = ?`, [userId]);
    await db.runAsync(`DELETE FROM follows WHERE follower_id = ? OR following_id = ?`, [userId, userId]);
    await db.runAsync(`DELETE FROM notifications WHERE user_id = ? OR actor_id = ?`, [userId, userId]);
    await db.runAsync(`DELETE FROM drafts WHERE user_id = ?`, [userId]);
    await db.runAsync(`DELETE FROM users WHERE id = ?`, [userId]);

    res.json({
      success: true,
      message: 'Your Readora account and all associated data have been deleted.'
    });
  } catch (error) {
    console.error('Delete account error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete account.' });
  }
});

module.exports = router;
