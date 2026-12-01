const jwt = require('jsonwebtoken');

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

function authMiddleware(req, res, next) {
  const result = verifyRequestToken(req);
  if (result.missing) {
    return res.status(401).json({ success: false, message: 'Authentication required. No token provided.' });
  }
  if (result.invalid || !result.decoded) {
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

  next();
}

// Optional Auth (passes user if token exists, but doesn't block if guest)
function optionalAuthMiddleware(req, res, next) {
  const result = verifyRequestToken(req);
  if (result.decoded) {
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

module.exports = { authMiddleware, optionalAuthMiddleware, JWT_SECRET };
