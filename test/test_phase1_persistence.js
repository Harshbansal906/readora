/**
 * READORA — Phase 1 Persistence, Social Actions, Profile Edit & SQL Portability Suite
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const TEST_DB_PATH = path.join(__dirname, 'test_phase1_persistence.db');
const TEST_PORT = 5099;

process.env.DB_PATH = TEST_DB_PATH;
process.env.PORT = String(TEST_PORT);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_readora_phase1_persistence_12345';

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
    const reqHeaders = { Connection: 'close', ...headers };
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
        resolve({ status: res.statusCode, headers: res.headers, data: json });
      });
    });

    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function mergeCookies(jar, setCookieHeaders = []) {
  const next = { ...jar };
  for (const raw of setCookieHeaders) {
    const firstPart = raw.split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (val === '' || /max-age=0/i.test(raw)) delete next[name];
      else next[name] = val;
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
  console.log('   READORA PHASE 1 — PERSISTENCE & PORTABILITY SUITE');
  console.log('======================================================\n');

  const express = require('express');
  const cookieParser = require('cookie-parser');
  const { initDB } = require('../db/database');
  const { ensureCsrfCookie } = require('../middleware/csrfMiddleware');
  const authRoutes = require('../routes/auth');
  const postRoutes = require('../routes/posts');
  const userRoutes = require('../routes/users');
  const friendsRoutes = require('../routes/friends');
  const notificationsRoutes = require('../routes/notifications');
  const conversationsRoutes = require('../routes/conversations');
  const messagesRoutes = require('../routes/messages');
  const callsRoutes = require('../routes/calls');

  await initDB();

  const buildApp = () => {
    const app = express();
    app.use(cookieParser());
    app.use(ensureCsrfCookie);
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/posts', postRoutes);
    app.use('/api/users', userRoutes);
    app.use('/api/friends', friendsRoutes);
    app.use('/api/notifications', notificationsRoutes);
    app.use('/api/conversations', conversationsRoutes);
    app.use('/api/messages', messagesRoutes);
    app.use('/api/calls', callsRoutes);
    return app;
  };

  serverInstance = buildApp().listen(TEST_PORT);
  console.log(`Phase 1 test server listening on port ${TEST_PORT}.\n`);

  // 1. SQL Portability & Frontend Persistence Wiring Verification
  await test('1. Backend routes have no unguarded SQLite-only datetime/MAX/last_insert_rowid calls', async () => {
    const routeFiles = ['users.js', 'friends.js', 'notifications.js', 'conversations.js', 'calls.js', 'posts.js'];
    for (const file of routeFiles) {
      const content = fs.readFileSync(path.join(__dirname, '..', 'routes', file), 'utf8');
      assert(!/datetime\('now'\)/i.test(content), `${file} still contains datetime('now')`);
      assert(!/MAX\(\s*0\s*,/i.test(content), `${file} still contains SQLite MAX(0, ...)`);
      if (file === 'posts.js') {
        assert(content.includes('if (!db.isPostgres)') && content.includes('CASE WHEN COALESCE'), 'posts.js portability guards missing');
        assert(content.includes('createdAt instanceof Date'), 'posts.js missing Date object handling');
      }
      if (file === 'notifications.js') {
        assert(content.includes('createdAt instanceof Date'), 'notifications.js missing Date object handling');
      }
    }

    const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    assert(!appJs.includes('DEFAULT_WRITERS'), 'app.js must not hardcode DEFAULT_WRITERS');
    assert(appJs.includes('/api/posts/featured-creators'), 'app.js must load writers from backend');
    assert(appJs.includes('/comment') && appJs.includes('/bookmark') && appJs.includes('/like'), 'app.js must wire comment, bookmark, like APIs');
    assert(appJs.includes('settings-profile-form') && appJs.includes('/api/auth/profile'), 'app.js must wire profile edit form');
  });

  // Create two test accounts via /api/auth/signup (test mode)
  let userACookies = {};
  let userBCookies = {};
  let userAId = null;

  const signupA = await request('POST', '/api/auth/signup', {
    name: 'Kabir Sen',
    email: 'kabir.phase1@readora.app',
    password: 'Password123!',
    handle: '@kabirsen'
  });
  assert(signupA.status === 201 && signupA.data.token, 'Failed to seed User A');
  userAId = signupA.data.user.id;

  const loginA = await request('POST', '/api/auth/login', {
    identifier: 'kabir.phase1@readora.app',
    password: 'Password123!'
  });
  userACookies = mergeCookies({}, loginA.headers['set-cookie']);

  const signupB = await request('POST', '/api/auth/signup', {
    name: 'Neha Verma',
    email: 'neha.phase1@readora.app',
    password: 'Password123!',
    handle: '@nehaverma'
  });
  assert(signupB.status === 201 && signupB.data.token, 'Failed to seed User B');
  const loginB = await request('POST', '/api/auth/login', {
    identifier: 'neha.phase1@readora.app',
    password: 'Password123!'
  });
  userBCookies = mergeCookies({}, loginB.headers['set-cookie']);

  // 2. Unauthenticated Guests Cannot Like, Bookmark, Comment, or Edit Profile
  await test('2. Unauthenticated requests to social mutations and profile edit return 401', async () => {
    const like401 = await request('POST', '/api/posts/post_welcome_2/like');
    assert(like401.status === 401, `Expected 401 on guest like, got ${like401.status}`);
    const bm401 = await request('POST', '/api/posts/post_welcome_2/bookmark');
    assert(bm401.status === 401, `Expected 401 on guest bookmark, got ${bm401.status}`);
    const cmt401 = await request('POST', '/api/posts/post_welcome_2/comment', { text: 'Guest note' });
    assert(cmt401.status === 401, `Expected 401 on guest comment, got ${cmt401.status}`);
    const prof401 = await request('PUT', '/api/auth/profile', { name: 'X' });
    assert(prof401.status === 401, `Expected 401 on guest profile update, got ${prof401.status}`);
  });

  // 3. Persistent Likes, Bookmarks & Comments on Existing Seeded Post
  let createdCommentId = null;
  await test('3. Likes, bookmarks, and comments persist in database for seeded and user posts', async () => {
    // Like seeded article
    const likeRes = await request('POST', '/api/posts/post_welcome_2/like', {}, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(likeRes.status === 200 && likeRes.data.liked === true && likeRes.data.likes >= 1, 'Expected like persisted');

    // Toggle off and back on to ensure count never drops below 0 and toggles cleanly
    const unlikeRes = await request('POST', '/api/posts/post_welcome_2/like', {}, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(unlikeRes.status === 200 && unlikeRes.data.liked === false && unlikeRes.data.likes === 0, 'Expected unlike reset to 0');

    const relikeRes = await request('POST', '/api/posts/post_welcome_2/like', {}, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(relikeRes.status === 200 && relikeRes.data.liked === true && relikeRes.data.likes === 1, 'Expected relike = 1');

    // Bookmark seeded article
    const bmRes = await request('POST', '/api/posts/post_welcome_2/bookmark', {}, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(bmRes.status === 200 && bmRes.data.bookmarked === true, 'Expected bookmark persisted');

    // Verify savedOnly filter returns post_welcome_2 for User A
    const savedRes = await request('GET', '/api/posts?savedOnly=true', null, {
      Cookie: cookieHeader(userACookies)
    });
    assert(savedRes.status === 200 && savedRes.data.posts.some(p => p.id === 'post_welcome_2'), 'savedOnly must return bookmarked post');

    // Add comment
    const cmtRes = await request('POST', '/api/posts/post_welcome_2/comment', { text: 'Deeply resonant essay.' }, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(cmtRes.status === 201 && cmtRes.data.comment && cmtRes.data.comment.user_id === userAId, 'Comment must return saved comment with user_id');
    createdCommentId = cmtRes.data.comment.id;

    // User B cannot delete User A's comment (403)
    const delForbidden = await request('DELETE', `/api/posts/comments/${createdCommentId}`, null, {
      Cookie: cookieHeader(userBCookies),
      'X-CSRF-Token': userBCookies.readora_csrf
    });
    assert(delForbidden.status === 403, `Stranger deleting comment must return 403, got ${delForbidden.status}`);
  });

  // 4. Profile Editing (Display Name, Unique Username, Bio, Website) + Handle Uniqueness
  await test('4. Profile update validates handle uniqueness, updates posts/comments, and preserves existing data', async () => {
    // Duplicate handle check (try taking @nehaverma)
    const dupHandle = await request('PUT', '/api/auth/profile', {
      name: 'Kabir Sen',
      handle: 'nehaverma',
      bio: 'Essayist',
      website: 'https://kabir.example.com'
    }, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(dupHandle.status === 409, `Expected 409 for duplicate handle, got ${dupHandle.status}`);

    // Invalid website protocol check
    const badSite = await request('PUT', '/api/auth/profile', {
      name: 'Kabir Sen',
      handle: 'kabir_edited',
      bio: 'Essayist',
      website: 'javascript:alert(1)'
    }, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(badSite.status === 400, `Expected 400 for unsafe website URL, got ${badSite.status}`);

    // Valid profile update
    const okUpdate = await request('PUT', '/api/auth/profile', {
      name: 'Kabir S. Updated',
      handle: 'kabir_edited',
      bio: 'Essays on systems and craft.',
      website: 'kabirwrites.org'
    }, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(okUpdate.status === 200 && okUpdate.data.success, 'Expected 200 on valid profile update');
    assert(okUpdate.data.user.name === 'Kabir S. Updated', 'Updated name mismatch');
    assert(okUpdate.data.user.handle === '@kabir_edited', 'Updated handle mismatch');
    assert(okUpdate.data.user.website === 'https://kabirwrites.org', 'Website should normalize to https://');
    userACookies = mergeCookies(userACookies, okUpdate.headers['set-cookie']);

    // Verify public profile endpoint reflects new fields
    const profGet = await request('GET', '/api/posts/profile/@kabir_edited');
    assert(profGet.status === 200 && profGet.data.profile.website === 'https://kabirwrites.org', 'Public profile missing updated website');
  });

  // 5. Featured Creators Endpoint Returns Real Registered Users
  await test('5. Featured creators endpoint returns real DB users (excluding caller)', async () => {
    const fcRes = await request('GET', '/api/posts/featured-creators', null, {
      Cookie: cookieHeader(userACookies)
    });
    assert(fcRes.status === 200 && fcRes.data.success, 'Expected 200 from featured-creators');
    const handles = fcRes.data.creators.map(c => c.handle);
    assert(handles.includes('@nehaverma') && handles.includes('@harshbansal'), 'Must include real DB users');
    assert(!handles.includes('@kabir_edited'), 'Should exclude signed-in caller');
  });

  // 6. Data Survives Logout -> Login -> Server Restart
  await test('6. Likes, bookmarks, comments, and profile changes survive logout, login, and server restart', async () => {
    // Logout User A
    const outRes = await request('POST', '/api/auth/logout', {}, { Cookie: cookieHeader(userACookies) });
    userACookies = mergeCookies(userACookies, outRes.headers['set-cookie']);
    assert(!userACookies.token, 'Token cookie should clear on logout');

    // Restart HTTP server against same SQLite DB
    await new Promise(resolve => {
      if (typeof serverInstance.closeAllConnections === 'function') serverInstance.closeAllConnections();
      serverInstance.close(resolve);
    });
    await new Promise(resolve => {
      serverInstance = buildApp().listen(TEST_PORT, resolve);
    });

    // Log User A back in
    const relogin = await request('POST', '/api/auth/login', {
      identifier: '@kabir_edited',
      password: 'Password123!'
    });
    assert(relogin.status === 200 && relogin.data.success, 'Relogin by updated handle failed');
    userACookies = mergeCookies({}, relogin.headers['set-cookie']);

    // Verify post_welcome_2 still has User A's like, bookmark, and comment (with updated author name!)
    const singleRes = await request('GET', '/api/posts/single/post_welcome_2', null, {
      Cookie: cookieHeader(userACookies)
    });
    assert(singleRes.status === 200 && singleRes.data.post, 'Expected post_welcome_2');
    assert(singleRes.data.post.likedByUser === true && singleRes.data.post.likes >= 1, 'Like did not survive logout/restart');
    assert(singleRes.data.post.bookmarkedByUser === true, 'Bookmark did not survive logout/restart');
    const cmt = singleRes.data.post.comments.find(c => c.id === createdCommentId);
    assert(cmt && cmt.author === 'Kabir S. Updated', 'Comment did not survive or sync updated author name');

    // User A deletes own comment and verifies removal persists
    const delOk = await request('DELETE', `/api/posts/comments/${createdCommentId}`, null, {
      Cookie: cookieHeader(userACookies),
      'X-CSRF-Token': userACookies.readora_csrf
    });
    assert(delOk.status === 200 && delOk.data.success, 'Author should delete own comment');

    const afterDel = await request('GET', '/api/posts/single/post_welcome_2', null, {
      Cookie: cookieHeader(userACookies)
    });
    assert(!afterDel.data.post.comments.some(c => c.id === createdCommentId), 'Deleted comment still present');
  });

  // 7. PostgreSQL Dialect & Date Handling Verification (Simulated db.isPostgres = true)
  await test('7. PostgreSQL query branches and JS Date timestamp handling execute without SQLite syntax', async () => {
    const { db } = require('../db/database');
    const capturedSql = [];
    const origIsPg = db.isPostgres;
    const origGet = db.getAsync;
    const origAll = db.allAsync;
    const origRun = db.runAsync;

    try {
      db.isPostgres = true;
      db.getAsync = async (sql) => {
        capturedSql.push(sql);
        if (/SELECT \* FROM posts WHERE id = \?/i.test(sql)) {
          return { id: 'p1', author_id: userAId, type: 'article', title: 'PG Test', content: 'Body', likes_count: 1, bookmarks_count: 0, created_at: new Date() };
        }
        if (/SELECT \* FROM users WHERE id = \?/i.test(sql)) {
          return { id: userAId, name: 'Kabir', handle: '@kabir_edited', bio: '', website: '', avatar: 'KS', preferences_json: null };
        }
        return { count: '2', totalArticles: '1', totalThoughts: '0', totalLikes: '3', totalViews: '4', totalComments: '1', followersCount: '2', followingCount: '1', likes_count: 1, bookmarks_count: 0 };
      };
      db.allAsync = async (sql) => {
        capturedSql.push(sql);
        if (/FROM notifications/i.test(sql)) {
          return [{ id: 'n1', actor_id: userAId, actor_name: 'Kabir', actor_handle: '@kabir', actor_avatar: 'KS', type: 'like', message: 'Liked', is_read: 0, read_at: null, created_at: new Date() }];
        }
        return [];
      };
      db.runAsync = async (sql) => {
        capturedSql.push(sql);
        return { changes: 1, rowCount: 1 };
      };

      const notifPg = await request('GET', '/api/notifications', null, { Cookie: cookieHeader(userACookies) });
      assert(notifPg.status === 200 && notifPg.data.notifications.today.length === 1, 'Notifications must group PG Date timestamps into today');

      const dashPg = await request('GET', '/api/posts/dashboard', null, { Cookie: cookieHeader(userACookies) });
      assert(dashPg.status === 200 && dashPg.data.overview.totalLikes === 3 && typeof dashPg.data.overview.totalLikes === 'number', 'Dashboard must cast PG string counts to numbers');

      const likePg = await request('POST', '/api/posts/p1/like', {}, {
        Cookie: cookieHeader(userACookies),
        'X-CSRF-Token': userACookies.readora_csrf
      });
      assert(likePg.status === 200, 'Like toggle failed under simulated PG mode');

      for (const s of capturedSql) {
        assert(!/datetime\(|last_insert_rowid|MAX\(/i.test(s), `SQLite-only SQL emitted in PG mode: ${s}`);
      }
    } finally {
      db.isPostgres = origIsPg;
      db.getAsync = origGet;
      db.allAsync = origAll;
      db.runAsync = origRun;
    }
  });

  if (serverInstance) serverInstance.close();
  cleanTestDb();

  console.log('\n------------------------------------------------------');
  console.log(`Phase 1 Suite Results: ${passed} passed, ${failed} failed`);
  console.log('------------------------------------------------------\n');

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal suite error:', err);
  if (serverInstance) serverInstance.close();
  process.exit(1);
});
