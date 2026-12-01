const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { authMiddleware } = require('../middleware/authMiddleware');

// Cross-database UTC parser (supports PostgreSQL Date objects, ISO strings, and SQLite CURRENT_TIMESTAMP strings)
function parseUtcDate(createdAt) {
  if (!createdAt) return null;
  if (createdAt instanceof Date) return isNaN(createdAt.getTime()) ? null : createdAt;
  const raw = String(createdAt).trim();
  if (!raw) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const d = new Date(raw);
    return isNaN(d.getTime()) ? null : d;
  }
  const isoLike = new Date(raw.replace(' ', 'T') + 'Z');
  return isNaN(isoLike.getTime()) ? new Date(raw) : isoLike;
}

// Grouping helper based on timestamp
function categorizeNotification(createdAt) {
  const d = parseUtcDate(createdAt);
  if (!d || isNaN(d.getTime())) return 'earlier';

  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffHours = diffMs / (1000 * 60 * 60);

  if (diffHours < 24) return 'today';
  if (diffHours < 24 * 7) return 'this_week';
  return 'earlier';
}

// GET /api/notifications - List all notifications grouped by Today, This week, Earlier
router.get(['/', '/list'], authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;

    const rawNotifs = await db.allAsync(`
      SELECT n.*, u.name as actor_name, u.handle as actor_handle, u.avatar as actor_avatar, u.avatar_url as actor_avatar_url
      FROM notifications n
      LEFT JOIN users u ON n.actor_id = u.id
      WHERE n.user_id = ?
      ORDER BY n.created_at DESC
      LIMIT 100
    `, [userId]);

    const grouped = {
      today: [],
      this_week: [],
      earlier: []
    };

    const list = rawNotifs || [];
    const hasFriendRequests = list.some(n => n.type === 'friend_request');
    const pendingRequesters = new Set();
    if (hasFriendRequests) {
      const pendingRows = await db.allAsync(
        `SELECT requester_id FROM friendships WHERE addressee_id = ? AND status = 'pending'`,
        [userId]
      );
      for (const r of (pendingRows || [])) {
        pendingRequesters.add(r.requester_id);
      }
    }

    const activeNotifs = [];
    const staleNotifIds = [];
    for (const notif of list) {
      if (notif.type === 'friend_request' && !pendingRequesters.has(notif.actor_id)) {
        staleNotifIds.push(notif.id);
        continue;
      }
      activeNotifs.push(notif);

      let parsedPayload = {};
      if (notif.payload) {
        try { parsedPayload = JSON.parse(notif.payload); } catch (e) {}
      }

      const item = {
        id: notif.id,
        type: notif.type,
        request_status: notif.type === 'friend_request' ? 'pending' : null,
        actor: {
          id: notif.actor_id,
          name: notif.actor_name || 'Reader',
          handle: notif.actor_handle || '@reader',
          avatar: notif.actor_avatar || 'RD',
          avatar_url: notif.actor_avatar_url || null
        },
        message: notif.message || parsedPayload.message || 'New activity on your profile.',
        read: !!(notif.read_at || notif.is_read),
        read_at: notif.read_at,
        created_at: notif.created_at
      };

      const group = categorizeNotification(notif.created_at);
      grouped[group].push(item);
    }

    if (staleNotifIds.length > 0) {
      for (const staleId of staleNotifIds) {
        db.runAsync(`DELETE FROM notifications WHERE id = ?`, [staleId]).catch(() => {});
      }
    }

    const unreadCount = activeNotifs.filter(n => !n.read_at && !n.is_read).length;

    res.json({
      success: true,
      unreadCount,
      notifications: grouped,
      all: activeNotifs
    });
  } catch (error) {
    console.error('Fetch notifications error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch notifications.' });
  }
});

// GET /api/notifications/unread-count - Lightweight polling endpoint
router.get('/unread-count', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const row = await db.getAsync(`
      SELECT COUNT(*) as count FROM notifications
      WHERE user_id = ?
        AND (read_at IS NULL AND (is_read = 0 OR is_read IS NULL))
        AND (
          type != 'friend_request'
          OR EXISTS (
            SELECT 1 FROM friendships f
            WHERE f.requester_id = notifications.actor_id
              AND f.addressee_id = notifications.user_id
              AND f.status = 'pending'
          )
        )
    `, [userId]);

    res.json({ success: true, count: row ? Number(row.count) : 0 });
  } catch (error) {
    console.error('Unread count error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch unread count.' });
  }
});

// POST /api/notifications/mark-read or /read-all
router.post(['/mark-read', '/read-all'], authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    await db.runAsync(`
      UPDATE notifications 
      SET read_at = CURRENT_TIMESTAMP, is_read = 1 
      WHERE user_id = ?
    `, [userId]);

    res.json({ success: true, message: 'All notifications marked as read.' });
  } catch (error) {
    console.error('Mark notifications read error:', error);
    res.status(500).json({ success: false, message: 'Failed to update notifications.' });
  }
});

module.exports = router;

