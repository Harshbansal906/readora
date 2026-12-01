const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { authMiddleware, requirePostingAllowed } = require('../middleware/authMiddleware');

// In-memory rate limiter: max 20 friend requests per 24 hours
const friendRequestTimestamps = new Map();
function checkFriendRequestLimit(userId) {
  const now = Date.now();
  const windowMs = 24 * 60 * 60 * 1000;
  let timestamps = friendRequestTimestamps.get(userId) || [];
  timestamps = timestamps.filter(ts => now - ts < windowMs);
  if (timestamps.length >= 20) return false;
  timestamps.push(now);
  friendRequestTimestamps.set(userId, timestamps);
  return true;
}

async function isBlocked(idA, idB) {
  const block = await db.getAsync(
    `SELECT * FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`,
    [idA, idB, idB, idA]
  );
  return !!block;
}

function toConnectionStatus(status) {
  if (status === 'friends') return 'connected';
  if (status === 'pending_outgoing') return 'requested';
  if (status === 'pending_incoming') return 'incoming_request';
  return status;
}

async function syncMutualFollows(userA, userB) {
  try {
    const f1 = `fol_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const f2 = `fol_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    await db.runAsync(`INSERT OR IGNORE INTO follows (id, follower_id, following_id, created_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)`, [f1, userA, userB]);
    await db.runAsync(`INSERT OR IGNORE INTO follows (id, follower_id, following_id, created_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)`, [f2, userB, userA]);
  } catch (e) {}
}

// GET /api/friends/status/:userId - Get connection/friendship status with target user
router.get('/status/:userId', authMiddleware, async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const targetUserId = req.params.userId;

    if (currentUserId === targetUserId) {
      return res.json({ success: true, status: 'self', connectionStatus: 'self' });
    }

    if (await isBlocked(currentUserId, targetUserId)) {
      return res.json({ success: true, status: 'blocked', connectionStatus: 'blocked' });
    }

    const targetUser = await db.getAsync(`SELECT id FROM users WHERE id = ?`, [targetUserId]);
    if (!targetUser) {
      return res.status(404).json({ success: false, status: 'none', connectionStatus: 'none', message: 'User not found.' });
    }

    const row = await db.getAsync(`
      SELECT requester_id, addressee_id, status 
      FROM friendships
      WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
    `, [currentUserId, targetUserId, targetUserId, currentUserId]);

    if (!row) {
      return res.json({ success: true, status: 'none', connectionStatus: 'none' });
    }

    if (row.status === 'accepted') {
      return res.json({ success: true, status: 'friends', connectionStatus: 'connected' });
    }

    const st = row.requester_id === currentUserId ? 'pending_outgoing' : 'pending_incoming';
    return res.json({ success: true, status: st, connectionStatus: toConnectionStatus(st) });
  } catch (error) {
    console.error('Friend status error:', error);
    res.status(500).json({ success: false, message: 'Failed to check connection status.' });
  }
});

// POST /api/friends/request - Send a connection/follow request
router.post('/request', authMiddleware, requirePostingAllowed, async (req, res) => {
  try {
    const requesterId = req.user.id;
    const targetUserId = req.body.targetUserId || req.body.userId;

    if (!targetUserId || requesterId === targetUserId) {
      return res.status(400).json({ success: false, message: 'Invalid target user.' });
    }

    if (!checkFriendRequestLimit(requesterId)) {
      return res.status(429).json({ success: false, message: 'Rate limit exceeded: maximum 20 connection requests per day.' });
    }

    if (await isBlocked(requesterId, targetUserId)) {
      return res.status(403).json({ success: false, message: 'Unable to send request due to privacy settings.' });
    }

    const targetUser = await db.getAsync(`SELECT id, name FROM users WHERE id = ?`, [targetUserId]);
    if (!targetUser) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const existing = await db.getAsync(`
      SELECT requester_id, addressee_id, status 
      FROM friendships
      WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
    `, [requesterId, targetUserId, targetUserId, requesterId]);

    if (existing) {
      if (existing.status === 'accepted') {
        return res.json({ success: true, message: `You are already connected with ${targetUser.name}.`, status: 'friends', connectionStatus: 'connected' });
      }
      if (existing.requester_id === requesterId) {
        return res.json({ success: true, message: 'Connection request already sent.', status: 'pending_outgoing', connectionStatus: 'requested' });
      }
      // Mutual pending request -> accept cleanly
      await db.runAsync(`
        UPDATE friendships SET status = 'accepted' 
        WHERE requester_id = ? AND addressee_id = ?
      `, [targetUserId, requesterId]);
      await syncMutualFollows(requesterId, targetUserId);
      await db.runAsync(
        `UPDATE notifications SET is_read = 1, read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND actor_id = ? AND type = 'friend_request'`,
        [requesterId, targetUserId]
      ).catch(() => {});

      const notifId = `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      await db.runAsync(`
        INSERT INTO notifications (id, user_id, actor_id, actor_name, actor_avatar, type, message, payload, is_read, created_at)
        VALUES (?, ?, ?, ?, ?, 'friend_accept', ?, ?, 0, CURRENT_TIMESTAMP)
      `, [notifId, targetUserId, requesterId, req.user.name, req.user.avatar || 'RD', `${req.user.name} accepted your connection request.`, JSON.stringify({ message: `${req.user.name} accepted your connection request.` })]).catch(() => {});

      return res.json({ success: true, message: `You and ${targetUser.name} are now connected!`, status: 'friends', connectionStatus: 'connected' });
    }

    // Insert pending request safely against concurrent duplicate inserts
    await db.runAsync(`
      INSERT OR IGNORE INTO friendships (requester_id, addressee_id, status, created_at)
      VALUES (?, ?, 'pending', CURRENT_TIMESTAMP)
    `, [requesterId, targetUserId]);

    // Avoid duplicate unread friend_request notifications for the same actor
    const unreadReqNotif = await db.getAsync(
      `SELECT id FROM notifications WHERE user_id = ? AND actor_id = ? AND type = 'friend_request' AND (is_read = 0 OR is_read IS NULL)`,
      [targetUserId, requesterId]
    );
    if (!unreadReqNotif) {
      const notifId = `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      await db.runAsync(`
        INSERT INTO notifications (id, user_id, actor_id, actor_name, actor_avatar, type, message, payload, is_read, created_at)
        VALUES (?, ?, ?, ?, ?, 'friend_request', ?, ?, 0, CURRENT_TIMESTAMP)
      `, [notifId, targetUserId, requesterId, req.user.name, req.user.avatar || 'RD', `${req.user.name} sent you a connection request.`, JSON.stringify({ message: `${req.user.name} sent you a connection request.` })]);
    }

    res.json({ success: true, message: 'Connection request sent.', status: 'pending_outgoing', connectionStatus: 'requested' });
  } catch (error) {
    console.error('Send friend request error:', error);
    res.status(500).json({ success: false, message: 'Failed to send connection request.' });
  }
});

// POST /api/friends/accept - Accept incoming connection request
router.post('/accept', authMiddleware, requirePostingAllowed, async (req, res) => {
  try {
    const addresseeId = req.user.id;
    const requesterId = req.body.requesterId || req.body.userId;

    if (!requesterId || requesterId === addresseeId) {
      return res.status(400).json({ success: false, message: 'Requester ID is required.' });
    }

    if (await isBlocked(addresseeId, requesterId)) {
      return res.status(403).json({ success: false, message: 'Unable to accept request due to privacy settings.' });
    }

    const row = await db.getAsync(`
      SELECT * FROM friendships WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'
    `, [requesterId, addresseeId]);

    if (!row) {
      const accepted = await db.getAsync(
        `SELECT * FROM friendships WHERE ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)) AND status = 'accepted'`,
        [requesterId, addresseeId, addresseeId, requesterId]
      );
      if (accepted) {
        return res.json({ success: true, message: 'Connection already active.', status: 'friends', connectionStatus: 'connected' });
      }
      return res.status(404).json({ success: false, message: 'No pending connection request found.' });
    }

    const requesterUser = await db.getAsync(`SELECT id FROM users WHERE id = ?`, [requesterId]);
    if (!requesterUser) {
      await db.runAsync(`DELETE FROM friendships WHERE requester_id = ? AND addressee_id = ?`, [requesterId, addresseeId]);
      return res.status(404).json({ success: false, message: 'Requester account no longer exists.' });
    }

    await db.runAsync(`
      UPDATE friendships SET status = 'accepted' WHERE requester_id = ? AND addressee_id = ?
    `, [requesterId, addresseeId]);
    await syncMutualFollows(addresseeId, requesterId);

    // Mark corresponding incoming request notifications as read
    await db.runAsync(
      `UPDATE notifications SET is_read = 1, read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND actor_id = ? AND type = 'friend_request'`,
      [addresseeId, requesterId]
    ).catch(() => {});

    // Send notification to requester
    const notifId = `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    await db.runAsync(`
      INSERT INTO notifications (id, user_id, actor_id, actor_name, actor_avatar, type, message, payload, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, 'friend_accept', ?, ?, 0, CURRENT_TIMESTAMP)
    `, [notifId, requesterId, addresseeId, req.user.name, req.user.avatar || 'RD', `${req.user.name} accepted your connection request.`, JSON.stringify({ message: `${req.user.name} accepted your connection request.` })]);

    res.json({ success: true, message: 'Connection request accepted!', status: 'friends', connectionStatus: 'connected' });
  } catch (error) {
    console.error('Accept friend request error:', error);
    res.status(500).json({ success: false, message: 'Failed to accept connection request.' });
  }
});

// POST /api/friends/decline or /reject - Decline incoming connection request
router.post(['/decline', '/reject'], authMiddleware, async (req, res) => {
  try {
    const addresseeId = req.user.id;
    const requesterId = req.body.requesterId || req.body.userId;
    if (!requesterId) {
      return res.status(400).json({ success: false, message: 'Requester ID is required.' });
    }

    await db.runAsync(`
      DELETE FROM friendships WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'
    `, [requesterId, addresseeId]);

    await db.runAsync(
      `UPDATE notifications SET is_read = 1, read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND actor_id = ? AND type = 'friend_request'`,
      [addresseeId, requesterId]
    ).catch(() => {});

    res.json({ success: true, message: 'Connection request declined.', status: 'none', connectionStatus: 'none' });
  } catch (error) {
    console.error('Decline friend request error:', error);
    res.status(500).json({ success: false, message: 'Failed to decline connection request.' });
  }
});

// POST /api/friends/cancel - Cancel outgoing pending request
router.post('/cancel', authMiddleware, async (req, res) => {
  try {
    const requesterId = req.user.id;
    const targetUserId = req.body.targetUserId || req.body.userId;
    if (!targetUserId) {
      return res.status(400).json({ success: false, message: 'Target user ID is required.' });
    }

    await db.runAsync(`
      DELETE FROM friendships WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'
    `, [requesterId, targetUserId]);

    await db.runAsync(
      `DELETE FROM notifications WHERE user_id = ? AND actor_id = ? AND type = 'friend_request'`,
      [targetUserId, requesterId]
    ).catch(() => {});

    res.json({ success: true, message: 'Connection request cancelled.', status: 'none', connectionStatus: 'none' });
  } catch (error) {
    console.error('Cancel friend request error:', error);
    res.status(500).json({ success: false, message: 'Failed to cancel request.' });
  }
});

// GET /api/friends - List all accepted connections
router.get('/', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;

    const rows = await db.allAsync(`
      SELECT u.id, u.name, u.handle, u.avatar, u.avatar_url, u.bio, f.created_at as friends_since
      FROM friendships f
      JOIN users u ON (CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END) = u.id
      WHERE (f.requester_id = ? OR f.addressee_id = ?)
        AND f.status = 'accepted'
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
          WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
      ORDER BY f.created_at DESC
    `, [userId, userId, userId, userId, userId]);

    res.json({ success: true, count: rows.length, friends: rows, connections: rows });
  } catch (error) {
    console.error('List friends error:', error);
    res.status(500).json({ success: false, message: 'Failed to list connections.' });
  }
});

// GET /api/friends/requests - List pending incoming & outgoing requests
router.get('/requests', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;

    const incoming = await db.allAsync(`
      SELECT u.id, u.name, u.handle, u.avatar, u.avatar_url, u.bio, f.created_at
      FROM friendships f
      JOIN users u ON f.requester_id = u.id
      WHERE f.addressee_id = ? AND f.status = 'pending'
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
          WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
      ORDER BY f.created_at DESC
    `, [userId, userId, userId]);

    const outgoing = await db.allAsync(`
      SELECT u.id, u.name, u.handle, u.avatar, u.avatar_url, u.bio, f.created_at
      FROM friendships f
      JOIN users u ON f.addressee_id = u.id
      WHERE f.requester_id = ? AND f.status = 'pending'
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
          WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
      ORDER BY f.created_at DESC
    `, [userId, userId, userId]);

    res.json({ success: true, incoming, outgoing, received: incoming, sent: outgoing });
  } catch (error) {
    console.error('List friend requests error:', error);
    res.status(500).json({ success: false, message: 'Failed to list requests.' });
  }
});

// GET /api/friends/discover - Discover READORA users and connection state
router.get('/discover', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const q = String(req.query.q || '').trim().toLowerCase();
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 24));

    let sql = `
      SELECT u.id, u.name, u.handle, u.avatar, u.avatar_url, u.bio,
        (SELECT COUNT(*) FROM posts WHERE author_id = u.id) as posts_count,
        (SELECT COUNT(*) FROM follows WHERE following_id = u.id) as followers_count
      FROM users u
      WHERE u.id != ?
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
          WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
    `;
    const params = [userId, userId, userId];

    if (q) {
      const term = `%${q}%`;
      sql += ` AND (LOWER(u.name) LIKE ? OR LOWER(u.handle) LIKE ? OR LOWER(COALESCE(u.bio, '')) LIKE ?)`;
      params.push(term, term, term);
    }

    sql += ` ORDER BY posts_count DESC, followers_count DESC, u.created_at DESC LIMIT ?`;
    params.push(limit);

    const users = await db.allAsync(sql, params);
    const relRows = await db.allAsync(
      `SELECT requester_id, addressee_id, status FROM friendships WHERE requester_id = ? OR addressee_id = ?`,
      [userId, userId]
    );
    const relMap = new Map();
    for (const r of (relRows || [])) {
      const otherId = r.requester_id === userId ? r.addressee_id : r.requester_id;
      if (r.status === 'accepted') relMap.set(otherId, 'friends');
      else if (r.requester_id === userId) relMap.set(otherId, 'pending_outgoing');
      else relMap.set(otherId, 'pending_incoming');
    }

    const people = (users || []).map(u => {
      const status = relMap.get(u.id) || 'none';
      return {
        id: u.id,
        name: u.name,
        handle: u.handle,
        avatar: u.avatar || (u.name || 'CR').substring(0, 2).toUpperCase(),
        avatar_url: u.avatar_url || null,
        bio: u.bio || '',
        postsCount: Number(u.posts_count || 0),
        followersCount: Number(u.followers_count || 0),
        status,
        connectionStatus: toConnectionStatus(status)
      };
    });

    res.json({ success: true, users: people });
  } catch (error) {
    console.error('Discover users error:', error);
    res.status(500).json({ success: false, message: 'Failed to load READORA users.' });
  }
});

// DELETE /api/friends/:id - Remove a connection (unfriend)
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const targetUserId = req.params.id;

    await db.runAsync(`
      DELETE FROM friendships 
      WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
    `, [userId, targetUserId, targetUserId, userId]);

    res.json({ success: true, message: 'Connection removed.', status: 'none', connectionStatus: 'none' });
  } catch (error) {
    console.error('Remove friend error:', error);
    res.status(500).json({ success: false, message: 'Failed to remove connection.' });
  }
});

module.exports = router;

