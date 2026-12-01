/**
 * READORA - Main Application Server
 * Express API + Static Delivery for Unified Production Deployment
 */

require('dotenv').config();

// Production JWT Secret Guard (Task 5)
if (process.env.NODE_ENV === 'production') {
  const secret = (process.env.JWT_SECRET || '').trim();
  const DEV_FALLBACK_SECRET = 'readora_super_secret_jwt_key_2026_creator_sanctuary';
  if (!secret || secret === DEV_FALLBACK_SECRET) {
    console.error('FATAL: In production, a secure, non-default JWT_SECRET environment variable is strictly required.');
    process.exit(1);
  }
}
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const path = require('path');
const { db, initDB } = require('./db/database');
const { ensureCsrfCookie } = require('./middleware/csrfMiddleware');

const authRoutes = require('./routes/auth');
const postRoutes = require('./routes/posts');
const aiRoutes = require('./routes/ai');
const uploadRoutes = require('./routes/upload');
const userRoutes = require('./routes/users');
const friendsRoutes = require('./routes/friends');
const notificationsRoutes = require('./routes/notifications');
const callsRoutes = require('./routes/calls');
const searchRoutes = require('./routes/search');
const conversationsRoutes = require('./routes/conversations');
const messagesRoutes = require('./routes/messages');
const moderationRoutes = require('./routes/moderation');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

// Production Security Headers with LiveKit & Google Fonts CSP (Phase 11)
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://accounts.google.com"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "blob:", "https://images.unsplash.com", "https://res.cloudinary.com", "https://*.googleusercontent.com", "https://*.bing.com"],
      connectSrc: ["'self'", "https://*", "wss://*"],
      frameSrc: ["'self'", "https://accounts.google.com"],
      mediaSrc: ["'self'", "blob:", "data:"],
      objectSrc: ["'none'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));

// Request ID logging middleware
app.use((req, res, next) => {
  const reqId = req.headers['x-request-id'] || `req_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  req.id = reqId;
  res.setHeader('X-Request-Id', reqId);
  next();
});

// CORS and Body Parsing Middlewares
const isProduction = process.env.NODE_ENV === 'production';
const configuredClientUrls = [process.env.CLIENT_URL, process.env.SERVER_URL, process.env.APP_URL]
  .filter(Boolean)
  .map((url) => url.trim().replace(/\/$/, ''));

app.use(cors({
  origin: (origin, callback) => {
    // Allow same-origin / non-browser requests (no Origin header) and all origins in non-production
    if (!origin || !isProduction) {
      return callback(null, true);
    }
    const cleanOrigin = origin.replace(/\/$/, '');
    if (configuredClientUrls.length === 0 || configuredClientUrls.includes(cleanOrigin) || /\.onrender\.com$/i.test(cleanOrigin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true
}));
app.use(cookieParser());
app.use(ensureCsrfCookie);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// SECURITY: never serve the database, server code, config or secrets as static files
app.use((req, res, next) => {
  const p = decodeURIComponent(req.path).toLowerCase();
  // Allow public translation JSON files and user uploads
  if (p.startsWith('/locales/') && (p.endsWith('/en.json') || p.endsWith('/hi.json'))) {
    return next();
  }
  if (p.startsWith('/uploads/')) {
    return next();
  }
  const blockedExt = /\.(db|sqlite|sqlite3|env|json|md|yaml|yml|log|lock)$/;
  const blockedPath = /^\/(server\.js|procfile|license|\.git|node_modules|db|routes|middleware|utils|scripts|private_quarantine)(\/|$|\.)/;
  if (blockedExt.test(p) || blockedPath.test(p)) {
    return res.status(404).send('Not found');
  }
  next();
});

// Serve Static Frontend Assets (HTML, CSS, JS, Images)
// Never serve stale cached HTML/JS/CSS across auth redirects or updates
app.use(express.static(path.join(__dirname), {
  maxAge: '1h',
  etag: true,
  setHeaders: (res, filePath) => {
    if (/\.(html|js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/users', userRoutes);
app.use('/api/friends', friendsRoutes);
app.use('/api/connections', friendsRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/calls', callsRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/conversations', conversationsRoutes);
app.use('/api/messages', messagesRoutes);
app.use('/api/moderation', moderationRoutes);

// CopilotKit AG-UI Antigravity Proxy Endpoint
app.use(['/copilotkit', '/api/copilotkit'], async (req, res) => {
  const targetHost = process.env.ANTIGRAVITY_AGENT_URL || 'http://localhost:8000/copilotkit';
  const subPath = req.url === '/' ? '' : req.url;
  const targetUrl = `${targetHost.replace(/\/$/, '')}${subPath}`;

  try {
    const fHeaders = { ...req.headers };
    delete fHeaders.host;

    const options = {
      method: req.method,
      headers: fHeaders
    };
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && req.body) {
      options.body = JSON.stringify(req.body);
      fHeaders['content-type'] = 'application/json';
    }

    const response = await fetch(targetUrl, options);
    res.status(response.status);
    response.headers.forEach((v, k) => {
      // Forward SSE streaming and JSON headers
      res.setHeader(k, v);
    });

    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      const reader = response.body.getReader();
      req.on('close', () => reader.cancel());
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
      res.end();
    } else {
      const data = await response.text();
      res.send(data);
    }
  } catch (err) {
    res.status(502).json({
      error: 'Antigravity agent backend not reachable on port 8000.',
      detail: 'Ensure agent_server.py is running via: py -3.12 -m uvicorn agent_server:app --port 8000'
    });
  }
});

// Enhanced Production Health check endpoint (serves both /health and /api/health)
app.get(['/health', '/api/health'], async (req, res) => {
  let dbStatus = 'healthy';
  try {
    await db.getAsync('SELECT 1');
  } catch (e) {
    dbStatus = 'degraded';
  }

  res.status(dbStatus === 'healthy' ? 200 : 503).json({
    status: dbStatus === 'healthy' ? 'online' : 'degraded',
    app: 'READORA',
    tagline: 'Where readers become creators.',
    database: db.isPostgres ? 'postgresql' : 'sqlite',
    databaseStatus: dbStatus,
    requestId: req.id,
    timestamp: new Date().toISOString()
  });
});

// Explicit Route fallbacks for clean navigation
app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'login.html'));
});

app.get('/signup', (req, res) => {
  res.sendFile(path.join(__dirname, 'account.html'));
});

app.get('/onboarding', (req, res) => {
  res.sendFile(path.join(__dirname, 'onboarding.html'));
});

// Unknown API routes should return JSON, not the home page
app.use('/api', (req, res) => {
  res.status(404).json({ success: false, message: 'API route not found.' });
});

// Fallback all other client-side routes to index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Centralized Production Error Handler
app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: process.env.NODE_ENV === 'production'
      ? 'An unexpected server error occurred.'
      : (err.message || 'Internal server error')
  });
});

// Initialize Database and Start Server
initDB().then(() => {
  app.listen(PORT, () => {
    console.log('====================================================');
    console.log(`🔥 READORA Server is running live on port ${PORT}!`);
    console.log(`🌐 Local Access: http://localhost:${PORT}`);
    console.log(`🗄️ Database: ${db.isPostgres ? 'PostgreSQL' : 'SQLite'}`);
    console.log(`📚 Ready for Production Deployment`);
    console.log('====================================================');
  });
}).catch(err => {
  console.error('Failed to start server:', err);
});
