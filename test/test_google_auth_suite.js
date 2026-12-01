/**
 * READORA — Google OAuth 2.0, Onboarding, Session Security & Auth UI Test Suite
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const TEST_DB_PATH = path.join(__dirname, 'test_google_auth.db');
const TEST_PORT = 5088;

process.env.DB_PATH = TEST_DB_PATH;
process.env.PORT = String(TEST_PORT);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_readora_google_oauth_suite_12345';
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.GOOGLE_CALLBACK_URL;

function cleanTestDb() {
  for (const ext of ['', '-wal', '-shm']) {
    const f = TEST_DB_PATH + ext;
    if (fs.existsSync(f)) {
      try { fs.unlinkSync(f); } catch (e) {}
    }
  }
}

cleanTestDb();

function request(method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    let bodyStr = null;
    if (body !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      bodyStr = JSON.stringify(body);
      reqHeaders['Content-Length'] = Buffer.byteLength(bodyStr);
    }

    const req = http.request({
      hostname: 'localhost',
      port: TEST_PORT,
      path: reqPath,
      method,
      headers: reqHeaders
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) { json = data; }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          data: json,
          raw: data
        });
      });
    });

    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function parseSetCookies(setCookieHeaders = []) {
  const jar = {};
  for (const raw of setCookieHeaders) {
    const firstPart = raw.split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (val === '' || /max-age=0/i.test(raw)) {
        delete jar[name];
      } else {
        jar[name] = val;
      }
    }
  }
  return jar;
}

function mergeCookies(jar, setCookieHeaders = []) {
  const next = { ...jar };
  for (const raw of setCookieHeaders) {
    const firstPart = raw.split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (val === '' || /max-age=0/i.test(raw)) {
        delete next[name];
      } else {
        next[name] = val;
      }
    }
  }
  return next;
}

function cookieHeader(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}

let serverInstance = null;
let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function test(name, fn) {
  process.stdout.write(`  Testing: ${name}... `);
  try {
    await fn();
    console.log('✔ PASS');
    passed++;
  } catch (err) {
    console.log('✖ FAIL');
    console.error('    Reason:', err.message);
    failed++;
  }
}

async function run() {
  console.log('\n======================================================');
  console.log('   READORA GOOGLE OAUTH & ONBOARDING VERIFICATION');
  console.log('======================================================\n');

  const express = require('express');
  const cookieParser = require('cookie-parser');
  const { db, initDB } = require('../db/database');
  const { ensureCsrfCookie } = require('../middleware/csrfMiddleware');
  const authRoutes = require('../routes/auth');
  const userRoutes = require('../routes/users');

  await initDB();

  const app = express();
  app.use(cookieParser());
  app.use(ensureCsrfCookie);
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.get('/login', (req, res) => res.sendFile(path.join(__dirname, '..', 'login.html')));
  app.get('/signup', (req, res) => res.sendFile(path.join(__dirname, '..', 'account.html')));
  app.get('/onboarding', (req, res) => res.sendFile(path.join(__dirname, '..', 'onboarding.html')));
  app.get('/auth.css', (req, res) => res.sendFile(path.join(__dirname, '..', 'auth.css')));

  serverInstance = app.listen(TEST_PORT);
  console.log(`Test auth server active on port ${TEST_PORT}.\n`);

  let googleSessionCookies = {};

  // 1. Minimal Signup & Login UI Structure + Mobile Responsiveness Audit
  await test('1. Signup/Login UI contains only 1 Google CTA and zero legacy bloat', async () => {
    const signupHtml = fs.readFileSync(path.join(__dirname, '..', 'account.html'), 'utf8');
    const loginHtml = fs.readFileSync(path.join(__dirname, '..', 'login.html'), 'utf8');
    const onboardingHtml = fs.readFileSync(path.join(__dirname, '..', 'onboarding.html'), 'utf8');
    const authCss = fs.readFileSync(path.join(__dirname, '..', 'auth.css'), 'utf8');

    assert(signupHtml.includes('Create your account'), 'Signup page missing heading');
    assert(signupHtml.includes('Join the READORA community'), 'Signup page missing subtitle');
    assert(signupHtml.includes('Continue with Google'), 'Signup page missing Google button');
    assert((signupHtml.match(/btn-google-continue/g) || []).length === 1, 'Signup page must have exactly 1 Google button');
    assert(signupHtml.includes('href="/login"'), 'Signup page missing Sign in link');

    const forbidden = ['Discord', 'GitHub', 'Remember Me', 'Forgot Password', 'Send Verification OTP', 'OR CONTINUE WITH', 'OR REGISTER WITH', 'type="password"', 'simulateOAuth', 'custom-google-email'];
    for (const token of forbidden) {
      assert(!signupHtml.includes(token), `Signup page should not contain "${token}"`);
      assert(!loginHtml.includes(token), `Login page should not contain "${token}"`);
    }

    assert((loginHtml.match(/btn-google-continue/g) || []).length === 1, 'Login page must have exactly 1 Google button');
    assert(loginHtml.includes('href="/signup"'), 'Login page missing Create account link');
    assert(onboardingHtml.includes('id="onboarding-username"') && onboardingHtml.includes('id="onboarding-name"'), 'Onboarding form inputs missing');
    assert(authCss.includes('overflow-x: hidden') && authCss.includes('@media (max-width: 480px)') && authCss.includes('100dvh'), 'Mobile responsive styles missing in auth.css');
  });

  // 2. Missing / Unconfigured Google OAuth Handling
  await test('2. Unconfigured Google OAuth fails safely without exposing secrets', async () => {
    const cfgRes = await request('GET', '/api/auth/google/config');
    assert(cfgRes.status === 200, 'Expected 200 on config');
    assert(cfgRes.data.configured === false && cfgRes.data.redirectFlowConfigured === false, 'Expected configured=false');
    assert(!('clientSecret' in cfgRes.data), 'Config endpoint must never expose clientSecret');

    const startRes = await request('GET', '/api/auth/google?mode=signup', null, { Accept: 'text/html' });
    assert(startRes.status === 302, 'Expected 302 redirect back with error');
    assert((startRes.headers.location || '').startsWith('/signup?error='), `Expected /signup?error= redirect, got ${startRes.headers.location}`);

    const startJsonRes = await request('GET', '/api/auth/google?format=json');
    assert(startJsonRes.status === 503, `Expected 503 JSON when unconfigured, got ${startJsonRes.status}`);

    const postNoCred = await request('POST', '/api/auth/google', { email: 'spoof@gmail.com', name: 'Spoof' });
    assert(postNoCred.status === 400, `Expected 400 rejecting raw email login without credential, got ${postNoCred.status}`);

    const postNoClientId = await request('POST', '/api/auth/google', { credential: 'abc.def.ghi' });
    assert(postNoClientId.status === 503, `Expected 503 when GOOGLE_CLIENT_ID missing, got ${postNoClientId.status}`);
  });

  // Configure test Google OAuth credentials (no real secret)
  process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret-value';

  // 3. Cryptographic ID Token Rejections (fake JWT, wrong audience, unverified email)
  await test('3. Rejects unsigned JWTs, wrong audience, untrusted issuer, and unverified emails', async () => {
    // Test real OAuth2Client verification rejection against an unsigned crafted JWT
    authRoutes._setTestGoogleAdapter(null);
    const fakeHeader = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const fakePayload = Buffer.from(JSON.stringify({ sub: '123', email: 'attacker@gmail.com', email_verified: true })).toString('base64url');
    const unsignedJwt = `${fakeHeader}.${fakePayload}.sig`;

    const badSigRes = await request('POST', '/api/auth/google', { credential: unsignedJwt });
    assert(badSigRes.status === 401, `Unsigned JWT must be rejected with 401, got ${badSigRes.status}`);

    // Now test claim validation (unverified email, wrong audience, wrong issuer)
    authRoutes._setTestGoogleAdapter({
      verifyIdToken: async (token) => {
        if (token === 'unverified_tok') {
          return {
            sub: 'sub_unverified',
            email: 'unverified_user@gmail.com',
            email_verified: false,
            iss: 'https://accounts.google.com',
            aud: process.env.GOOGLE_CLIENT_ID
          };
        }
        if (token === 'wrong_aud_tok') {
          return {
            sub: 'sub_aud',
            email: 'wrongaud@gmail.com',
            email_verified: true,
            iss: 'https://accounts.google.com',
            aud: 'different-client-id.apps.googleusercontent.com'
          };
        }
        if (token === 'wrong_iss_tok') {
          return {
            sub: 'sub_iss',
            email: 'wrongiss@gmail.com',
            email_verified: true,
            iss: 'https://evil.example.com',
            aud: process.env.GOOGLE_CLIENT_ID
          };
        }
        throw new Error('Bad token');
      }
    });

    const unverifiedRes = await request('POST', '/api/auth/google', { credential: 'unverified_tok' });
    assert(unverifiedRes.status === 403, `Expected 403 for unverified email, got ${unverifiedRes.status}`);
    const unverifiedRow = await db.getAsync(`SELECT id FROM users WHERE LOWER(email) = ?`, ['unverified_user@gmail.com']);
    assert(!unverifiedRow, 'Unverified Google email must never create a user account');

    const wrongAudRes = await request('POST', '/api/auth/google', { credential: 'wrong_aud_tok' });
    assert(wrongAudRes.status === 401, `Expected 401 for wrong audience, got ${wrongAudRes.status}`);

    const wrongIssRes = await request('POST', '/api/auth/google', { credential: 'wrong_iss_tok' });
    assert(wrongIssRes.status === 401, `Expected 401 for untrusted issuer, got ${wrongIssRes.status}`);
  });

  // 4. Full OAuth 2.0 Redirect + State CSRF Validation + New User Onboarding Redirect
  await test('4. OAuth 2.0 flow validates state, creates verified new user, and redirects to /onboarding', async () => {
    const startRes = await request('GET', '/api/auth/google?mode=signup');
    assert(startRes.status === 302, `Expected 302 redirect to Google, got ${startRes.status}`);
    const location = startRes.headers.location || '';
    assert(location.startsWith('https://accounts.google.com/o/oauth2/v2/auth'), 'Must redirect to official Google OAuth endpoint');
    assert(location.includes('code_challenge_method=S256'), 'Must include PKCE S256 challenge');

    const parsedAuthUrl = new URL(location);
    const state = parsedAuthUrl.searchParams.get('state');
    assert(state && state.length >= 32, 'Missing OAuth CSRF state');

    const stateCookies = parseSetCookies(startRes.headers['set-cookie']);
    assert(stateCookies.readora_oauth_state, 'Missing httpOnly oauth state cookie');

    // Mismatched state must be rejected cleanly
    const badStateRes = await request('GET', `/api/auth/google/callback?code=fake&state=wrongstate`, null, {
      Cookie: cookieHeader(stateCookies)
    });
    assert(badStateRes.status === 302 && (badStateRes.headers.location || '').startsWith('/signup?error='), 'Invalid state must redirect with error');

    // Valid callback with verified new Google user
    authRoutes._setTestGoogleAdapter({
      exchangeCode: async ({ code, clientId, clientSecret }) => {
        assert(code === 'valid_auth_code_123', 'Expected auth code forwarded');
        assert(clientId === process.env.GOOGLE_CLIENT_ID && clientSecret === process.env.GOOGLE_CLIENT_SECRET, 'Expected OAuth client credentials');
        return { id_token: 'valid_new_user_id_token' };
      },
      verifyIdToken: async (idToken) => {
        assert(idToken === 'valid_new_user_id_token', 'Unexpected idToken');
        return {
          sub: 'google_sub_meera_001',
          email: 'meera.kapoor@gmail.com',
          email_verified: true,
          name: 'Meera Kapoor',
          picture: 'https://lh3.googleusercontent.com/a/meera-avatar',
          iss: 'https://accounts.google.com',
          aud: process.env.GOOGLE_CLIENT_ID
        };
      }
    });

    const cbRes = await request('GET', `/api/auth/google/callback?code=valid_auth_code_123&state=${encodeURIComponent(state)}`, null, {
      Cookie: cookieHeader(stateCookies)
    });
    assert(cbRes.status === 302, `Expected 302 after callback, got ${cbRes.status}`);
    assert(cbRes.headers.location === '/onboarding', `New user must be redirected to /onboarding, got ${cbRes.headers.location}`);

    googleSessionCookies = mergeCookies(stateCookies, cbRes.headers['set-cookie']);
    assert(googleSessionCookies.token && googleSessionCookies.readora_csrf, 'Callback must issue token and CSRF cookies');

    const meRes = await request('GET', '/api/auth/me', null, {
      Cookie: cookieHeader(googleSessionCookies)
    });
    assert(meRes.status === 200 && meRes.data.success, 'Authenticated cookie should work on /api/auth/me');
    assert(meRes.data.user.onboarding_completed === false, 'New Google user must have onboarding_completed=false');
    assert(meRes.data.user.name === 'Meera Kapoor', 'Google profile name should populate display name');
    assert(meRes.data.user.email_verified === true, 'email_verified must be true');
  });

  // 5. Onboarding Username Uniqueness, CSRF Protection, and Display Name Update
  await test('5. Onboarding enforces CSRF, unique username, editable display name, and completion', async () => {
    // Cookie auth without X-CSRF-Token must be blocked (403)
    const noCsrfRes = await request('POST', '/api/auth/onboarding', { name: 'Meera K', username: 'meera_writes' }, {
      Cookie: cookieHeader(googleSessionCookies)
    });
    assert(noCsrfRes.status === 403, `Expected 403 without CSRF token, got ${noCsrfRes.status}`);

    // Duplicate handle (@harshbansal from seed data) must return 409
    const dupRes = await request('POST', '/api/auth/onboarding', { name: 'Meera K', username: 'harshbansal' }, {
      Cookie: cookieHeader(googleSessionCookies),
      'X-CSRF-Token': googleSessionCookies.readora_csrf
    });
    assert(dupRes.status === 409, `Expected 409 for taken username, got ${dupRes.status}`);

    // Valid unique username + edited display name
    const okRes = await request('POST', '/api/auth/onboarding', { name: 'Meera K.', username: 'meera_writes' }, {
      Cookie: cookieHeader(googleSessionCookies),
      'X-CSRF-Token': googleSessionCookies.readora_csrf
    });
    assert(okRes.status === 200 && okRes.data.success, `Expected 200 completing onboarding, got ${okRes.status}`);
    assert(okRes.data.user.handle === '@meera_writes', `Expected @meera_writes, got ${okRes.data.user.handle}`);
    assert(okRes.data.user.name === 'Meera K.', `Expected edited name 'Meera K.', got ${okRes.data.user.name}`);
    assert(okRes.data.user.onboarding_completed === true, 'onboarding_completed must now be true');

    googleSessionCookies = mergeCookies(googleSessionCookies, okRes.headers['set-cookie']);
  });

  // 6. Existing User Google Sign-In Skips Onboarding & Prevents Duplicate Accounts
  await test('6. Existing Google user logs in directly to / without onboarding or duplicate row', async () => {
    const startRes = await request('GET', '/api/auth/google?mode=login');
    const state = new URL(startRes.headers.location).searchParams.get('state');
    const stateCookies = parseSetCookies(startRes.headers['set-cookie']);

    authRoutes._setTestGoogleAdapter({
      exchangeCode: async () => ({ id_token: 'existing_meera_token' }),
      verifyIdToken: async () => ({
        sub: 'google_sub_meera_001',
        email: 'meera.kapoor@gmail.com',
        email_verified: true,
        name: 'Meera Kapoor',
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID
      })
    });

    const cbRes = await request('GET', `/api/auth/google/callback?code=returning_code&state=${encodeURIComponent(state)}`, null, {
      Cookie: cookieHeader(stateCookies)
    });
    assert(cbRes.status === 302 && cbRes.headers.location === '/', `Returning user must redirect to /, got ${cbRes.headers.location}`);

    const countRow = await db.getAsync(`SELECT COUNT(*) as cnt FROM users WHERE LOWER(email) = ?`, ['meera.kapoor@gmail.com']);
    assert(Number(countRow.cnt) === 1, 'Returning Google login must not duplicate user record');

    // Legacy user (Harsh) signing in via verified Google email also bypasses onboarding
    authRoutes._setTestGoogleAdapter({
      verifyIdToken: async () => ({
        sub: 'google_sub_harsh_existing',
        email: 'harsh@readora.app',
        email_verified: true,
        name: 'Harsh Bansal',
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID
      })
    });

    const legacyOk = await request('POST', '/api/auth/google', { credential: 'legacy_harsh_token' });
    assert(legacyOk.status === 200 && legacyOk.data.success, 'Existing account with verified Google email should log in');
    assert(legacyOk.data.needsOnboarding === false, 'Existing account must not be forced through onboarding');
    assert(legacyOk.data.user.handle === '@harshbansal', 'Existing user handle must be preserved');
  });

  // 7. Logout Clears Session Cookie & Protected Routes Return 401
  await test('7. Logout clears session cookie and protected routes reject subsequent requests', async () => {
    const beforeLogout = await request('GET', '/api/auth/me', null, {
      Cookie: cookieHeader(googleSessionCookies)
    });
    assert(beforeLogout.status === 200, 'Expected 200 before logout');

    const logoutRes = await request('POST', '/api/auth/logout', {}, {
      Cookie: cookieHeader(googleSessionCookies)
    });
    assert(logoutRes.status === 200 && logoutRes.data.success, 'Expected 200 from /api/auth/logout');

    googleSessionCookies = mergeCookies(googleSessionCookies, logoutRes.headers['set-cookie']);
    assert(!googleSessionCookies.token, 'Session token cookie must be cleared on logout');

    const afterLogoutMe = await request('GET', '/api/auth/me', null, {
      Cookie: cookieHeader(googleSessionCookies)
    });
    assert(afterLogoutMe.status === 401, `Protected /api/auth/me must return 401 after logout, got ${afterLogoutMe.status}`);

    const afterLogoutOnboarding = await request('POST', '/api/auth/onboarding', { name: 'X', username: 'test_x' }, {
      Cookie: cookieHeader(googleSessionCookies)
    });
    assert(afterLogoutOnboarding.status === 401, `Protected /api/auth/onboarding must return 401 after logout, got ${afterLogoutOnboarding.status}`);
  });

  // 8. Profile Dropdown, Immediate Session Hydration & Sign Out UI State
  await test('8. Profile dropdown shows user info + Sign Out when authenticated and Login to READORA when logged out', async () => {
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

    assert(indexHtml.includes('id="user-profile-dropdown"'), 'index.html missing #user-profile-dropdown');
    assert(!indexHtml.includes('<span class="user-name-label" id="user-display-name">Harsh</span>'), 'index.html must not hardcode logged-in user Harsh');
    assert(serverJs.includes("Cache-Control', 'no-cache'"), 'server.js must send no-cache on html/js/css assets');

    assert(appJs.includes('this.refreshAuthState()'), 'init() must hydrate auth state immediately');
    assert(appJs.includes('renderProfileDropdown()'), 'app.js must implement renderProfileDropdown()');
    assert(appJs.includes('Sign Out') && appJs.includes('Login to READORA'), 'Dropdown must support both Sign Out and Login to READORA');
    assert(appJs.includes('/api/auth/logout'), 'app.js logout() must call /api/auth/logout');
  });

  // 9. Production Cookie Security, Proxy Trust, CORS & Dynamic Callback URLs
  await test('9. Production cookie security, trust proxy, CORS & CALLBACK_URL/SERVER_URL resolution work cleanly', async () => {
    const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert(serverJs.includes("app.set('trust proxy', 1)"), 'server.js must set trust proxy = 1');
    assert(serverJs.includes('CLIENT_URL') && serverJs.includes('credentials: true'), 'server.js must configure CORS with CLIENT_URL and credentials: true');
    assert(serverJs.includes('scriptSrcAttr') && serverJs.includes("'unsafe-inline'"), 'server.js CSP must allow scriptSrcAttr unsafe-inline for onclick UI actions');

    const prevNodeEnv = process.env.NODE_ENV;
    const prevGoogleCallback = process.env.GOOGLE_CALLBACK_URL;
    const prevCallbackUrl = process.env.CALLBACK_URL;
    const prevServerUrl = process.env.SERVER_URL;

    try {
      // Check CALLBACK_URL fallback when GOOGLE_CALLBACK_URL is unset
      delete process.env.GOOGLE_CALLBACK_URL;
      process.env.CALLBACK_URL = 'https://readora-app.onrender.com/api/auth/google/callback';
      delete process.env.SERVER_URL;

      let cfgRes = await request('GET', '/api/auth/google/config');
      assert(cfgRes.status === 200 && cfgRes.data.callbackUrl === 'https://readora-app.onrender.com/api/auth/google/callback', `Expected CALLBACK_URL fallback, got ${cfgRes.data.callbackUrl}`);

      // Check SERVER_URL fallback when both GOOGLE_CALLBACK_URL and CALLBACK_URL are unset
      delete process.env.CALLBACK_URL;
      process.env.SERVER_URL = 'https://readora-custom.onrender.com/';
      cfgRes = await request('GET', '/api/auth/google/config');
      assert(cfgRes.status === 200 && cfgRes.data.callbackUrl === 'https://readora-custom.onrender.com/api/auth/google/callback', `Expected SERVER_URL fallback, got ${cfgRes.data.callbackUrl}`);

      // Guard against misconfigured localhost GOOGLE_CALLBACK_URL on Render host
      delete process.env.SERVER_URL;
      process.env.GOOGLE_CALLBACK_URL = 'http://localhost:5000/api/auth/google/callback';
      cfgRes = await request('GET', '/api/auth/google/config', null, { Host: 'readora-app.onrender.com' });
      assert(cfgRes.status === 200 && cfgRes.data.callbackUrl === 'https://readora-app.onrender.com/api/auth/google/callback', `Expected Render HTTPS callback when localhost env is leaked, got ${cfgRes.data.callbackUrl}`);

      // Guard against non-HTTP env values (e.g. accidental database URI) in GOOGLE_CALLBACK_URL
      process.env.GOOGLE_CALLBACK_URL = 'postgresql://user:secret@host/db';
      cfgRes = await request('GET', '/api/auth/google/config', null, { Host: 'readora-app.onrender.com' });
      assert(cfgRes.status === 200 && cfgRes.data.callbackUrl === 'https://readora-app.onrender.com/api/auth/google/callback', `Expected Render HTTPS callback instead of non-HTTP URI, got ${cfgRes.data.callbackUrl}`);

      // Restore localhost behavior for localhost Host requests
      process.env.GOOGLE_CALLBACK_URL = 'http://localhost:5000/api/auth/google/callback';
      cfgRes = await request('GET', '/api/auth/google/config');
      assert(cfgRes.status === 200 && cfgRes.data.callbackUrl === 'http://localhost:5000/api/auth/google/callback', `Expected localhost callback on localhost Host, got ${cfgRes.data.callbackUrl}`);

      // Check non-production OAuth state cookie attributes
      process.env.NODE_ENV = 'development';
      const devOauthRes = await request('GET', '/api/auth/google');
      assert(devOauthRes.status === 302, `Expected 302 in dev mode, got ${devOauthRes.status}`);
      const devCookies = devOauthRes.headers['set-cookie'] || [];
      const devStateCookie = devCookies.find(c => c.startsWith('readora_oauth_state='));
      assert(devStateCookie, 'Dev OAuth start must set readora_oauth_state cookie');
      assert(/SameSite=Lax/i.test(devStateCookie), `Expected SameSite=Lax in dev cookie, got ${devStateCookie}`);
      assert(!/;\s*Secure(?:;|$)/i.test(devStateCookie), `Did not expect Secure in dev cookie, got ${devStateCookie}`);
      assert(/Path=\/(?:;|$)/i.test(devStateCookie), `Expected Path=/ in dev cookie, got ${devStateCookie}`);

      // Check production OAuth state cookie attributes (Secure + SameSite=None + Path=/)
      process.env.NODE_ENV = 'production';
      const prodOauthRes = await request('GET', '/api/auth/google');
      assert(prodOauthRes.status === 302, `Expected 302 in prod mode, got ${prodOauthRes.status}`);
      const prodCookies = prodOauthRes.headers['set-cookie'] || [];
      const prodStateCookie = prodCookies.find(c => c.startsWith('readora_oauth_state='));
      assert(prodStateCookie, 'Prod OAuth start must set readora_oauth_state cookie');
      assert(/SameSite=None/i.test(prodStateCookie), `Expected SameSite=None in prod cookie, got ${prodStateCookie}`);
      assert(/;\s*Secure(?:;|$)/i.test(prodStateCookie), `Expected Secure in prod cookie, got ${prodStateCookie}`);
      assert(/Path=\/(?:;|$)/i.test(prodStateCookie), `Expected Path=/ in prod cookie, got ${prodStateCookie}`);

      // Check production CSRF endpoint cookie attributes
      const prodCsrfRes = await request('GET', '/api/auth/csrf-token');
      assert(prodCsrfRes.status === 200, `Expected 200 from /csrf-token, got ${prodCsrfRes.status}`);
      const csrfCookies = prodCsrfRes.headers['set-cookie'] || [];
      const prodCsrfCookie = csrfCookies.find(c => c.startsWith('readora_csrf='));
      assert(prodCsrfCookie && /SameSite=None/i.test(prodCsrfCookie) && /;\s*Secure(?:;|$)/i.test(prodCsrfCookie), `Expected Secure + SameSite=None on CSRF cookie in prod, got ${prodCsrfCookie}`);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
      if (prevGoogleCallback === undefined) delete process.env.GOOGLE_CALLBACK_URL; else process.env.GOOGLE_CALLBACK_URL = prevGoogleCallback;
      if (prevCallbackUrl === undefined) delete process.env.CALLBACK_URL; else process.env.CALLBACK_URL = prevCallbackUrl;
      if (prevServerUrl === undefined) delete process.env.SERVER_URL; else process.env.SERVER_URL = prevServerUrl;
    }
  });

  if (serverInstance) serverInstance.close();
  cleanTestDb();

  console.log('\n------------------------------------------------------');
  console.log(`Google Auth Results: ${passed} passed, ${failed} failed`);
  console.log('------------------------------------------------------\n');

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal suite error:', err);
  if (serverInstance) serverInstance.close();
  process.exit(1);
});
