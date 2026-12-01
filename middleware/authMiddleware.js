const jwt = require('jsonwebtoken');
const { db } = require('../db/database');

const isProd = process.env.NODE_ENV === 'production';
const DEV_FALLBACK_SECRET = 'readora_super_secret_jwt_key_2026_creator_sanctuary';

if (isProd) {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (!secret || secret === DEV_FALLBACK_SECRET) {
    console.error('FATAL: In production, a secure, non-default JWT_SECRET environment variable is strictly required.');
    process.exit(1);
  }
}

const JWT_SECRET = process.env.JWT_SECRET || DEV_FALLBACK_SECRET;

function isConfiguredAdminEmail(email) {
  if (!email) return false;
  const raw = (process.env.MODERATION_ADMIN_EMAILS || '').trim();
  if (!raw) return false;
  const set = new Set(raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  return set.has(String(email).trim().toLowerCase());
}

function parseTimestampMs(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val.getTime();
  const s = String(val).trim();
  if (!s) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const t = Date.parse(s);
    return isNaN(t) ? null : t;
  }
  const iso = Date.parse(s.replace(' ', 'T') + 'Z');
  return isNaN(iso) ? Date.parse(s) : iso;
}

function extractCandidates(req) {
  const candidates = [];
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.split(' ')[1];
    if (bearer && bearer !== 'null' && bearer !== 'undefined') {
      candidates.push({ token: bearer, authType: 'bearer' });
    }
  }
  if (req.cookies && req.cookies.token) {
    candidates.push({ token: req.cookies.token, authType: 'cookie' });
  }
  return candidates;
}

function verifyRequestToken(req) {
  const candidates = extractCandidates(req);
  if (candidates.length === 0) return { missing: true };

  for (const candidate of candidates) {
    try {
      const decoded = jwt.verify(candidate.token, JWT_SECRET);
      return { decoded, authType: candidate.authType };
    } catch (err) {
      // Try next candidate (e.g., valid httpOnly cookie when localStorage Bearer token is stale)
    }
  }
  return { invalid: true };
}

async function resolveUserModerationState(userId) {
  try {
    const row = await db.getAsync(
      `SELECT id, email, moderation_status, suspension_reason, suspended_until, restricted_until, token_version, is_admin FROM users WHERE id = ?`,
      [userId]
    );
    if (!row) return null;

    let status = row.moderation_status || 'active';
    let suspendedUntil = row.suspended_until || null;
    let suspensionReason = row.suspension_reason || null;
    const restrictedUntil = row.restricted_until || null;

    if (status === 'temporarily_suspended' && suspendedUntil) {
      const untilMs = parseTimestampMs(suspendedUntil);
      if (untilMs !== null && untilMs <= Date.now()) {
        status = 'active';
        suspendedUntil = null;
        suspensionReason = null;
        await db.runAsync(
          `UPDATE users SET moderation_status = 'active', suspension_reason = NULL, suspended_until = NULL WHERE id = ?`,
          [row.id]
        ).catch(() => {});
      }
    }

    return {
      id: row.id,
      email: row.email,
      status,
      suspensionReason,
      suspendedUntil,
      restrictedUntil,
      tokenVersion: typeof row.token_version === 'number' ? row.token_version : Number(row.token_version || 1),
      isAdmin: Number(row.is_admin || 0) === 1 || isConfiguredAdminEmail(row.email)
    };
  } catch (err) {
    return null;
  }
}

async function authMiddleware(req, res, next) {
  const result = verifyRequestToken(req);
  if (result.missing) {
    return res.status(401).json({ success: false, message: 'Authentication required. No token provided.' });
  }
  if (result.invalid || !result.decoded || result.decoded.appealOnly) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }

  req.user = result.decoded;
  req.authType = result.authType;

  // CSRF Protection for state-changing requests authenticated via cookie
  const method = req.method.toUpperCase();
  if (result.authType === 'cookie' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const clientToken = req.headers['x-csrf-token'] || 
                        req.headers['x-xsrf-token'] || 
                        (req.body && req.body._csrf);
    const cookieToken = req.cookies && req.cookies.readora_csrf;

    if (!clientToken || !cookieToken || clientToken !== cookieToken) {
      return res.status(403).json({
        success: false,
        message: 'Invalid or missing CSRF token. State-changing requests authenticated via session cookies must include a valid X-CSRF-Token header.'
      });
    }
  }

  const modState = await resolveUserModerationState(req.user.id);
  if (modState) {
    if (typeof req.user.tv === 'number' && modState.tokenVersion && req.user.tv !== modState.tokenVersion) {
      return res.status(401).json({
        success: false,
        sessionInvalidated: true,
        message: 'Your session is no longer active. Please sign in again.'
      });
    }
    req.userModeration = modState;

    const isBannedOrSuspended = modState.status === 'permanently_banned' || modState.status === 'temporarily_suspended';
    const isAppealOrMePath = req.baseUrl === '/api/moderation' && req.path.startsWith('/appeals');
    const isMePath = req.baseUrl === '/api/auth' && (req.path === '/me' || req.path === '/logout');

    if (isBannedOrSuspended && !isAppealOrMePath && !isMePath) {
      const durationMsg = modState.status === 'temporarily_suspended' && modState.suspendedUntil
        ? ` until ${new Date(parseTimestampMs(modState.suspendedUntil)).toISOString()}`
        : '';
      return res.status(403).json({
        success: false,
        accountRestricted: true,
        status: modState.status,
        reason: modState.suspensionReason || 'Account restricted for violating READORA safety policies.',
        suspendedUntil: modState.suspendedUntil,
        message: modState.status === 'permanently_banned'
          ? `Your account has been permanently banned. Reason: ${modState.suspensionReason || 'Severe safety policy violation.'}`
          : `Your account is temporarily suspended${durationMsg}. Reason: ${modState.suspensionReason || 'Safety policy violation.'}`
      });
    }
  } else {
    req.userModeration = { status: 'active', isAdmin: isConfiguredAdminEmail(req.user.email) };
  }

  next();
}

function requirePostingAllowed(req, res, next) {
  const m = req.userModeration;
  if (!m) return next();

  if (m.status === 'permanently_banned' || m.status === 'temporarily_suspended') {
    return res.status(403).json({
      success: false,
      accountRestricted: true,
      status: m.status,
      reason: m.suspensionReason,
      suspendedUntil: m.suspendedUntil,
      message: 'This account is currently suspended or banned and cannot publish, upload, comment, message, or call.'
    });
  }

  if (m.restrictedUntil) {
    const untilMs = parseTimestampMs(m.restrictedUntil);
    if (untilMs !== null && untilMs > Date.now()) {
      return res.status(403).json({
        success: false,
        accountRestricted: true,
        status: 'temporarily_restricted',
        restrictedUntil: m.restrictedUntil,
        reason: m.suspensionReason || 'Repeated community guideline violations.',
        message: `Your posting privileges are temporarily restricted until ${new Date(untilMs).toISOString()} due to repeated violations.`
      });
    }
  }
  next();
}

function adminMiddleware(req, res, next) {
  if (!req.userModeration || !req.userModeration.isAdmin) {
    return res.status(403).json({
      success: false,
      message: 'Administrator access required.'
    });
  }
  next();
}

async function appealAuthMiddleware(req, res, next) {
  const result = verifyRequestToken(req);
  if (result.missing || result.invalid || !result.decoded) {
    return res.status(401).json({ success: false, message: 'Authentication or valid appeal token required.' });
  }
  req.user = result.decoded;
  req.authType = result.authType;
  const modState = await resolveUserModerationState(req.user.id);
  req.userModeration = modState || { status: 'active', isAdmin: false };
  next();
}

// Optional Auth (passes user if token exists, but doesn't block if guest)
function optionalAuthMiddleware(req, res, next) {
  const result = verifyRequestToken(req);
  if (result.decoded && !result.decoded.appealOnly) {
    req.user = result.decoded;
    req.authType = result.authType;

    const method = req.method.toUpperCase();
    if (result.authType === 'cookie' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const clientToken = req.headers['x-csrf-token'] || 
                          req.headers['x-xsrf-token'] || 
                          (req.body && req.body._csrf);
      const cookieToken = req.cookies && req.cookies.readora_csrf;

      if (!clientToken || !cookieToken || clientToken !== cookieToken) {
        return res.status(403).json({
          success: false,
          message: 'Invalid or missing CSRF token. State-changing requests authenticated via session cookies must include a valid X-CSRF-Token header.'
        });
      }
    }
  }
  next();
}

module.exports = {
  authMiddleware,
  optionalAuthMiddleware,
  requirePostingAllowed,
  adminMiddleware,
  appealAuthMiddleware,
  resolveUserModerationState,
  isConfiguredAdminEmail,
  JWT_SECRET
};
