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

function authMiddleware(req, res, next) {
  let token = null;
  let authType = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
    authType = 'bearer';
  } else if (req.cookies && req.cookies.token) {
    token = req.cookies.token;
    authType = 'cookie';
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'Authentication required. No token provided.' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    req.authType = authType;

    // CSRF Protection for state-changing requests authenticated via cookie
    const method = req.method.toUpperCase();
    if (authType === 'cookie' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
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
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }
}

// Optional Auth (passes user if token exists, but doesn't block if guest)
function optionalAuthMiddleware(req, res, next) {
  let token = null;
  let authType = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
    authType = 'bearer';
  } else if (req.cookies && req.cookies.token) {
    token = req.cookies.token;
    authType = 'cookie';
  }

  if (token) {
    try {
      req.user = jwt.verify(token, JWT_SECRET);
      req.authType = authType;

      const method = req.method.toUpperCase();
      if (authType === 'cookie' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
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
    } catch (err) {
      // Ignore token verification failure for optional auth
    }
  }
  next();
}

module.exports = { authMiddleware, optionalAuthMiddleware, JWT_SECRET };
