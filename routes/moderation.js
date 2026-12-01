/**
 * READORA — Content Moderation, User Reporting, Appeals & Admin Review Routes
 */

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { db } = require('../db/database');
const {
  authMiddleware,
  requirePostingAllowed,
  adminMiddleware,
  appealAuthMiddleware
} = require('../middleware/authMiddleware');
const { getModerationStatusConfig, logAudit } = require('../utils/moderation');

const QUARANTINE_DIR = path.resolve(path.join(__dirname, '..', 'private_quarantine'));
const VALID_REPORT_CATEGORIES = [
  'abusive_language',
  'sexual_content',
  'harassment',
  'hate_speech',
  'spam',
  'violence',
  'other'
];
const VALID_REPORT_TYPES = [
  'article',
  'thought',
  'image_post',
  'post',
  'comment',
  'profile',
  'message',
  'image'
];

// Anti-abuse rate limiter for user reports: max 15 reports/hour per user
const reportTimestamps = new Map();
function checkReportRateLimit(userId) {
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  const list = (reportTimestamps.get(userId) || []).filter(ts => now - ts < windowMs);
  if (list.length >= 15) return false;
  list.push(now);
  reportTimestamps.set(userId, list);
  return true;
}

// Helper: apply an administrative moderation action to a user safely
async function applyUserModerationAction({
  targetUserId,
  action,
  reason,
  durationHours,
  adminId
}) {
  const user = await db.getAsync(
    `SELECT id, moderation_status FROM users WHERE id = ?`,
    [targetUserId]
  );
  if (!user) return null;

  const prevStatus = user.moderation_status || 'active';
  const cleanReason = String(reason || '').trim() || `Administrative moderation action: ${action}`;

  if (action === 'warn') {
    await db.runAsync(
      `UPDATE users SET moderation_status = 'warned', suspension_reason = ? WHERE id = ?`,
      [cleanReason, targetUserId]
    );
    await db.runAsync(
      `INSERT INTO suspension_history (id, user_id, previous_status, new_status, severity, reason, duration_minutes, suspended_until, acted_by)
       VALUES (?, ?, ?, 'warned', 'medium', ?, NULL, NULL, ?)`,
      [`susp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, targetUserId, prevStatus, cleanReason, adminId]
    );
    return 'warned';
  }

  if (action === 'suspend') {
    const hours = Math.max(1, Math.min(24 * 30, Number(durationHours) || 72));
    const untilIso = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
    await db.runAsync(
      `UPDATE users SET moderation_status = 'temporarily_suspended', suspension_reason = ?, suspended_until = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?`,
      [cleanReason, untilIso, targetUserId]
    );
    await db.runAsync(
      `INSERT INTO suspension_history (id, user_id, previous_status, new_status, severity, reason, duration_minutes, suspended_until, acted_by)
       VALUES (?, ?, ?, 'temporarily_suspended', 'high', ?, ?, ?, ?)`,
      [`susp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, targetUserId, prevStatus, cleanReason, hours * 60, untilIso, adminId]
    );
    return 'temporarily_suspended';
  }

  if (action === 'ban') {
    await db.runAsync(
      `UPDATE users SET moderation_status = 'permanently_banned', suspension_reason = ?, suspended_until = NULL, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?`,
      [cleanReason, targetUserId]
    );
    await db.runAsync(
      `INSERT INTO suspension_history (id, user_id, previous_status, new_status, severity, reason, duration_minutes, suspended_until, acted_by)
       VALUES (?, ?, ?, 'permanently_banned', 'critical', ?, NULL, NULL, ?)`,
      [`susp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, targetUserId, prevStatus, cleanReason, adminId]
    );
    return 'permanently_banned';
  }

  if (action === 'restore') {
    await db.runAsync(
      `UPDATE users SET moderation_status = 'active', suspension_reason = NULL, suspended_until = NULL, restricted_until = NULL WHERE id = ?`,
      [targetUserId]
    );
    await db.runAsync(
      `INSERT INTO suspension_history (id, user_id, previous_status, new_status, severity, reason, duration_minutes, suspended_until, acted_by)
       VALUES (?, ?, ?, 'active', 'resolved', ?, NULL, NULL, ?)`,
      [`susp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, targetUserId, prevStatus, cleanReason, adminId]
    );
    return 'active';
  }

  return prevStatus;
}

// --------------------------------------------------------------------------
// Public/Authenticated Provider Capability Status (no secrets exposed)
// --------------------------------------------------------------------------
router.get('/status', (req, res) => {
  res.json({
    success: true,
    moderation: getModerationStatusConfig()
  });
});

// --------------------------------------------------------------------------
// User Reporting System (Private, rate-limited, deduplicated)
// --------------------------------------------------------------------------
router.post('/reports', authMiddleware, requirePostingAllowed, async (req, res) => {
  try {
    const reporterId = req.user.id;
    const targetType = String(req.body.targetType || '').trim().toLowerCase();
    const targetId = String(req.body.targetId || '').trim();
    const category = String(req.body.category || '').trim().toLowerCase();
    const details = req.body.details ? String(req.body.details).trim().slice(0, 1000) : '';

    if (!VALID_REPORT_TYPES.includes(targetType)) {
      return res.status(400).json({ success: false, message: 'Invalid report content type.' });
    }
    if (!targetId) {
      return res.status(400).json({ success: false, message: 'Target content ID is required.' });
    }
    if (!VALID_REPORT_CATEGORIES.includes(category)) {
      return res.status(400).json({ success: false, message: 'Invalid report category.' });
    }
    if (!checkReportRateLimit(reporterId)) {
      return res.status(429).json({
        success: false,
        message: 'Too many reports submitted recently. Please wait before submitting another report.'
      });
    }

    let targetUserId = null;
    if (['article', 'thought', 'image_post', 'post', 'image'].includes(targetType)) {
      const post = await db.getAsync(`SELECT id, author_id FROM posts WHERE id = ?`, [targetId]);
      if (post) {
        targetUserId = post.author_id;
      } else if (targetType !== 'image') {
        return res.status(404).json({ success: false, message: 'Reported content could not be found.' });
      }
    } else if (targetType === 'comment') {
      const comment = await db.getAsync(`SELECT id, user_id FROM comments WHERE id = ?`, [targetId]);
      if (!comment) {
        return res.status(404).json({ success: false, message: 'Reported comment could not be found.' });
      }
      targetUserId = comment.user_id;
    } else if (targetType === 'profile') {
      const handleCandidate = targetId.startsWith('@') ? targetId.toLowerCase() : `@${targetId.toLowerCase()}`;
      const profile = await db.getAsync(
        `SELECT id FROM users WHERE id = ? OR LOWER(handle) = ?`,
        [targetId, handleCandidate]
      );
      if (!profile) {
        return res.status(404).json({ success: false, message: 'Reported profile could not be found.' });
      }
      targetUserId = profile.id;
    } else if (targetType === 'message') {
      const msg = await db.getAsync(
        `SELECT m.id, m.sender_id, c.user_low_id, c.user_high_id
         FROM messages m
         JOIN conversations c ON m.conversation_id = c.id
         WHERE m.id = ?`,
        [targetId]
      );
      if (!msg || (msg.user_low_id !== reporterId && msg.user_high_id !== reporterId)) {
        return res.status(404).json({ success: false, message: 'Reported message could not be found.' });
      }
      targetUserId = msg.sender_id;
    }

    if (targetUserId && targetUserId === reporterId) {
      return res.status(400).json({ success: false, message: 'You cannot report your own content.' });
    }

    const existingOpen = await db.getAsync(
      `SELECT id FROM content_reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status = 'open'`,
      [reporterId, targetType, targetId]
    );
    if (existingOpen) {
      return res.status(409).json({
        success: false,
        message: 'You have already reported this content and it is currently under review.'
      });
    }

    const reportId = `rep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    await db.runAsync(
      `INSERT INTO content_reports (id, reporter_id, target_type, target_id, target_user_id, category, details, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open')`,
      [reportId, reporterId, targetType, targetId, targetUserId, category, details]
    );

    await logAudit({
      actorId: reporterId,
      actorRole: 'user',
      action: 'report_submitted',
      targetUserId,
      targetType,
      targetId,
      details: { reportId, category }
    });

    res.status(201).json({
      success: true,
      message: 'Thank you. Your report has been privately queued for safety review.',
      reportId
    });
  } catch (error) {
    console.error('Submit report error:', error);
    res.status(500).json({ success: false, message: 'Failed to submit report.' });
  }
});

// --------------------------------------------------------------------------
// User Appeals (Accessible to active, warned, suspended, or banned users via appealToken)
// --------------------------------------------------------------------------
router.get('/appeals', appealAuthMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const user = await db.getAsync(
      `SELECT id, name, handle, moderation_status, suspension_reason, suspended_until, restricted_until, violation_count
       FROM users WHERE id = ?`,
      [userId]
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    const appeals = await db.allAsync(
      `SELECT id, event_id, reason, status, admin_response, created_at, reviewed_at
       FROM moderation_appeals WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
      [userId]
    );

    const recentEvents = await db.allAsync(
      `SELECT id, content_type, category, severity, action_taken, status, reason, created_at
       FROM moderation_events WHERE user_id = ? AND is_csam_suspected = 0 ORDER BY created_at DESC LIMIT 10`,
      [userId]
    );

    res.json({
      success: true,
      account: {
        id: user.id,
        name: user.name,
        handle: user.handle,
        moderation_status: user.moderation_status || 'active',
        suspension_reason: user.suspension_reason || null,
        suspended_until: user.suspended_until || null,
        restricted_until: user.restricted_until || null,
        violation_count: Number(user.violation_count || 0)
      },
      appeals,
      recentEvents
    });
  } catch (error) {
    console.error('Fetch appeals error:', error);
    res.status(500).json({ success: false, message: 'Failed to load appeal status.' });
  }
});

router.post('/appeals', appealAuthMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const reason = String(req.body.reason || '').trim();
    const eventId = req.body.eventId ? String(req.body.eventId).trim() : null;

    if (reason.length < 10 || reason.length > 2000) {
      return res.status(400).json({
        success: false,
        message: 'Please provide an appeal explanation between 10 and 2000 characters.'
      });
    }

    const user = await db.getAsync(
      `SELECT id, moderation_status FROM users WHERE id = ?`,
      [userId]
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    const status = user.moderation_status || 'active';
    if (status === 'active' && !eventId) {
      return res.status(400).json({
        success: false,
        message: 'Your account is currently active with no active suspension to appeal.'
      });
    }

    if (eventId) {
      const ev = await db.getAsync(
        `SELECT id FROM moderation_events WHERE id = ? AND user_id = ?`,
        [eventId, userId]
      );
      if (!ev) {
        return res.status(404).json({ success: false, message: 'Referenced moderation event not found.' });
      }
    }

    const existingPending = await db.getAsync(
      `SELECT id FROM moderation_appeals WHERE user_id = ? AND status = 'pending'`,
      [userId]
    );
    if (existingPending) {
      return res.status(409).json({
        success: false,
        message: 'You already have a pending appeal under moderation review.'
      });
    }

    const appealId = `app_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    await db.runAsync(
      `INSERT INTO moderation_appeals (id, user_id, event_id, reason, status) VALUES (?, ?, ?, ?, 'pending')`,
      [appealId, userId, eventId, reason]
    );

    await logAudit({
      actorId: userId,
      actorRole: 'user',
      action: 'appeal_submitted',
      targetUserId: userId,
      targetType: 'appeal',
      targetId: appealId,
      details: { eventId, accountStatus: status }
    });

    res.status(201).json({
      success: true,
      message: 'Your appeal has been submitted to the READORA moderation team.',
      appeal: {
        id: appealId,
        user_id: userId,
        event_id: eventId,
        reason,
        status: 'pending',
        created_at: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('Submit appeal error:', error);
    res.status(500).json({ success: false, message: 'Failed to submit appeal.' });
  }
});

// --------------------------------------------------------------------------
// Admin-Only Moderation Dashboard & Review APIs
// --------------------------------------------------------------------------
router.use('/admin', authMiddleware, adminMiddleware);

router.get('/admin/overview', async (req, res) => {
  try {
    const [pendingEvents, escalatedEvents, openReports, pendingAppeals, suspendedUsers, bannedUsers] = await Promise.all([
      db.getAsync(`SELECT COUNT(*) as count FROM moderation_events WHERE status = 'pending_review'`),
      db.getAsync(`SELECT COUNT(*) as count FROM moderation_events WHERE status = 'escalated'`),
      db.getAsync(`SELECT COUNT(*) as count FROM content_reports WHERE status = 'open'`),
      db.getAsync(`SELECT COUNT(*) as count FROM moderation_appeals WHERE status = 'pending'`),
      db.getAsync(`SELECT COUNT(*) as count FROM users WHERE moderation_status = 'temporarily_suspended'`),
      db.getAsync(`SELECT COUNT(*) as count FROM users WHERE moderation_status = 'permanently_banned'`)
    ]);

    res.json({
      success: true,
      stats: {
        pendingEvents: Number((pendingEvents && pendingEvents.count) || 0),
        escalatedEvents: Number((escalatedEvents && escalatedEvents.count) || 0),
        openReports: Number((openReports && openReports.count) || 0),
        pendingAppeals: Number((pendingAppeals && pendingAppeals.count) || 0),
        suspendedUsers: Number((suspendedUsers && suspendedUsers.count) || 0),
        bannedUsers: Number((bannedUsers && bannedUsers.count) || 0)
      }
    });
  } catch (error) {
    console.error('Admin overview error:', error);
    res.status(500).json({ success: false, message: 'Failed to load moderation overview.' });
  }
});

router.get('/admin/events', async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status).trim() : '';
    const severity = req.query.severity ? String(req.query.severity).trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);

    let sql = `
      SELECT e.id, e.user_id, e.content_type, e.content_id, e.content_excerpt, e.evidence_hash,
             e.quarantine_path, e.ai_provider, e.ai_model, e.category, e.severity, e.severity_score,
             e.confidence, e.action_taken, e.status, e.reason, e.is_csam_suspected, e.reviewed_by,
             e.reviewed_at, e.created_at,
             u.name as user_name, u.handle as user_handle, u.email as user_email,
             u.moderation_status as user_moderation_status, u.violation_count, u.serious_violation_count
      FROM moderation_events e
      LEFT JOIN users u ON e.user_id = u.id
      WHERE 1=1
    `;
    const params = [];
    if (status && status !== 'all') {
      sql += ` AND e.status = ?`;
      params.push(status);
    }
    if (severity && severity !== 'all') {
      sql += ` AND e.severity = ?`;
      params.push(severity);
    }
    sql += ` ORDER BY e.created_at DESC LIMIT ?`;
    params.push(limit);

    const rows = await db.allAsync(sql, params);
    const events = (rows || []).map(ev => {
      const isCsam = Number(ev.is_csam_suspected) === 1;
      return {
        id: ev.id,
        user_id: ev.user_id,
        user_name: ev.user_name || 'Unknown User',
        user_handle: ev.user_handle || '@unknown',
        user_email: ev.user_email || null,
        user_moderation_status: ev.user_moderation_status || 'active',
        violation_count: Number(ev.violation_count || 0),
        serious_violation_count: Number(ev.serious_violation_count || 0),
        content_type: ev.content_type,
        content_id: ev.content_id,
        content_excerpt: isCsam
          ? '[CSAM / LEGAL ESCALATION REDACTED — NEVER DISPLAYED]'
          : ev.content_excerpt,
        evidence_hash: ev.evidence_hash,
        has_quarantined_image: !isCsam && Boolean(ev.quarantine_path),
        ai_provider: ev.ai_provider,
        ai_model: ev.ai_model,
        category: ev.category,
        severity: ev.severity,
        severity_score: Number(ev.severity_score || 0),
        confidence: Number(ev.confidence || 0),
        action_taken: ev.action_taken,
        status: ev.status,
        reason: ev.reason,
        is_csam_suspected: isCsam,
        reviewed_by: ev.reviewed_by,
        reviewed_at: ev.reviewed_at,
        created_at: ev.created_at
      };
    });

    res.json({ success: true, events });
  } catch (error) {
    console.error('Admin events error:', error);
    res.status(500).json({ success: false, message: 'Failed to load moderation events.' });
  }
});

router.get('/admin/quarantine/:eventId', async (req, res) => {
  try {
    const ev = await db.getAsync(
      `SELECT id, quarantine_path, is_csam_suspected FROM moderation_events WHERE id = ?`,
      [req.params.eventId]
    );
    if (!ev) {
      return res.status(404).json({ success: false, message: 'Moderation event not found.' });
    }
    if (Number(ev.is_csam_suspected) === 1) {
      return res.status(403).json({
        success: false,
        message: 'Suspected CSAM material is purged/redacted and strictly prohibited from display.'
      });
    }
    if (!ev.quarantine_path) {
      return res.status(404).json({ success: false, message: 'No quarantined media exists for this event.' });
    }

    const resolved = path.resolve(ev.quarantine_path);
    if (!resolved.startsWith(QUARANTINE_DIR) || !fs.existsSync(resolved)) {
      return res.status(404).json({ success: false, message: 'Quarantined image file is unavailable.' });
    }

    const ext = path.extname(resolved).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : (ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : (ext === '.gif' ? 'image/gif' : 'image/webp'));
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(resolved).pipe(res);
  } catch (error) {
    console.error('Quarantine fetch error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve quarantined media.' });
  }
});

router.get('/admin/reports', async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status).trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);

    let sql = `
      SELECT r.*,
             rep.name as reporter_name, rep.handle as reporter_handle,
             tgt.name as target_user_name, tgt.handle as target_user_handle, tgt.moderation_status as target_user_status
      FROM content_reports r
      LEFT JOIN users rep ON r.reporter_id = rep.id
      LEFT JOIN users tgt ON r.target_user_id = tgt.id
      WHERE 1=1
    `;
    const params = [];
    if (status && status !== 'all') {
      sql += ` AND r.status = ?`;
      params.push(status);
    }
    sql += ` ORDER BY r.created_at DESC LIMIT ?`;
    params.push(limit);

    const reports = await db.allAsync(sql, params);
    res.json({ success: true, reports: reports || [] });
  } catch (error) {
    console.error('Admin reports error:', error);
    res.status(500).json({ success: false, message: 'Failed to load content reports.' });
  }
});

router.get('/admin/appeals', async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status).trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);

    let sql = `
      SELECT a.*,
             u.name as user_name, u.handle as user_handle, u.email as user_email,
             u.moderation_status as user_moderation_status, u.suspension_reason, u.violation_count
      FROM moderation_appeals a
      LEFT JOIN users u ON a.user_id = u.id
      WHERE 1=1
    `;
    const params = [];
    if (status && status !== 'all') {
      sql += ` AND a.status = ?`;
      params.push(status);
    }
    sql += ` ORDER BY a.created_at DESC LIMIT ?`;
    params.push(limit);

    const appeals = await db.allAsync(sql, params);
    res.json({ success: true, appeals: appeals || [] });
  } catch (error) {
    console.error('Admin appeals error:', error);
    res.status(500).json({ success: false, message: 'Failed to load moderation appeals.' });
  }
});

router.get('/admin/users/:id/history', async (req, res) => {
  try {
    const targetUserId = req.params.id;
    const user = await db.getAsync(
      `SELECT id, name, email, handle, avatar, moderation_status, suspension_reason, suspended_until, restricted_until, violation_count, serious_violation_count, is_admin, created_at
       FROM users WHERE id = ?`,
      [targetUserId]
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const [events, suspensions, appeals, reports] = await Promise.all([
      db.allAsync(`SELECT * FROM moderation_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`, [targetUserId]),
      db.allAsync(`SELECT * FROM suspension_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`, [targetUserId]),
      db.allAsync(`SELECT * FROM moderation_appeals WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`, [targetUserId]),
      db.allAsync(`SELECT * FROM content_reports WHERE target_user_id = ? ORDER BY created_at DESC LIMIT 20`, [targetUserId])
    ]);

    res.json({
      success: true,
      user,
      events: (events || []).map(ev => ({
        ...ev,
        content_excerpt: Number(ev.is_csam_suspected) === 1
          ? '[CSAM / LEGAL ESCALATION REDACTED — NEVER DISPLAYED]'
          : ev.content_excerpt
      })),
      suspensions: suspensions || [],
      appeals: appeals || [],
      reports: reports || []
    });
  } catch (error) {
    console.error('Admin user history error:', error);
    res.status(500).json({ success: false, message: 'Failed to load user moderation history.' });
  }
});

router.get('/admin/audit-logs', async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 150);
    const logs = await db.allAsync(
      `SELECT * FROM moderation_audit_logs ORDER BY created_at DESC LIMIT ?`,
      [limit]
    );
    res.json({ success: true, logs: logs || [] });
  } catch (error) {
    console.error('Admin audit logs error:', error);
    res.status(500).json({ success: false, message: 'Failed to load audit logs.' });
  }
});

router.post('/admin/events/:id/decision', async (req, res) => {
  try {
    const eventId = req.params.id;
    const action = String(req.body.action || '').trim().toLowerCase();
    const reason = String(req.body.reason || '').trim();
    const durationHours = Number(req.body.durationHours) || 72;

    if (!['approve', 'reject', 'warn', 'suspend', 'ban', 'restore'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid moderation decision action.' });
    }

    const ev = await db.getAsync(`SELECT * FROM moderation_events WHERE id = ?`, [eventId]);
    if (!ev) {
      return res.status(404).json({ success: false, message: 'Moderation event not found.' });
    }

    const adminId = req.user.id;
    let newEventStatus = 'resolved';
    if (action === 'approve') newEventStatus = 'approved';
    else if (action === 'reject') newEventStatus = 'rejected';
    else if (action === 'ban') newEventStatus = 'escalated';
    else if (action === 'warn' || action === 'suspend') newEventStatus = 'actioned';

    await db.runAsync(
      `UPDATE moderation_events SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [newEventStatus, adminId, eventId]
    );

    if (ev.content_id) {
      const postStatus = action === 'approve' ? 'approved' : (action === 'reject' || action === 'ban' ? 'rejected' : (action === 'suspend' ? 'quarantined' : null));
      if (postStatus) {
        await db.runAsync(`UPDATE posts SET moderation_status = ? WHERE id = ?`, [postStatus, ev.content_id]).catch(() => {});
      }
    }

    let userStatus = null;
    if (ev.user_id && ['warn', 'suspend', 'ban', 'restore'].includes(action)) {
      userStatus = await applyUserModerationAction({
        targetUserId: ev.user_id,
        action,
        reason: reason || ev.reason,
        durationHours,
        adminId
      });
    }

    await logAudit({
      actorId: adminId,
      actorRole: 'admin',
      action: `admin_event_${action}`,
      targetUserId: ev.user_id,
      targetType: ev.content_type,
      targetId: eventId,
      details: { action, newEventStatus, userStatus, reason }
    });

    res.json({
      success: true,
      message: `Moderation event decision '${action}' recorded.`,
      eventStatus: newEventStatus,
      userStatus
    });
  } catch (error) {
    console.error('Admin event decision error:', error);
    res.status(500).json({ success: false, message: 'Failed to apply moderation decision.' });
  }
});

router.post('/admin/reports/:id/resolve', async (req, res) => {
  try {
    const reportId = req.params.id;
    const decision = String(req.body.decision || '').trim().toLowerCase();
    const resolutionNote = String(req.body.resolutionNote || '').trim();
    const actionOnUser = req.body.actionOnUser ? String(req.body.actionOnUser).trim().toLowerCase() : '';
    const durationHours = Number(req.body.durationHours) || 72;

    if (!['upheld', 'dismissed'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Report resolution decision must be upheld or dismissed.' });
    }

    const report = await db.getAsync(`SELECT * FROM content_reports WHERE id = ?`, [reportId]);
    if (!report) {
      return res.status(404).json({ success: false, message: 'Report not found.' });
    }

    const statusValue = decision === 'upheld' ? 'resolved' : 'dismissed';
    const adminId = req.user.id;
    await db.runAsync(
      `UPDATE content_reports SET status = ?, reviewed_by = ?, resolution_note = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [statusValue, adminId, resolutionNote || `Report ${decision}`, reportId]
    );

    if (decision === 'upheld' && ['article', 'thought', 'image_post', 'post'].includes(report.target_type)) {
      await db.runAsync(
        `UPDATE posts SET moderation_status = 'quarantined' WHERE id = ?`,
        [report.target_id]
      ).catch(() => {});
    }

    let userStatus = null;
    if (report.target_user_id && ['warn', 'suspend', 'ban', 'restore'].includes(actionOnUser)) {
      userStatus = await applyUserModerationAction({
        targetUserId: report.target_user_id,
        action: actionOnUser,
        reason: resolutionNote || `Action from community safety report (${report.category})`,
        durationHours,
        adminId
      });
    }

    await logAudit({
      actorId: adminId,
      actorRole: 'admin',
      action: `admin_report_${decision}`,
      targetUserId: report.target_user_id,
      targetType: report.target_type,
      targetId: reportId,
      details: { decision, actionOnUser: actionOnUser || null, userStatus, resolutionNote }
    });

    res.json({
      success: true,
      message: `Report marked as ${statusValue}.`,
      status: statusValue,
      userStatus
    });
  } catch (error) {
    console.error('Admin resolve report error:', error);
    res.status(500).json({ success: false, message: 'Failed to resolve report.' });
  }
});

router.post('/admin/appeals/:id/review', async (req, res) => {
  try {
    const appealId = req.params.id;
    const decision = String(req.body.decision || '').trim().toLowerCase();
    const adminResponse = String(req.body.adminResponse || '').trim();

    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Appeal decision must be approved or rejected.' });
    }

    const appeal = await db.getAsync(`SELECT * FROM moderation_appeals WHERE id = ?`, [appealId]);
    if (!appeal) {
      return res.status(404).json({ success: false, message: 'Appeal not found.' });
    }

    const adminId = req.user.id;
    await db.runAsync(
      `UPDATE moderation_appeals SET status = ?, admin_response = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [decision, adminResponse || (decision === 'approved' ? 'Account access restored after moderation review.' : 'Appeal denied after moderation review.'), adminId, appealId]
    );

    let userStatus = null;
    if (decision === 'approved') {
      userStatus = await applyUserModerationAction({
        targetUserId: appeal.user_id,
        action: 'restore',
        reason: adminResponse || 'Appeal approved by moderation team.',
        adminId
      });
    }

    await logAudit({
      actorId: adminId,
      actorRole: 'admin',
      action: `admin_appeal_${decision}`,
      targetUserId: appeal.user_id,
      targetType: 'appeal',
      targetId: appealId,
      details: { decision, userStatus, adminResponse }
    });

    res.json({
      success: true,
      message: `Appeal ${decision}.`,
      decision,
      userStatus
    });
  } catch (error) {
    console.error('Admin appeal review error:', error);
    res.status(500).json({ success: false, message: 'Failed to review appeal.' });
  }
});

router.post('/admin/users/:id/action', async (req, res) => {
  try {
    const targetUserId = req.params.id;
    const action = String(req.body.action || '').trim().toLowerCase();
    const reason = String(req.body.reason || '').trim();
    const durationHours = Number(req.body.durationHours) || 72;

    if (!['warn', 'suspend', 'ban', 'restore'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid account moderation action.' });
    }

    const userStatus = await applyUserModerationAction({
      targetUserId,
      action,
      reason,
      durationHours,
      adminId: req.user.id
    });
    if (!userStatus) {
      return res.status(404).json({ success: false, message: 'Target user not found.' });
    }

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: `admin_user_${action}`,
      targetUserId,
      targetType: 'user',
      targetId: targetUserId,
      details: { action, userStatus, reason, durationHours }
    });

    res.json({
      success: true,
      message: `User status updated to ${userStatus}.`,
      userStatus
    });
  } catch (error) {
    console.error('Admin user action error:', error);
    res.status(500).json({ success: false, message: 'Failed to update user moderation status.' });
  }
});

module.exports = router;
