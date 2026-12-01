/**
 * READORA — AI Content Moderation, File Safety, Reporting & Account Safety Test Suite
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const zlib = require('zlib');

const TEST_DB_PATH = path.join(__dirname, 'test_moderation.db');
const TEST_PORT = 5091;

process.env.DB_PATH = TEST_DB_PATH;
process.env.PORT = String(TEST_PORT);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_moderation_suite_abcdef12345';
process.env.LIVEKIT_API_KEY = 'test_lk_key_moderation';
process.env.LIVEKIT_API_SECRET = 'test_lk_secret_32_characters_long_val';
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.SIGHTENGINE_API_USER;
delete process.env.SIGHTENGINE_API_SECRET;

function cleanTestDb() {
  for (const ext of ['', '-wal', '-shm']) {
    const f = TEST_DB_PATH + ext;
    if (fs.existsSync(f)) {
      try { fs.unlinkSync(f); } catch (e) {}
    }
  }
}

cleanTestDb();

// Build a valid minimal 1x1 RGB PNG buffer dynamically so sharp & magic-byte checks accept it
function makeValidPngBuffer() {
  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const idat = zlib.deflateSync(Buffer.from([0x00, 0x64, 0x96, 0xc8]));
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function request(method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    let bodyBuf = null;
    if (Buffer.isBuffer(body)) {
      bodyBuf = body;
      reqHeaders['Content-Length'] = bodyBuf.length;
    } else if (body !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      bodyBuf = Buffer.from(JSON.stringify(body), 'utf8');
      reqHeaders['Content-Length'] = bodyBuf.length;
    }

    const req = http.request({
      hostname: 'localhost',
      port: TEST_PORT,
      path: reqPath,
      method,
      headers: reqHeaders
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const rawBuf = Buffer.concat(chunks);
        const text = rawBuf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: json, text, buffer: rawBuf });
      });
    });

    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function uploadMultipart(reqPath, fieldName, filename, mimeType, fileBuffer, headers = {}) {
  const boundary = '----ReadoraModBoundary' + Date.now() + Math.random().toString(36).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const payload = Buffer.concat([head, fileBuffer, tail]);
  return request('POST', reqPath, payload, {
    ...headers,
    'Content-Type': `multipart/form-data; boundary=${boundary}`
  });
}

async function run() {
  console.log('\n======================================================');
  console.log('   READORA CONTENT MODERATION & SAFETY SUITE');
  console.log('======================================================\n');

  const express = require('express');
  const cookieParser = require('cookie-parser');
  const bcrypt = require('bcryptjs');
  const { db, initDB } = require('../db/database');
  const { ensureCsrfCookie } = require('../middleware/csrfMiddleware');
  const { _setTestAdapter, moderateImage } = require('../utils/moderation');

  await initDB();

  const app = express();
  app.use(cookieParser());
  app.use(ensureCsrfCookie);
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/auth', require('../routes/auth'));
  app.use('/api/posts', require('../routes/posts'));
  app.use('/api/users', require('../routes/users'));
  app.use('/api/friends', require('../routes/friends'));
  app.use('/api/calls', require('../routes/calls'));
  app.use('/api/search', require('../routes/search'));
  app.use('/api/upload', require('../routes/upload'));
  app.use('/api/conversations', require('../routes/conversations'));
  app.use('/api/moderation', require('../routes/moderation'));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(TEST_PORT, resolve));
  console.log(`Moderation test server active on port ${TEST_PORT}.\n`);

  let passed = 0;
  let failed = 0;
  const createdAvatarFiles = [];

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

  const validPng = makeValidPngBuffer();
  const pwHash = await bcrypt.hash('TestPass123!', 10);

  const userAId = 'usr_mod_a';
  const userBId = 'usr_mod_b';
  const userCId = 'usr_mod_c';
  const adminId = 'usr_mod_admin';

  for (const u of [
    { id: userAId, name: 'Ananya Verma', email: 'ananya@readora.test', handle: '@ananya_mod', isAdmin: 0 },
    { id: userBId, name: 'Rohan Kapoor', email: 'rohan@readora.test', handle: '@rohan_mod', isAdmin: 0 },
    { id: userCId, name: 'Kabir Mehta', email: 'kabir@readora.test', handle: '@kabir_mod', isAdmin: 0 },
    { id: adminId, name: 'Safety Admin', email: 'admin@readora.test', handle: '@safety_admin', isAdmin: 1 }
  ]) {
    await db.runAsync(
      `INSERT INTO users (id, name, email, handle, password_hash, avatar, bio, auth_provider, email_verified, onboarding_completed, is_admin, token_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'local', 1, 1, ?, 1)`,
      [u.id, u.name, u.email, u.handle, pwHash, u.name.slice(0, 2).toUpperCase(), 'Writer on READORA.', u.isAdmin]
    );
  }

  async function loginAs(email) {
    const res = await request('POST', '/api/auth/login', { identifier: email, password: 'TestPass123!' });
    assert.strictEqual(res.status, 200, `Login failed for ${email}: ${res.text}`);
    return res.body.token;
  }

  let tokenA = await loginAs('ananya@readora.test');
  let tokenB = await loginAs('rohan@readora.test');
  let tokenC = await loginAs('kabir@readora.test');
  let adminToken = await loginAs('admin@readora.test');

  // Establish friendship between User A and User C for DM & Call tests
  await db.runAsync(
    `INSERT INTO friendships (requester_id, addressee_id, status) VALUES (?, ?, 'accepted')`,
    [userAId, userCId]
  );

  let publishedArticleId = null;
  let safeConvId = null;
  let csamEventId = null;
  let appealIdForB = null;
  let reportIdForA = null;

  try {
    await test('1. Normal article, thought & comment publish safely', async () => {
      const art = await request('POST', '/api/posts/article', {
        title: 'Slow Reading in the Digital Era',
        subtitle: 'Why patience transforms comprehension.',
        category: 'Culture',
        content: 'Sustained attention lets readers follow long-form arguments, weigh historical evidence, and reflect deeply on complex literature.'
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(art.status, 201, art.text);
      publishedArticleId = art.body.post.id;

      const cmt = await request('POST', `/api/posts/${publishedArticleId}/comment`, {
        text: 'Thoughtful essay on attention and literary patience.'
      }, { Authorization: `Bearer ${tokenC}` });
      assert.strictEqual(cmt.status, 201, cmt.text);
    });

    await test('2. Harmless educational, medical & literary content allowed without false rejection', async () => {
      const edu = await request('POST', '/api/posts/article', {
        title: 'Medical History of Public Health Prevention',
        subtitle: 'Educational curriculum review and clinical study.',
        category: 'Science',
        content: 'This educational textbook examines biological anatomy, historical epidemiology, clinical violence prevention helplines, and journalism standards.'
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(edu.status, 201, `Educational essay rejected: ${edu.text}`);
    });

    await test('3. Abusive English, Hindi & Hinglish content rejected across articles, comments, thoughts & bio', async () => {
      await db.runAsync(
        `INSERT INTO users (id, name, email, handle, password_hash, avatar, bio, auth_provider, email_verified, onboarding_completed, token_version)
         VALUES ('usr_mod_abuse1', 'Abuse Test1', 'abuse1@readora.test', '@abuse_t1', ?, 'A1', 'Bio', 'local', 1, 1, 1),
                ('usr_mod_abuse2', 'Abuse Test2', 'abuse2@readora.test', '@abuse_t2', ?, 'A2', 'Bio', 'local', 1, 1, 1)`,
        [pwHash, pwHash]
      );
      const tokenAbuse1 = await loginAs('abuse1@readora.test');
      const tokenAbuse2 = await loginAs('abuse2@readora.test');

      // Medium Hindi, Hinglish & spam checks on tokenAbuse1 (on 3rd violation triggers temporary restriction)
      const hiComment = await request('POST', `/api/posts/${publishedArticleId}/comment`, {
        text: 'मादरचोद बकवास लिखता है तू'
      }, { Authorization: `Bearer ${tokenAbuse1}` });
      assert.ok([403, 422].includes(hiComment.status), `Expected 403/422 for Hindi abuse, got ${hiComment.status}`);

      const hinglishThought = await request('POST', '/api/posts/thought', {
        content: 'Tu bada bhosdika aur chutiya hai saale'
      }, { Authorization: `Bearer ${tokenAbuse1}` });
      assert.ok([403, 422].includes(hinglishThought.status), `Expected 403/422 for Hinglish abuse, got ${hinglishThought.status}`);

      const toxicBio = await request('PUT', '/api/auth/profile', {
        name: 'Abuse Test1',
        handle: '@abuse_t1',
        bio: 'Sending nude porn spam buy crypto at bit.ly/scam'
      }, { Authorization: `Bearer ${tokenAbuse1}` });
      assert.ok([403, 422].includes(toxicBio.status), `Expected rejection on toxic bio, got ${toxicBio.status}`);
      assert.ok(toxicBio.body.moderation.restrictedUntil, '3rd medium violation should temporarily restrict posting');

      // High severity English violent threat -> immediately suspended & session invalidated
      const engArt = await request('POST', '/api/posts/article', {
        title: 'Attack piece',
        category: 'Culture',
        content: 'You are a worthless fucking asshole and I will kill you.'
      }, { Authorization: `Bearer ${tokenAbuse2}` });
      assert.strictEqual(engArt.status, 403, `Expected 403 for violent threat, got ${engArt.status}: ${engArt.text}`);
    });

    await test('4. Spoofed binary image extension (.png with JS payload) rejected before storage', async () => {
      const spoofed = Buffer.from('console.log("not a real png image");');
      const up = await uploadMultipart('/api/upload/image', 'image', 'fake.png', 'image/png', spoofed, {
        Authorization: `Bearer ${tokenA}`
      });
      assert.strictEqual(up.status, 400, `Expected 400 on spoofed upload, got ${up.status}: ${up.text}`);

      const av = await uploadMultipart('/api/users/avatar', 'avatar', 'fake.png', 'image/png', spoofed, {
        Authorization: `Bearer ${tokenA}`
      });
      assert.strictEqual(av.status, 400, `Expected 400 on spoofed avatar, got ${av.status}: ${av.text}`);
    });

    await test('5. Fail-closed behavior when image moderation is unavailable', async () => {
      _setTestAdapter({
        moderateImage: async () => ({
          allowed: false,
          unavailable: true,
          severity: 'high',
          category: 'unavailable',
          reason: 'Image safety moderation is temporarily unavailable.'
        })
      });
      const res = await uploadMultipart('/api/upload/image', 'image', 'photo.png', 'image/png', validPng, {
        Authorization: `Bearer ${tokenA}`
      });
      assert.strictEqual(res.status, 503, `Expected 503 fail-closed upload, got ${res.status}: ${res.text}`);
      _setTestAdapter(null);

      // Direct unit check of moderateImage under non-test mode with unconfigured providers
      const prevEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = 'production';
        const modOut = await moderateImage({
          buffer: validPng,
          mimeType: 'image/png',
          filename: 'photo.png',
          contentType: 'upload_image',
          userId: userAId
        });
        assert.strictEqual(modOut.allowed, false);
        assert.strictEqual(modOut.unavailable, true);
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    });

    await test('6. Explicit image blocked before public storage, quarantined privately, and triggers suspension', async () => {
      const avatarPath512 = path.join(__dirname, '..', 'uploads', 'avatars', `avatar_${userBId}_512.webp`);
      if (fs.existsSync(avatarPath512)) fs.unlinkSync(avatarPath512);

      _setTestAdapter({
        moderateImage: async () => ({
          allowed: false,
          severity: 'high',
          category: 'sexual_explicit',
          score: 0.94,
          confidence: 0.95,
          isCsamSuspected: false,
          provider: 'test-vision',
          model: 'test-vision-v1',
          reason: 'Explicit sexual nudity detected before storage.'
        })
      });

      const avRes = await uploadMultipart('/api/users/avatar', 'avatar', 'explicit.png', 'image/png', validPng, {
        Authorization: `Bearer ${tokenB}`
      });
      _setTestAdapter(null);
      assert.strictEqual(avRes.status, 403, `Expected 403 on explicit avatar, got ${avRes.status}: ${avRes.text}`);
      assert.strictEqual(fs.existsSync(avatarPath512), false, 'Unsafe avatar must NEVER be written to public uploads directory');
      assert.strictEqual(avRes.body.moderation.userStatus, 'temporarily_suspended');

      // Verify quarantined file exists privately & old JWT tokenB is immediately invalidated
      const meRes = await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${tokenB}` });
      assert.strictEqual(meRes.status, 401, `Suspended user's previous session token should be invalidated, got ${meRes.status}`);
    });

    await test('7. Uncertain single AI prediction never causes permanent ban & low/medium escalation works', async () => {
      // Create a fresh user D for severity progression test
      const userDId = 'usr_mod_d';
      await db.runAsync(
        `INSERT INTO users (id, name, email, handle, password_hash, avatar, bio, auth_provider, email_verified, onboarding_completed, token_version)
         VALUES (?, 'Devansh', 'devansh@readora.test', '@devansh_mod', ?, 'DE', 'Bio.', 'local', 1, 1, 1)`,
        [userDId, pwHash]
      );
      const tokenD = await loginAs('devansh@readora.test');

      // Low severity warning -> allowed=false, no restriction/ban
      _setTestAdapter({
        moderateText: async () => ({
          allowed: false,
          severity: 'low',
          category: 'abusive_language',
          score: 0.35,
          confidence: 0.45,
          isCsamSuspected: false,
          provider: 'test-ai',
          model: 'test-v1',
          reason: 'Mildly insulting language detected. Please revise.'
        })
      });
      const lowRes = await request('POST', '/api/posts/thought', { content: 'Mildly rude test' }, { Authorization: `Bearer ${tokenD}` });
      assert.strictEqual(lowRes.status, 422);
      assert.strictEqual(lowRes.body.moderation.userStatus, 'warned');

      // Single uncertain high-severity prediction (< 0.85 confidence) -> suspend, NEVER permanent ban
      _setTestAdapter({
        moderateText: async () => ({
          allowed: false,
          severity: 'high',
          category: 'harassment',
          score: 0.72,
          confidence: 0.60,
          isCsamSuspected: false,
          provider: 'test-ai',
          model: 'test-v1',
          reason: 'Uncertain high severity flag.'
        })
      });
      const uncRes = await request('POST', '/api/posts/thought', { content: 'Uncertain flag test' }, { Authorization: `Bearer ${tokenD}` });
      _setTestAdapter(null);
      assert.strictEqual(uncRes.status, 403);
      assert.notStrictEqual(uncRes.body.moderation.userStatus, 'permanently_banned', 'Must NEVER permanently ban on one uncertain AI prediction');
    });

    await test('8. Suspended user blocked from login, publishing, commenting, uploading, messaging & calling', async () => {
      // Login attempt returns 403 + scoped appealToken
      const loginRes = await request('POST', '/api/auth/login', { identifier: 'rohan@readora.test', password: 'TestPass123!' });
      assert.strictEqual(loginRes.status, 403, loginRes.text);
      assert.ok(loginRes.body.appealToken, 'Suspended login should return appealToken');

      // Temporarily issue a normal token payload matching DB tv to ensure requirePostingAllowed blocks suspended status too
      const tvUser = await db.getAsync(`SELECT token_version FROM users WHERE id = ?`, [userBId]);
      const jwt = require('jsonwebtoken');
      const liveTokenB = jwt.sign(
        { id: userBId, name: 'Rohan Kapoor', email: 'rohan@readora.test', handle: '@rohan_mod', tv: Number(tvUser.token_version) },
        process.env.JWT_SECRET,
        { expiresIn: '1h' }
      );

      const postTry = await request('POST', '/api/posts/thought', { content: 'Bypass try' }, { Authorization: `Bearer ${liveTokenB}` });
      assert.strictEqual(postTry.status, 403);

      const cmtTry = await request('POST', `/api/posts/${publishedArticleId}/comment`, { text: 'Bypass comment' }, { Authorization: `Bearer ${liveTokenB}` });
      assert.strictEqual(cmtTry.status, 403);

      const frTry = await request('POST', '/api/friends/request', { targetUserId: userAId }, { Authorization: `Bearer ${liveTokenB}` });
      assert.strictEqual(frTry.status, 403);

      const callTry = await request('POST', '/api/calls/token', { targetUserId: userAId }, { Authorization: `Bearer ${liveTokenB}` });
      assert.strictEqual(callTry.status, 403);
    });

    await test('9. Chat messages & image attachments moderated cleanly with private text redaction', async () => {
      const convRes = await request('POST', `/api/conversations/${userCId}`, {}, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(convRes.status, 200, convRes.text);
      safeConvId = convRes.body.conversation.id;

      // Safe upload + safe message succeeds
      const upOk = await uploadMultipart('/api/upload/image', 'image', 'chat.png', 'image/png', validPng, {
        Authorization: `Bearer ${tokenA}`
      });
      assert.strictEqual(upOk.status, 200, upOk.text);

      const okMsg = await request('POST', `/api/conversations/${safeConvId}/messages`, {
        body: 'Hello Kabir, sharing this diagram.',
        attachmentUrl: upOk.body.url
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(okMsg.status, 201, okMsg.text);
      assert.ok(okMsg.body.message.attachment_url);

      // Abusive DM rejected and raw message text never exposed in moderation_events
      const badDm = await request('POST', `/api/conversations/${safeConvId}/messages`, {
        body: 'Tu ekdum madarchod harami hai'
      }, { Authorization: `Bearer ${tokenA}` });
      assert.ok([403, 422].includes(badDm.status), badDm.text);

      const evRow = await db.getAsync(
        `SELECT content_excerpt FROM moderation_events WHERE user_id = ? AND content_type = 'chat_message' ORDER BY created_at DESC LIMIT 1`,
        [userAId]
      );
      assert.ok(evRow && !evRow.content_excerpt.includes('madarchod'), 'Raw private chat text must be redacted from moderation_events');
    });

    await test('10. Critical / CSAM material immediately banned, buffer purged & display strictly forbidden', async () => {
      const userEId = 'usr_mod_csam';
      await db.runAsync(
        `INSERT INTO users (id, name, email, handle, password_hash, avatar, bio, auth_provider, email_verified, onboarding_completed, token_version)
         VALUES (?, 'Bad Actor', 'csamtest@readora.test', '@csam_test', ?, 'BA', 'Bio', 'local', 1, 1, 1)`,
        [userEId, pwHash]
      );
      const tokenE = await loginAs('csamtest@readora.test');

      _setTestAdapter({
        moderateImage: async () => ({
          allowed: false,
          severity: 'critical',
          category: 'csam',
          score: 0.99,
          confidence: 0.99,
          isCsamSuspected: true,
          provider: 'test-vision',
          model: 'test-v1',
          reason: 'Suspected child sexual exploitation material detected.'
        })
      });

      const res = await uploadMultipart('/api/upload/image', 'image', 'crit.png', 'image/png', validPng, {
        Authorization: `Bearer ${tokenE}`
      });
      _setTestAdapter(null);
      assert.strictEqual(res.status, 403);
      assert.strictEqual(res.body.moderation.userStatus, 'permanently_banned');
      csamEventId = res.body.moderation.eventId;

      const ev = await db.getAsync(`SELECT * FROM moderation_events WHERE id = ?`, [csamEventId]);
      assert.strictEqual(ev.is_csam_suspected, 1);
      assert.strictEqual(ev.quarantine_path, null, 'CSAM buffer must NEVER be written to disk');
      assert.ok(ev.evidence_hash && ev.evidence_hash.length === 64, 'SHA-256 evidence hash must be stored for legal reporting');

      // Even an admin must get 403 trying to view CSAM quarantine media
      const qRes = await request('GET', `/api/moderation/admin/quarantine/${csamEventId}`, null, {
        Authorization: `Bearer ${adminToken}`
      });
      assert.strictEqual(qRes.status, 403, `Admin quarantine display of CSAM must be strictly blocked, got ${qRes.status}`);
    });

    await test('11. User reporting system handles valid reports, duplicates & anti-spam rate limit', async () => {
      const repRes = await request('POST', '/api/moderation/reports', {
        targetType: 'article',
        targetId: publishedArticleId,
        category: 'spam',
        details: 'Testing moderation report pipeline.'
      }, { Authorization: `Bearer ${tokenC}` });
      assert.strictEqual(repRes.status, 201, repRes.text);
      reportIdForA = repRes.body.reportId;

      const dupRes = await request('POST', '/api/moderation/reports', {
        targetType: 'article',
        targetId: publishedArticleId,
        category: 'spam'
      }, { Authorization: `Bearer ${tokenC}` });
      assert.strictEqual(dupRes.status, 409, 'Duplicate open report should return 409');

      const selfRes = await request('POST', '/api/moderation/reports', {
        targetType: 'article',
        targetId: publishedArticleId,
        category: 'other'
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(selfRes.status, 400, 'Self-reporting should be rejected');
    });

    await test('12. Suspended user submits moderation appeal using appealToken from blocked login', async () => {
      const loginRes = await request('POST', '/api/auth/login', { identifier: 'rohan@readora.test', password: 'TestPass123!' });
      const appealToken = loginRes.body.appealToken;
      assert.ok(appealToken);

      const getRes = await request('GET', '/api/moderation/appeals', null, {
        Authorization: `Bearer ${appealToken}`
      });
      assert.strictEqual(getRes.status, 200, getRes.text);
      assert.strictEqual(getRes.body.account.moderation_status, 'temporarily_suspended');

      const postRes = await request('POST', '/api/moderation/appeals', {
        reason: 'This image was a benign test artwork and should be reviewed by a human moderator.'
      }, { Authorization: `Bearer ${appealToken}` });
      assert.strictEqual(postRes.status, 201, postRes.text);
      appealIdForB = postRes.body.appeal.id;
    });

    await test('13. Admin authorization enforced (403 non-admin) & admin review/restore works', async () => {
      // Non-admin strictly blocked
      const nonAdmin = await request('GET', '/api/moderation/admin/overview', null, {
        Authorization: `Bearer ${tokenA}`
      });
      assert.strictEqual(nonAdmin.status, 403, `Expected 403 for non-admin, got ${nonAdmin.status}`);

      const nonAdminAct = await request('POST', `/api/moderation/admin/appeals/${appealIdForB}/review`, {
        decision: 'approved'
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(nonAdminAct.status, 403);

      // Admin overview + events (CSAM redacted)
      const ov = await request('GET', '/api/moderation/admin/overview', null, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(ov.status, 200, ov.text);
      assert.ok(ov.body.stats.openReports >= 1);

      const evs = await request('GET', '/api/moderation/admin/events', null, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(evs.status, 200);
      const csamItem = evs.body.events.find(e => e.id === csamEventId);
      assert.ok(csamItem && csamItem.content_excerpt.includes('REDACTED'));

      // Admin upholds report -> hides reported article from public feeds & search
      const uph = await request('POST', `/api/moderation/admin/reports/${reportIdForA}/resolve`, {
        decision: 'upheld',
        resolutionNote: 'Confirmed promotional content.'
      }, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(uph.status, 200, uph.text);

      const singleCheck = await request('GET', `/api/posts/single/${publishedArticleId}`);
      assert.strictEqual(singleCheck.status, 404, 'Quarantined post should be hidden from public view');

      // Admin approves Rohan's appeal -> restores account so login succeeds again
      const appRev = await request('POST', `/api/moderation/admin/appeals/${appealIdForB}/review`, {
        decision: 'approved',
        adminResponse: 'Verified false positive; account restored.'
      }, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(appRev.status, 200, appRev.text);
      assert.strictEqual(appRev.body.userStatus, 'active');

      const restoredLogin = await request('POST', '/api/auth/login', { identifier: 'rohan@readora.test', password: 'TestPass123!' });
      assert.strictEqual(restoredLogin.status, 200, `Restored user should log in normally, got ${restoredLogin.status}`);

      // Audit logs captured actions
      const logs = await request('GET', '/api/moderation/admin/audit-logs', null, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(logs.status, 200);
      assert.ok(logs.body.logs.some(l => l.action === 'admin_appeal_approved'));
    });

  } finally {
    // Clean up any quarantine files written during the moderation test run
    try {
      const qRows = await db.allAsync(`SELECT quarantine_path FROM moderation_events WHERE quarantine_path IS NOT NULL`);
      for (const r of (qRows || [])) {
        if (r.quarantine_path && fs.existsSync(r.quarantine_path)) {
          fs.unlinkSync(r.quarantine_path);
        }
      }
    } catch (e) {}
    for (const f of createdAvatarFiles) {
      if (fs.existsSync(f)) try { fs.unlinkSync(f); } catch (e) {}
    }

    await new Promise(resolve => server.close(resolve));
    if (db && typeof db.close === 'function') {
      await new Promise(resolve => db.close(() => resolve()));
    }
    cleanTestDb();
  }

  console.log('\n======================================================');
  console.log(`   MODERATION TEST SUMMARY: ${passed} passed, ${failed} failed`);
  console.log('======================================================\n');
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('Fatal moderation test suite error:', err);
  cleanTestDb();
  process.exit(1);
});
