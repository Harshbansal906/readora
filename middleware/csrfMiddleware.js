const crypto = require('crypto');

const isProd = process.env.NODE_ENV === 'production';
const CSRF_COOKIE_NAME = 'readora_csrf';

function generateCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Middleware ensuring every visitor has an anti-CSRF token cookie.
 * httpOnly is false so that legitimate client-side JavaScript (e.g. app.js)
 * can read the cookie value and submit it in the X-CSRF-Token request header.
 */
function ensureCsrfCookie(req, res, next) {
  if (!req.cookies || !req.cookies[CSRF_COOKIE_NAME]) {
    const prod = process.env.NODE_ENV === 'production';
    const token = generateCsrfToken();
    res.cookie(CSRF_COOKIE_NAME, token, {
      httpOnly: false,
      secure: prod,
      sameSite: prod ? 'none' : 'lax',
      path: '/'
    });
    req.cookies = req.cookies || {};
    req.cookies[CSRF_COOKIE_NAME] = token;
  }
  next();
}

/**
 * Validates CSRF token for state-changing requests authenticated via cookie.
 * - Requests authenticated via `Authorization: Bearer <token>` are immune to CSRF
 *   because browsers never automatically attach custom Authorization headers across origins.
 * - Requests using ambient session cookies (req.authType === 'cookie') MUST supply a matching
 *   CSRF token in headers (X-CSRF-Token or X-XSRF-Token) or body (_csrf).
 */
function validateCsrfToken(req, res, next) {
  const method = req.method.toUpperCase();
  const isStateChanging = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

  // Non-mutating methods (GET, HEAD, OPTIONS) do not require CSRF validation
  if (!isStateChanging) {
    return next();
  }

  // Only requests authenticated via ambient browser cookies require CSRF token
  if (req.authType !== 'cookie') {
    return next();
  }

  const clientToken = req.headers['x-csrf-token'] || 
                      req.headers['x-xsrf-token'] || 
                      (req.body && req.body._csrf);
  const cookieToken = req.cookies && req.cookies[CSRF_COOKIE_NAME];

  if (!clientToken || !cookieToken || clientToken !== cookieToken) {
    return res.status(403).json({
      success: false,
      message: 'Invalid or missing CSRF token. State-changing requests authenticated via session cookies must include a valid X-CSRF-Token header.'
    });
  }

  next();
}

module.exports = {
  CSRF_COOKIE_NAME,
  generateCsrfToken,
  ensureCsrfCookie,
  validateCsrfToken
};
