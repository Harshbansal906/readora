/**
 * READORA — Social Connections, Navigation, Profiles & Persistent Messaging Verification Suite
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const jwt = require('jsonwebtoken');

const TEST_DB_PATH = path.join(__dirname, 'test_social_nav.db');
const TEST_PORT = 5089;

process.env.DB_PATH = TEST_DB_PATH;
process.env.PORT = String(TEST_PORT);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_social_nav_suite_abcdef12345';
process.env.LIVEKIT_API_KEY = 'test_lk_key_social';
process.env.LIVEKIT_API_SECRET = 'test_lk_secret_32_characters_long_val';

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
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: json, text: data });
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
      if (val === '' || /max-age=0/i.test(raw)) delete jar[name];
      else jar[name] = val;
    }
  }
  return jar;
}

function cookieHeader(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}

async function run() {
  console.log('\n======================================================');
  console.log('   READORA SOCIAL, NAVIGATION, PROFILES & CHAT SUITE');
  console.log('======================================================\n');

  const express = require('express');
  const cookieParser = require('cookie-parser');
  const bcrypt = require('bcryptjs');
  const { db, initDB } = require('../db/database');
  const { ensureCsrfCookie } = require('../middleware/csrfMiddleware');

  await initDB();

  const app = express();
  app.use(cookieParser());
  app.use(ensureCsrfCookie);
  app.use(express.json());
  app.use('/api/auth', require('../routes/auth'));
  app.use('/api/posts', require('../routes/posts'));
  app.use('/api/users', require('../routes/users'));
  app.use('/api/friends', require('../routes/friends'));
  app.use('/api/connections', require('../routes/friends'));
  app.use('/api/notifications', require('../routes/notifications'));
  app.use('/api/calls', require('../routes/calls'));
  app.use('/api/search', require('../routes/search'));
  app.use('/api/conversations', require('../routes/conversations'));
  app.use('/api/messages', require('../routes/messages'));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(TEST_PORT, resolve));
  console.log(`Social & navigation test server active on port ${TEST_PORT}.\n`);

  let passed = 0;
  let failed = 0;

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

  let tokenA, tokenB, tokenC;
  let cookiesA = {}, cookiesB = {};
  const idA = 'usr_conn_a';
  const idB = 'usr_conn_b';
  const idC = 'usr_conn_c';
  let convABId = null;

  try {
    const hash = await bcrypt.hash('SecretPass123!', 10);
    await db.runAsync(`INSERT INTO users (id, name, email, handle, password_hash, avatar, bio) VALUES (?, 'Aarav Sharma', 'aarav@readora.app', '@aarav', ?, 'AS', 'Essayist on cities')`, [idA, hash]);
    await db.runAsync(`INSERT INTO users (id, name, email, handle, password_hash, avatar, bio) VALUES (?, 'Meera Nair', 'meera@readora.app', '@meera', ?, 'MN', 'Philosophy & code')`, [idB, hash]);
    await db.runAsync(`INSERT INTO users (id, name, email, handle, password_hash, avatar, bio) VALUES (?, 'Dev Patel', 'dev@readora.app', '@devpatel', ?, 'DP', 'Independent reader')`, [idC, hash]);

    const loginA = await request('POST', '/api/auth/login', { identifier: 'aarav@readora.app', password: 'SecretPass123!' });
    tokenA = loginA.body.token;
    cookiesA = parseSetCookies(loginA.headers['set-cookie']);

    const loginB = await request('POST', '/api/auth/login', { identifier: 'meera@readora.app', password: 'SecretPass123!' });
    tokenB = loginB.body.token;
    cookiesB = parseSetCookies(loginB.headers['set-cookie']);

    const loginC = await request('POST', '/api/auth/login', { identifier: 'dev@readora.app', password: 'SecretPass123!' });
    tokenC = loginC.body.token;

    // 1. Discover users, connection request, duplicate/self guards, notifications, accept/cancel/reject
    await test('1. Follow/Connection request lifecycle across User A & User B (send, notify, cancel, accept, reject)', async () => {
      // Discover shows real users with none status initially
      const discA = await request('GET', '/api/connections/discover', null, { Authorization: `Bearer ${tokenA}` });
      assert(discA.status === 200 && discA.body.users.some(u => u.id === idB && u.status === 'none'), 'Discover must list User B with none status');

      // Self-request blocked
      const selfRes = await request('POST', '/api/friends/request', { targetUserId: idA }, { Authorization: `Bearer ${tokenA}` });
      assert(selfRes.status === 400, 'Self request must be rejected with 400');

      // Non-existent user returns 404
      const missingRes = await request('POST', '/api/friends/request', { targetUserId: 'usr_nonexistent_999' }, { Authorization: `Bearer ${tokenA}` });
      assert(missingRes.status === 404, 'Deleted/missing user must return 404');

      // User A sends request to User B -> Requested
      const reqRes = await request('POST', '/api/friends/request', { targetUserId: idB }, { Authorization: `Bearer ${tokenA}` });
      assert(reqRes.status === 200 && reqRes.body.connectionStatus === 'requested', 'Expected requested connectionStatus');

      // Duplicate request is idempotent and does not duplicate notifications
      const dupRes = await request('POST', '/api/friends/request', { targetUserId: idB }, { Authorization: `Bearer ${tokenA}` });
      assert(dupRes.status === 200 && dupRes.body.status === 'pending_outgoing', 'Duplicate request must stay pending_outgoing');

      // User B sees incoming request & notification
      const reqListB = await request('GET', '/api/friends/requests', null, { Authorization: `Bearer ${tokenB}` });
      assert(reqListB.status === 200 && reqListB.body.incoming.some(u => u.id === idA), 'User B must see User A in incoming requests');
      const notifB = await request('GET', '/api/notifications', null, { Authorization: `Bearer ${tokenB}` });
      const friendReqNotifs = notifB.body.notifications.today.filter(n => n.type === 'friend_request' && n.actor.id === idA);
      assert(friendReqNotifs.length === 1, `Expected 1 friend_request notification, got ${friendReqNotifs.length}`);

      // Test cancelling pending outgoing request
      const cancelRes = await request('POST', '/api/friends/cancel', { targetUserId: idB }, { Authorization: `Bearer ${tokenA}` });
      assert(cancelRes.status === 200 && cancelRes.body.status === 'none', 'Cancel must revert status to none');
      const reqListB2 = await request('GET', '/api/friends/requests', null, { Authorization: `Bearer ${tokenB}` });
      assert(reqListB2.body.incoming.length === 0, 'Cancelled request must disappear from User B incoming');

      // Test rejecting a request from User C
      await request('POST', '/api/friends/request', { targetUserId: idB }, { Authorization: `Bearer ${tokenC}` });
      const rejectRes = await request('POST', '/api/friends/reject', { requesterId: idC }, { Authorization: `Bearer ${tokenB}` });
      assert(rejectRes.status === 200 && rejectRes.body.status === 'none', 'Reject must delete pending request');

      // User A sends again, User B accepts
      await request('POST', '/api/friends/request', { targetUserId: idB }, { Authorization: `Bearer ${tokenA}` });
      const accRes = await request('POST', '/api/friends/accept', { requesterId: idA }, { Authorization: `Bearer ${tokenB}` });
      assert(accRes.status === 200 && accRes.body.status === 'friends' && accRes.body.connectionStatus === 'connected', 'Accept must establish connected status');

      // Accepted friend_request notification must disappear immediately (including on repeat accept)
      const notifBAfterAccept = await request('GET', '/api/notifications', null, { Authorization: `Bearer ${tokenB}` });
      const staleReqNotifs = notifBAfterAccept.body.notifications.today.filter(n => n.type === 'friend_request' && n.actor.id === idA);
      assert(staleReqNotifs.length === 0, `Accepted friend_request notification must be cleared, found ${staleReqNotifs.length}`);

      // Both users see connection status on status & connections list
      const stA = await request('GET', `/api/friends/status/${idB}`, null, { Authorization: `Bearer ${tokenA}` });
      const stB = await request('GET', `/api/friends/status/${idA}`, null, { Authorization: `Bearer ${tokenB}` });
      assert(stA.body.status === 'friends' && stB.body.status === 'friends', 'Both users must see connected status');
    });

    // 2. Backend privacy enforcement on messaging and calling
    await test('2. Unrelated or pending users are blocked on backend messaging and calling APIs', async () => {
      // User A cannot start conversation with unconnected User C
      const convFail = await request('POST', `/api/conversations/${idC}`, null, { Authorization: `Bearer ${tokenA}` });
      assert(convFail.status === 403, `Unconnected conversation open must return 403, got ${convFail.status}`);

      // User A cannot call unconnected User C (/token and /missed)
      const callFail = await request('POST', '/api/calls/token', { targetUserId: idC }, { Authorization: `Bearer ${tokenA}` });
      assert(callFail.status === 403, `Unconnected call token must return 403, got ${callFail.status}`);
      const missedFail = await request('POST', '/api/calls/missed', { targetUserId: idC, room: 'fake' }, { Authorization: `Bearer ${tokenA}` });
      assert(missedFail.status === 403, `Unconnected missed call endpoint must return 403, got ${missedFail.status}`);

      // Connected User A <-> User B can open conversation & generate call token cleanly
      const convOk = await request('POST', `/api/conversations/${idB}`, null, { Authorization: `Bearer ${tokenA}` });
      assert(convOk.status === 200 && convOk.body.conversation && convOk.body.conversation.id, 'Connected users must open conversation');
      convABId = convOk.body.conversation.id;

      // Calling POST /api/conversations/:userId from User B returns the SAME conversation without duplicate
      const convOkB = await request('POST', `/api/conversations/${idA}`, null, { Authorization: `Bearer ${tokenB}` });
      assert(convOkB.status === 200 && convOkB.body.conversation.id === convABId, 'Reverse open must reuse existing conversation');

      // Outsider User C cannot read or post to User A <-> User B conversation
      const spyGet = await request('GET', `/api/conversations/${convABId}/messages`, null, { Authorization: `Bearer ${tokenC}` });
      assert(spyGet.status === 404, 'Outsider reading conversation must return 404');
      const spyPost = await request('POST', `/api/conversations/${convABId}/messages`, { body: 'Hijack' }, { Authorization: `Bearer ${tokenC}` });
      assert(spyPost.status === 404, 'Outsider posting to conversation must return 404');

      // Connected call token succeeds
      const callOk = await request('POST', '/api/calls/token', { targetUserId: idB }, { Authorization: `Bearer ${tokenA}` });
      assert(callOk.status === 200 && callOk.body.token, 'Connected call token must succeed');
    });

    // 3. Persistent messaging across refresh and logout/re-login
    await test('3. Messages persist chronologically across refresh, logout, and re-login', async () => {
      const m1 = await request('POST', `/api/conversations/${convABId}/messages`, { body: 'First persistent message' }, { Authorization: `Bearer ${tokenA}` });
      assert(m1.status === 201, 'Message 1 send failed');
      const m2 = await request('POST', `/api/conversations/${convABId}/messages`, { body: 'Second reply from Meera' }, { Authorization: `Bearer ${tokenB}` });
      assert(m2.status === 201, 'Message 2 send failed');

      // Simulate logout via cookie clear, then fresh login for User A
      const logoutRes = await request('POST', '/api/auth/logout', {}, { Cookie: cookieHeader(cookiesA) });
      assert(logoutRes.status === 200, 'Logout failed');

      const reloginA = await request('POST', '/api/auth/login', { identifier: 'aarav@readora.app', password: 'SecretPass123!' });
      assert(reloginA.status === 200, 'Relogin failed');
      const freshTokenA = reloginA.body.token;
      tokenA = freshTokenA;

      const listA = await request('GET', '/api/conversations', null, { Authorization: `Bearer ${freshTokenA}` });
      assert(listA.status === 200 && listA.body.conversations.length === 1, 'Inbox must keep conversation after logout/login');
      assert(listA.body.conversations[0].otherUser.id === idB && listA.body.conversations[0].unreadCount === 1, 'Inbox must show unread count and other user info');

      const histA = await request('GET', `/api/conversations/${convABId}/messages?limit=200`, null, { Authorization: `Bearer ${freshTokenA}` });
      assert(histA.status === 200 && histA.body.messages.length === 2, 'Expected full chronological history');
      assert(histA.body.messages[0].body === 'First persistent message' && histA.body.messages[1].body === 'Second reply from Meera', 'Chronological order mismatch');
      assert(histA.body.messages[0].sender_id === idA && histA.body.messages[1].sender_id === idB, 'Sender IDs must be preserved');
    });

    // 4. Removing connection disables future messages & calls cleanly
    await test('4. Removing connection makes chat read-only and blocks new calls on backend', async () => {
      const delConn = await request('DELETE', `/api/friends/${idB}`, null, { Authorization: `Bearer ${tokenA}` });
      assert(delConn.status === 200 && delConn.body.status === 'none', 'Removing connection failed');

      const msgBlocked = await request('POST', `/api/conversations/${convABId}/messages`, { body: 'Should be blocked' }, { Authorization: `Bearer ${tokenA}` });
      assert(msgBlocked.status === 403, `Expected 403 when messaging after removing connection, got ${msgBlocked.status}`);

      const callBlocked = await request('POST', '/api/calls/token', { targetUserId: idB }, { Authorization: `Bearer ${tokenA}` });
      assert(callBlocked.status === 403, `Expected 403 when calling after removing connection, got ${callBlocked.status}`);

      const histReadOnly = await request('GET', `/api/conversations/${convABId}/messages`, null, { Authorization: `Bearer ${tokenA}` });
      assert(histReadOnly.status === 200 && histReadOnly.body.isReadOnly === true && histReadOnly.body.messages.length === 2, 'Existing message history must remain readable read-only');
    });

    // 5. Clickable real-ID profiles from articles, comments, notifications, search
    await test('5. Profile endpoint resolves real user IDs & comments/search expose user_id', async () => {
      const artRes = await request('POST', '/api/posts/article', {
        title: 'Cities & Solitude',
        subtitle: 'Refined notes',
        category: 'Culture',
        content: 'Real essay body stored in database.'
      }, { Authorization: `Bearer ${tokenB}` });
      assert(artRes.status === 201, 'Article creation failed');
      const postId = artRes.body.post.id;

      const cmtRes = await request('POST', `/api/posts/${postId}/comment`, { text: 'Thoughtful piece!' }, { Authorization: `Bearer ${tokenA}` });
      assert(cmtRes.status === 201, 'Comment failed');

      const singlePost = await request('GET', `/api/posts/single/${postId}`, null, { Authorization: `Bearer ${tokenB}` });
      assert(singlePost.status === 200 && singlePost.body.post.author_id === idB, 'Post must expose author_id');
      assert(singlePost.body.post.comments[0].user_id === idA && singlePost.body.post.comments[0].handle === '@aarav', 'Comment must expose commenter user_id and handle');

      // Profile lookup by real user ID (not just handle)
      const profById = await request('GET', `/api/posts/profile/${idB}`, null, { Authorization: `Bearer ${tokenA}` });
      assert(profById.status === 200 && profById.body.profile.id === idB && profById.body.profile.handle === '@meera', 'Profile must resolve cleanly by user ID');
      assert(profById.body.profile.connectionStatus === 'none', 'Profile must expose connectionStatus');

      const searchRes = await request('GET', '/api/search?q=Cities', null, { Authorization: `Bearer ${tokenA}` });
      assert(searchRes.status === 200 && searchRes.body.essays[0].author_id === idB, 'Search essay results must include author_id');
    });

    // 6. Auth persistence with stale localStorage Bearer token + valid cookie (Back / refresh defense)
    await test('6. Valid httpOnly cookie preserves auth even when stale Bearer token is sent alongside it', async () => {
      const expiredToken = jwt.sign({ id: idA, name: 'Aarav' }, process.env.JWT_SECRET, { expiresIn: -10 });
      // Valid cookie without Bearer works
      const cookieOnly = await request('GET', '/api/auth/me', null, { Cookie: cookieHeader(cookiesB) });
      assert(cookieOnly.status === 200 && cookieOnly.body.user.id === idB, 'Cookie auth must succeed');

      // Stale Bearer + valid cookie falls back to valid cookie instead of falsely signing user out with 401
      const fallbackRes = await request('GET', '/api/auth/me', null, {
        Authorization: `Bearer ${expiredToken}`,
        Cookie: cookieHeader(cookiesB)
      });
      assert(fallbackRes.status === 200 && fallbackRes.body.user.id === idB && fallbackRes.body.authType === 'cookie', 'Stale Bearer + valid cookie must keep user signed in via cookie fallback');

      // Invalid Bearer WITHOUT any valid cookie still rejects with 401
      const badOnly = await request('GET', '/api/auth/me', null, {
        Authorization: `Bearer ${expiredToken}`
      });
      assert(badOnly.status === 401, 'Expired token without valid cookie must still return 401');
    });

    // 7. Frontend wiring checks for scroll restoration, clickable identities, connections UI & navigation safety
    await test('7. Frontend app.js & index.html wire Back/scroll restoration, clickable identities & connections UI', async () => {
      const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
      const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

      assert(indexHtml.includes('id="connections-view"') && indexHtml.includes('href="#/connections"'), 'index.html must include Connections view and nav');
      assert(appJs.includes('scrollRestoration') && appJs.includes('scrollPositions') && appJs.includes('applyNavigationScroll'), 'app.js must implement SPA scroll tracking and Back restoration');
      assert(appJs.includes('renderConnectionsView') && appJs.includes('Received Requests') && appJs.includes('Sent Requests'), 'app.js must render Connections Hub sections');
      assert(appJs.includes('renderProfileConnectionControls') && appJs.includes('Remove Connection') && appJs.includes('Requested'), 'app.js must render exact profile relationship controls');
      assert(appJs.includes('respondToConnectionNotification') && appJs.includes('notif-actor-link'), 'Notifications must support clickable actor profile and Accept/Reject actions');
      assert(appJs.includes('loadOlderMessages') && appJs.includes('chat-user-link'), 'Messages must support older history loading and clickable chat header profile');
      assert(!appJs.includes("window.location.href = 'login.html'") || !appJs.includes('mobProfileBtn.addEventListener') ? true : !appJs.match(/mobProfileBtn[\s\S]{0,400}login\.html/), 'Mobile profile button must use hash navigation without forcing login.html redirect');
    });

  } finally {
    server.close();
    cleanTestDb();
  }

  console.log('\n------------------------------------------------------');
  console.log(`Social & Navigation Results: ${passed} passed, ${failed} failed`);
  console.log('------------------------------------------------------\n');

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal suite error:', err);
  process.exit(1);
});
