require('dotenv').config();

const express = require('express');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const SQLiteStore = require('connect-sqlite3')(session);
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const multer = require('multer');
const storageService = require('./services/storage');
const credits = require('./services/credits');
const offlineDownload = require('./services/offline-download');
const { planComicDetailUpdate } = require('./services/comic-details');
const nextComic = require('./services/next-comic');
const verificationMessages = require('./services/verification-messages');
const notifications = require('./services/notifications');
const viewCount = require('./services/view-count');
const contactMessages = require('./services/contact-messages');
const contactGuard = require('./services/contact-guard');
const { bareHostRedirect } = require('./services/bare-host-redirect');
const publicPages = require('./services/public-pages');
const readAccess = require('./services/read-access');
const imageSize = require('./services/image-size');
const pageImages = require('./services/page-images');
const uploadPaths = require('./services/upload-paths');
const {
  validateUsername,
  validatePublicText,
  validateContentText,
  scanStoryBundle,
} = require('./services/moderation');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { sendEmail, escapeHtml, subjectText } = require('./services/mail');
const Stripe = require('stripe');

const PORT = process.env.PORT || 3000;
const NODE_ENV = process.env.NODE_ENV || 'development';
const APP_URL = process.env.APP_URL || `http://localhost:${PORT}`;

const app = express();

// Behind Nginx, trust X-Forwarded-* so secure cookies / IPs work correctly
app.set('trust proxy', 1);
app.use(bareHostRedirect);

// In dev, explicitly tell browsers never to upgrade to HTTPS for this origin.
// This helps with the "https upgrade" errors when accessing via IP.
if (NODE_ENV !== 'production') {
  app.use((req, res, next) => {
    res.setHeader('Strict-Transport-Security', 'max-age=0');
    next();
  });
}

const stripeSecretKey = process.env.STRIPE_SECRET_KEY || '';
if (stripeSecretKey.startsWith('pk_')) {
  console.warn('⚠️  STRIPE_SECRET_KEY is a publishable key (pk_...). Put sk_test_... / sk_live_... there instead.');
} else if (stripeSecretKey && !stripeSecretKey.startsWith('sk_')) {
  console.warn('⚠️  STRIPE_SECRET_KEY should start with sk_test_ or sk_live_');
}
const stripe = stripeSecretKey.startsWith('sk_')
  ? new Stripe(stripeSecretKey, { apiVersion: '2026-06-24.dahlia' })
  : null;

// Security: Helmet for secure headers.
// Default Helmet CSP includes upgrade-insecure-requests, which breaks CSS/JS when
// the site is opened over plain HTTP (e.g. http://droplet-ip before Certbot).
// Only enable that directive when APP_URL is already https://
const isProd = NODE_ENV === 'production';
const appUrlIsHttps = /^https:\/\//i.test(APP_URL);
app.use(helmet({
  contentSecurityPolicy: isProd
    ? {
        useDefaults: true,
        directives: {
          // Allow same-origin CSS/JS plus the large inline <style> block in index.html
          "style-src": ["'self'", "'unsafe-inline'", "https://www.googletagservices.com"],
          "script-src": [
            "'self'",
            "https://pagead2.googlesyndication.com",
            "https://www.googletagservices.com",
            "https://adservice.google.com",
            "https://www.google.com",
            "https://www.gstatic.com",
          ],
          // HTML uses many onclick="..." handlers; Helmet default is script-src-attr 'none'
          // which makes buttons appear dead (e.g. Log in does nothing).
          "script-src-attr": ["'unsafe-inline'"],
          "img-src": ["'self'", "data:", "blob:", "https:"],
          "frame-src": [
            "'self'",
            "https://googleads.g.doubleclick.net",
            "https://tpc.googlesyndication.com",
            "https://www.google.com",
            "https://pagead2.googlesyndication.com",
            "https://www.youtube.com",
            "https://www.youtube-nocookie.com",
          ],
          "connect-src": [
            "'self'",
            "https://pagead2.googlesyndication.com",
            "https://googleads.g.doubleclick.net",
            "https://www.google.com",
            "https://adservice.google.com",
          ],
          // Disable forced HTTPS upgrades until the public URL is HTTPS
          ...(appUrlIsHttps ? {} : { "upgrade-insecure-requests": null }),
        },
      }
    : false,
  // Don't send HSTS until we're actually serving HTTPS publicly
  hsts: appUrlIsHttps,
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  crossOriginResourcePolicy: false,
  hidePoweredBy: true,
  noSniff: true,
}));

// Rate limiting for auth routes
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // limit each IP to 10 requests per windowMs
  message: { error: 'Too many attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Five posts per IP per hour. req.ip follows trust proxy above (set to 1, not true).
const contactLimiter = contactGuard.createContactLimiter();

const adminNotifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many notices. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Ensure directories exist
const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(__dirname, 'uploads', 'comics');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Database setup
const dbPath = path.join(DATA_DIR, 'cyoa.db');
const db = new Database(dbPath);

// Initialize schema
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    username TEXT,
    password_hash TEXT NOT NULL,
    email_verified INTEGER DEFAULT 0,
    verification_token TEXT,
    verification_expires TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    role TEXT DEFAULT 'user',
    stripe_customer_id TEXT,
    is_premium INTEGER DEFAULT 0,
    subscription_status TEXT,
    stripe_account_id TEXT
  );

  CREATE TABLE IF NOT EXISTS comics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    genre TEXT DEFAULT 'Other',
    cover_image TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    view_count INTEGER DEFAULT 0,
    price_cents INTEGER DEFAULT 0,
    status TEXT DEFAULT 'draft',
    submitted_at TEXT,
    reviewed_by INTEGER,
    review_notes TEXT,
    last_reviewed_at TEXT,
    allow_download INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    comic_id INTEGER NOT NULL,
    title TEXT DEFAULT '',
    image_path TEXT,
    text_content TEXT DEFAULT '',
    is_start INTEGER DEFAULT 0,
    FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS page_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id INTEGER NOT NULL,
    image_path TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    width INTEGER,
    height INTEGER,
    alt_text TEXT NOT NULL DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_page_images_page ON page_images(page_id, position);

  CREATE TABLE IF NOT EXISTS choices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_page_id INTEGER NOT NULL,
    choice_text TEXT NOT NULL,
    to_page_id INTEGER NOT NULL,
    choice_image TEXT,
    FOREIGN KEY (from_page_id) REFERENCES pages(id) ON DELETE CASCADE,
    FOREIGN KEY (to_page_id) REFERENCES pages(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    comic_id INTEGER NOT NULL,
    amount_paid_cents INTEGER NOT NULL,
    stripe_payment_intent TEXT,
    purchased_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, comic_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS comic_sample_uses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    comic_id INTEGER NOT NULL,
    choices_used INTEGER DEFAULT 0,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, comic_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
  );

  -- Free (or any) stories explicitly saved to My Library
  CREATE TABLE IF NOT EXISTS library_saves (
    user_id INTEGER NOT NULL,
    comic_id INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, comic_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
  );

  -- Stories the user has opened in the reader
  CREATE TABLE IF NOT EXISTS reading_history (
    user_id INTEGER NOT NULL,
    comic_id INTEGER NOT NULL,
    last_read_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, comic_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
  );
`);

// Migrate old schema if needed (add email columns)
try {
  db.exec(`ALTER TABLE users ADD COLUMN email TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN verification_token TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN verification_expires TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN verification_sent_at TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN password_reset_token TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN password_reset_expires TEXT`);
} catch (e) {}

// Premium / subscription fields (Stripe)
try {
  db.exec(`ALTER TABLE users ADD COLUMN stripe_customer_id TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN is_premium INTEGER DEFAULT 0`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN subscription_status TEXT`);
} catch (e) {}

try {
  db.exec(`ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'user'`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN stripe_account_id TEXT`);
} catch (e) {}

try {
  db.exec(`ALTER TABLE comics ADD COLUMN status TEXT DEFAULT 'draft'`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE comics ADD COLUMN submitted_at TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE comics ADD COLUMN reviewed_by INTEGER`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE comics ADD COLUMN review_notes TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE comics ADD COLUMN last_reviewed_at TEXT`);
} catch (e) {}

try {
  db.exec(`ALTER TABLE comics ADD COLUMN price_cents INTEGER DEFAULT 0`);
} catch (e) {}
offlineDownload.ensureAllowDownloadColumn(db);
nextComic.ensureNextComicColumn(db);
notifications.ensureNotificationsTable(db);
try {
  db.exec(`ALTER TABLE comics ADD COLUMN cover_image TEXT`);
} catch (e) {}
// purchases: live DBs use purchased_at (not created_at)
try {
  db.exec(`ALTER TABLE purchases ADD COLUMN purchased_at TEXT DEFAULT CURRENT_TIMESTAMP`);
} catch (e) {}
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_saves (
      user_id INTEGER NOT NULL,
      comic_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, comic_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
    )
  `);
} catch (e) {}
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reading_history (
      user_id INTEGER NOT NULL,
      comic_id INTEGER NOT NULL,
      last_read_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, comic_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
    )
  `);
} catch (e) {}

// Pages / choices columns added after first production DBs were created
try {
  db.exec(`ALTER TABLE pages ADD COLUMN title TEXT DEFAULT ''`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE pages ADD COLUMN text_content TEXT DEFAULT ''`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE pages ADD COLUMN is_start INTEGER DEFAULT 0`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE pages ADD COLUMN image_path TEXT`);
} catch (e) {}
try {
  db.exec(`ALTER TABLE choices ADD COLUMN choice_image TEXT`);
} catch (e) {}

pageImages.migratePageImages(db);

// Contact form submissions. Schema runs once here, not on each submit.
// user_id is set when the sender is logged in. Older databases gain that
// nullable column here. The site may still email the operator; the visitor
// is not emailed a reply.
contactMessages.ensureContactMessagesTable(db);

// Ratings & comments (chapter_id = 0 means whole story)
db.exec(`
  CREATE TABLE IF NOT EXISTS story_ratings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    comic_id INTEGER NOT NULL,
    chapter_id INTEGER NOT NULL DEFAULT 0,
    stars INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, comic_id, chapter_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS story_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    comic_id INTEGER NOT NULL,
    chapter_id INTEGER NOT NULL DEFAULT 0,
    body TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_story_ratings_comic ON story_ratings(comic_id, chapter_id);
  CREATE INDEX IF NOT EXISTS idx_story_comments_comic ON story_comments(comic_id, chapter_id, created_at);
`);

// Credits wallet, chapters, creator earnings
credits.initCreditSchema(db);

// Create unique index on email if it doesn't exist
try {
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)`);
} catch (e) {}

// NOTE: Do NOT auto-publish comics on startup.
// Public browse only shows status = 'published'.
// Creators must: draft → submit → editor approve → creator publish.
// Programmatic text filter can set status = 'quarantined' (blocks submit/publish until fixed).

// Ensure any legacy null statuses are drafts (not public)
try {
  db.prepare(`
    UPDATE comics SET status = 'draft' WHERE status IS NULL OR status = ''
  `).run();
} catch (e) {}

/** Load all scannable text for a comic (title, description, pages, choices, chapters). */
function loadComicContentBundle(comicId) {
  const comic = db.prepare('SELECT title, description FROM comics WHERE id = ?').get(comicId);
  if (!comic) return null;
  const pages = db.prepare(
    'SELECT id, title, text_content FROM pages WHERE comic_id = ?'
  ).all(comicId);
  const choices = db.prepare(`
    SELECT ch.choice_text
    FROM choices ch
    JOIN pages p ON p.id = ch.from_page_id
    WHERE p.comic_id = ?
  `).all(comicId);
  let chapters = [];
  try {
    chapters = db.prepare('SELECT title FROM chapters WHERE comic_id = ?').all(comicId);
  } catch (_) { /* chapters table may be absent on very old DBs */ }
  return {
    title: comic.title,
    description: comic.description,
    pages,
    choices,
    chapters,
  };
}

function fitNoticeText(text, max) {
  const value = String(text || '').trim();
  if (value.length <= max) return value;
  return value.slice(0, max).trim();
}

/** In-site notice for the story owner. Failure must not break the request, and this never emails. */
function notifyStoryOwner(comic, kind, notes) {
  if (!comic || !comic.user_id) return;
  const storyTitle = String(comic.title || 'Your story');
  const note = String(notes || '').trim();
  let title = '';
  let body = '';
  if (kind === 'approved') {
    title = 'Your story was approved';
    const base = '"' + storyTitle + '" passed review. Go to My Stories and click Publish to make it live.';
    if (note) {
      const room = notifications.BODY_MAX - base.length - 2;
      const extra = fitNoticeText(note, Math.max(0, room));
      body = extra ? (base + '\n\n' + extra) : base;
    } else {
      body = base;
    }
  } else if (kind === 'changes_requested') {
    title = 'Changes requested for "' + storyTitle + '"';
    const instruction = 'Update the story and submit it for review again.';
    if (note) {
      const room = notifications.BODY_MAX - instruction.length - 2;
      const extra = fitNoticeText(note, Math.max(0, room));
      body = extra ? (extra + '\n\n' + instruction) : instruction;
    } else {
      body = instruction;
    }
  } else if (kind === 'published') {
    title = '"' + storyTitle + '" is live';
    body = 'Readers can now find it on Browse and at your share link.';
  } else if (kind === 'quarantined') {
    title = '"' + storyTitle + '" was sent back';
    const instruction = 'Update the story and submit it for review again.';
    if (note) {
      const room = notifications.BODY_MAX - instruction.length - 2;
      const extra = fitNoticeText(note, Math.max(0, room));
      body = extra ? (extra + '\n\n' + instruction) : instruction;
    } else {
      body = instruction;
    }
  } else {
    return;
  }
  try {
    const target = notifications.storyNoticeTarget(kind, comic);
    notifications.createSystemNotification(db, comic.user_id, {
      title: fitNoticeText(title, notifications.TITLE_MAX),
      body: fitNoticeText(body, notifications.BODY_MAX),
      comic_id: target ? target.comicId : null,
      link_url: target ? target.linkUrl : null,
    });
  } catch (err) {
    console.error('Story notice failed');
  }
}

/** Mark story quarantined (auto content filter). Reuses review_notes for reason. */
function quarantineComic(comicId, reason) {
  const note = String(reason || 'Automatically quarantined by content filter').slice(0, 2000);
  db.prepare(`
    UPDATE comics
    SET status = 'quarantined',
        review_notes = ?,
        last_reviewed_at = datetime('now')
    WHERE id = ?
  `).run(note, comicId);
  const comic = db.prepare('SELECT id, user_id, title FROM comics WHERE id = ?').get(comicId);
  notifyStoryOwner(comic, 'quarantined', note);
}


// Multer config - use memory storage so we can pass buffer to abstracted storage service
// (local disk for PoC, easy to swap to R2/S3 later)
// Per-file limit: comic panels can be large; keep under typical Nginx body size (100MB).
const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // 25MB per file
const MAX_BULK_FILES = 25;
const MAX_BULK_TOTAL_BYTES = 100 * 1024 * 1024; // 100MB per bulk request
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: MAX_BULK_FILES
  },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_IMAGE_TYPES.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only JPEG, PNG, WebP, and GIF images allowed'));
  }
});

// Wrap multer so oversize files return a clear JSON message (not a blank 500)
function uploadSingle(field) {
  return (req, res, next) => {
    imageUpload.single(field)(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: `Image too large. Max ${MAX_IMAGE_BYTES / (1024 * 1024)}MB per file. Compress or resize, then try again.`
        });
      }
      if (err instanceof multer.MulterError) {
        return res.status(400).json({ error: err.message || 'Upload error' });
      }
      return res.status(400).json({ error: err.message || 'Upload error' });
    });
  };
}

function uploadArray(field, maxCount) {
  return (req, res, next) => {
    imageUpload.array(field, maxCount)(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: `One or more images exceed ${MAX_IMAGE_BYTES / (1024 * 1024)}MB. Compress them or upload a smaller batch.`
        });
      }
      if (err instanceof multer.MulterError && (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE')) {
        return res.status(400).json({
          error: `Too many files. Max ${MAX_BULK_FILES} images per upload.`
        });
      }
      if (err instanceof multer.MulterError) {
        return res.status(400).json({ error: err.message || 'Upload error' });
      }
      return res.status(400).json({ error: err.message || 'Upload error' });
    });
  };
}

// Helper to generate a unique filename (reused for key)
const BAD_IMAGE_MESSAGE = 'That file is not a JPEG, PNG, WebP, or GIF image.';
const PAGE_IMAGE_LIMIT_MESSAGE = 'A page can have at most 40 images. Remove some or start a new page.';

function generateImageFilename(originalName, sniffedExt) {
  const ext = sniffedExt || '.jpg';
  // Keep a simple counter for uniqueness within process
  global.fileCounter = (global.fileCounter || 0) + 1;
  const unique = Date.now() + '-' + (global.fileCounter % 1000000) + '-' + Math.random().toString(36).substring(2, 10);
  return `page-${unique}${ext}`;
}

function inspectUpload(file) {
  if (!file || !file.buffer) return null;
  const info = imageSize.readImageInfo(file.buffer);
  if (!info) return null;
  const ext = imageSize.extensionForType(info.type);
  if (!ext) return null;
  return { info: info, ext: ext };
}

function pageWithImages(pageId) {
  const page = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId);
  if (!page) return null;
  return pageImages.attachImagesToPages(db, [page])[0];
}

function loadOwnedPage(pageId, userId) {
  const page = db.prepare(`
    SELECT p.*, c.user_id, c.id as comic_id
    FROM pages p JOIN comics c ON c.id = p.comic_id
    WHERE p.id = ?
  `).get(pageId);
  if (!page || !sameUserId(page.user_id, userId)) return null;
  return page;
}

function cleanupUnreferenced(paths, comicId) {
  try {
    const unique = [];
    const seen = new Set();
    (paths || []).forEach((item) => {
      if (!item || seen.has(item)) return;
      seen.add(item);
      unique.push(item);
    });
    if (!unique.length) return;
    const kept = new Set(pageImages.pathsStillReferenced(db, unique));
    const comicsRoot = path.join(__dirname, 'uploads', 'comics');
    let removed = 0;
    let skipped = 0;
    unique.forEach((item) => {
      if (kept.has(item)) return;
      const full = uploadPaths.resolveComicUpload(comicsRoot, comicId, item);
      if (!full) {
        skipped += 1;
        return;
      }
      try {
        fs.unlinkSync(full);
        removed += 1;
      } catch (err) {
        skipped += 1;
      }
    });
    if (removed) console.log('Upload cleanup removed ' + removed + ' file(s)');
    if (skipped) console.log('Upload cleanup skipped ' + skipped + ' path(s)');
  } catch (err) {
    console.warn('Upload cleanup skipped');
  }
}

function choiceImageForComic(value, comicId, pageId) {
  const parsed = uploadPaths.normalizeChoiceImageUrl(value, comicId);
  if (!parsed.ok) {
    const stored = pageId == null ? [] : db.prepare('SELECT choice_image FROM choices WHERE from_page_id = ?').all(pageId).map((row) => row.choice_image);
    return uploadPaths.acceptLegacyChoiceImage(
      value,
      comicId,
      stored,
      path.join(__dirname, 'uploads', 'comics')
    );
  }
  if (!parsed.url) return { ok: true, url: null };
  const pageHit = db.prepare(`
    SELECT 1 FROM pages WHERE comic_id = ? AND image_path = ? LIMIT 1
  `).get(comicId, parsed.url);
  const imageHit = db.prepare(`
    SELECT 1 FROM page_images pi
    JOIN pages p ON p.id = pi.page_id
    WHERE p.comic_id = ? AND pi.image_path = ?
    LIMIT 1
  `).get(comicId, parsed.url);
  const choiceHit = db.prepare(`
    SELECT 1 FROM choices ch
    JOIN pages p ON p.id = ch.from_page_id
    WHERE p.comic_id = ? AND ch.choice_image = ?
    LIMIT 1
  `).get(comicId, parsed.url);
  const coverHit = db.prepare('SELECT 1 FROM comics WHERE id = ? AND cover_image = ? LIMIT 1').get(comicId, parsed.url);
  if (!pageHit && !imageHit && !choiceHit && !coverHit) {
    return { ok: false, error: uploadPaths.CHOICE_IMAGE_ERROR };
  }
  return { ok: true, url: parsed.url };
}

async function storeInspectedImage(file, comicId, inspected) {
  const filename = generateImageFilename(file.originalname, inspected.ext);
  const key = `comics/${comicId}/${filename}`;
  await storageService.upload(file.buffer, key);
  return {
    key: key,
    image_path: storageService.getPublicUrl(key),
    width: inspected.info.width,
    height: inspected.info.height,
  };
}

// Middleware to resolve comicId for choice routes (since route is /pages/:pageId not /comics/:comicId)
function resolveComicForChoice(req, res, next) {
  if (!req.params.comicId && req.params.pageId) {
    const fromPage = db.prepare('SELECT comic_id FROM pages WHERE id = ?').get(req.params.pageId);
    if (fromPage && fromPage.comic_id) {
      req.params.comicId = fromPage.comic_id;
    }
  }
  next();
}

// Grants credits or a story purchase from a paid Checkout Session.
// Throws on a real failure so the webhook can return 500 and Stripe will retry.
// Retries are safe: top-ups are unique per PaymentIntent, and purchases are
// UNIQUE(user_id, comic_id). The creator-earning insert is skipped when that
// stripe_full row already exists, and a leftover pending row is marked paid.
function fulfillCheckoutSession(session) {
  const meta = session.metadata || {};

  if (meta.type === 'credit_topup' && meta.user_id) {
    if (session.amount_total == null) throw new Error('Checkout session missing amount_total');
    const pi = paymentIntentFromSession(session) || session.id;
    const result = credits.grantTopup(db, parseInt(meta.user_id, 10), session.amount_total, pi);
    if (result.reversed) {
      console.log(`Credit top-up skipped; payment ${pi} was reversed`);
    } else if (result.already) {
      console.log(`Credit top-up already recorded for payment ${pi}`);
    } else {
      console.log(`Credit top-up user ${meta.user_id}: +${result.credits_granted} credits (paid ${session.amount_total})`);
    }
    return;
  }

  if (meta.type === 'full_story' && meta.comic_id && meta.buyer_id) {
    if (session.amount_total == null) throw new Error('Checkout session missing amount_total');
    const pi = paymentIntentFromSession(session);
    const result = credits.fulfillFullStoryPurchase(db, {
      buyerId: meta.buyer_id,
      comicId: meta.comic_id,
      amountCents: session.amount_total,
      paymentIntent: pi,
    });
    if (result.reversed) {
      console.log(`Full story purchase skipped; payment ${pi || session.id} was reversed`);
    } else {
      console.log(`Full story purchase user ${meta.buyer_id} comic ${meta.comic_id} paid ${session.amount_total}`);
    }
    return;
  }

  if (meta.userId) {
    db.prepare(`
      UPDATE users SET is_premium = 1, subscription_status = 'active' WHERE id = ?
    `).run(meta.userId);
    console.log(`User ${meta.userId} upgraded to premium`);
  }
}

// Stripe webhook needs raw body — register before express.json()
app.post('/api/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(400).send('Webhook not configured');
  }

  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message || err);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object;
    const meta = session.metadata || {};
    const waitsForPayment = meta.type === 'credit_topup' || meta.type === 'full_story';
    if (waitsForPayment && session.payment_status !== 'paid') {
      console.log(`Checkout ${session.id} ${event.type} payment_status=${session.payment_status || 'missing'}; not fulfilling`);
    } else {
      try {
        fulfillCheckoutSession(session);
      } catch (e) {
        console.error(`Checkout fulfillment failed for ${session.id}:`, e.message || e);
        return res.status(500).send('Fulfillment failed');
      }
    }
  }

  if (event.type === 'customer.subscription.deleted') {
    const subscription = event.data.object;
    const user = db.prepare('SELECT id FROM users WHERE stripe_customer_id = ?').get(subscription.customer);
    if (user) {
      db.prepare(`
        UPDATE users SET is_premium = 0, subscription_status = 'canceled' WHERE id = ?
      `).run(user.id);
    }
  }

  if (event.type === 'charge.refunded') {
    const charge = event.data.object;
    const pi = typeof charge.payment_intent === 'string'
      ? charge.payment_intent
      : charge.payment_intent?.id;
    if (!charge.refunded) {
      console.log(`Partial refund on charge ${charge.id} payment_intent=${pi || 'none'} amount_refunded=${charge.amount_refunded}. Purchase, credits, and creator earnings were left unchanged.`);
    } else if (!pi) {
      console.log(`Full refund on charge ${charge.id} has no payment_intent. Nothing reversed.`);
    } else {
      try {
        const result = credits.reverseStripePayment(db, pi, `charge.refunded ${charge.id}`);
        console.log(`charge.refunded ${charge.id} payment_intent=${pi} matched=${result.matched} already=${!!result.already} earnings_reversed=${result.earnings_reversed || 0} shortfall_cents=${result.shortfall_cents || 0}`);
        if (result.earnings_already_paid_or_processing) {
          console.log(`charge.refunded ${charge.id}: ${result.earnings_already_paid_or_processing} creator earning(s) were already paid or in a payout. Marked reversed in the database only. This handler does not create a Stripe transfer reversal.`);
        }
        if (result.shortfall_cents) {
          console.log(`charge.refunded ${charge.id}: buyer credit balance is short ${result.shortfall_cents} cents because some of those credits were already spent.`);
        }
      } catch (e) {
        console.error(`Refund reversal failed for charge ${charge.id}:`, e.message || e);
        return res.status(500).send('Reversal failed');
      }
    }
  }

  if (event.type === 'charge.dispute.created') {
    const dispute = event.data.object;
    const pi = typeof dispute.payment_intent === 'string'
      ? dispute.payment_intent
      : dispute.payment_intent?.id;
    if (!pi) {
      console.log(`Dispute ${dispute.id} has no payment_intent. Nothing reversed.`);
    } else {
      try {
        const result = credits.reverseStripePayment(db, pi, `charge.dispute.created ${dispute.id} reason=${dispute.reason || 'unknown'}`);
        console.log(`charge.dispute.created ${dispute.id} payment_intent=${pi} reason=${dispute.reason || 'unknown'} amount=${dispute.amount} matched=${result.matched} already=${!!result.already} earnings_reversed=${result.earnings_reversed || 0}`);
        console.log(`Dispute ${dispute.id}: purchase or credits were reversed. Winning the dispute does not restore them.`);
        if (result.earnings_already_paid_or_processing) {
          console.log(`Dispute ${dispute.id}: ${result.earnings_already_paid_or_processing} creator earning(s) were already paid or in a payout. Marked reversed in the database only. This handler does not create a Stripe transfer reversal.`);
        }
      } catch (e) {
        console.error(`Dispute reversal failed for ${dispute.id}:`, e.message || e);
        return res.status(500).send('Reversal failed');
      }
    }
  }

  res.json({ received: true });
});

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Secure session configuration
const sessionSecret = process.env.SESSION_SECRET || 'dev-only-change-this-in-production';
// Ensure data directory exists for session store
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

app.use(session({
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  store: new SQLiteStore({
    db: 'sessions.db',
    dir: dataDir,
    table: 'sessions'
  }),
  cookie: {
    maxAge: 1000 * 60 * 60 * 24 * 7, // default 7 days (overridden by rememberMe)
    httpOnly: true,
    // Secure cookies only work over HTTPS. Using them on http://droplet-ip
    // makes login/signup appear broken (session never sticks).
    secure: appUrlIsHttps,
    sameSite: 'lax'
  }
}));

// Homepage, story pages, sitemap, and /about must be registered before static
// so express.static does not serve the empty index or a stale sitemap.
const publicDir = path.join(__dirname, 'public');
const indexPath = path.join(publicDir, 'index.html');
publicPages.mountEarlyRoutes(app, { db, indexPath });
app.use(express.static(publicDir));

// Serve uploads only for local storage (PoC). Cloud storage will use CDN URLs.
if (!process.env.STORAGE_TYPE || process.env.STORAGE_TYPE === 'local') {
  app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
}

// === EMAIL ===
// Transports live in services/mail.js (Mailtrap, Resend, SMTP, or Ethereal).

async function sendVerificationEmail(email, token) {
  const verifyUrl = `${APP_URL}/verify?token=${token}`;
  const html = `
    <div style="font-family: system-ui, sans-serif; max-width: 520px; margin: 0 auto; padding: 20px;">
      <h2>Welcome to Pick Your Path Stories!</h2>
      <p>Please verify your email address to activate your account:</p>
      <p style="margin: 24px 0;">
        <a href="${verifyUrl}" style="background:#3b82f6;color:white;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;">
          Verify Email Address
        </a>
      </p>
      <p style="color:#64748b;font-size:14px;">Or copy this link:<br>${verifyUrl}</p>
      <p style="color:#64748b;font-size:14px;">This link expires in 24 hours.</p>
    </div>
  `;

  await sendEmail(email, 'Verify your email for Pick Your Path Stories', html);
  console.log(`\n✅ Verification email sent to ${email}`);
  console.log('   If using Ethereal/Mailtrap, check the link in your server console or the test inbox.\n');
}

async function sendPasswordResetEmail(email, token) {
  const resetUrl = `${APP_URL}/reset-password?token=${token}`;
  const html = `
    <div style="font-family: system-ui, sans-serif; max-width: 520px; margin: 0 auto; padding: 20px;">
      <h2>Reset your password</h2>
      <p>You requested a password reset for your Pick Your Path Stories account.</p>
      <p style="margin: 24px 0;">
        <a href="${resetUrl}" style="background:#3b82f6;color:white;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;">
          Reset Password
        </a>
      </p>
      <p style="color:#64748b;font-size:14px;">Or copy this link:<br>${resetUrl}</p>
      <p style="color:#64748b;font-size:14px;">This link expires in 1 hour. If you didn't request this, ignore this email.</p>
    </div>
  `;

  await sendEmail(email, 'Reset your password - Pick Your Path Stories', html);
  console.log(`\n✅ Password reset email sent to ${email}`);
  console.log('   If using Ethereal/Mailtrap, check the link in your server console or the test inbox.\n');
}

async function sendStoryApprovedEmail(email, comicTitle, comicId, notes = '') {
  const safeTitle = escapeHtml(comicTitle);
  const safeNotes = escapeHtml(notes);
  const homeUrl = escapeHtml(String(APP_URL || '').replace(/\/+$/, '') + '/');
  const html = `
    <div style="font-family: system-ui, sans-serif; max-width: 520px; margin: 0 auto; padding: 20px;">
      <h2>🎉 Your story has been approved!</h2>
      <p>Great news — <strong>${safeTitle}</strong> has passed review and is ready to publish.</p>
      ${notes ? `<p><strong>Editor notes:</strong><br>${safeNotes}</p>` : ''}
      <p>To make it live, go to <strong>My Stories</strong>, find this story's card, and click <strong>Publish</strong>.</p>
      <p><a href="${homeUrl}">Open PYPStories</a></p>
      <p style="color:#64748b;font-size:14px;">Thank you for creating on Pick Your Path Stories!</p>
    </div>
  `;
  await sendEmail(email, `Your story "${subjectText(comicTitle)}" has been approved`, html);
  console.log(`\n✅ Approval notification sent to ${email} for "${comicTitle}"`);
}

async function sendStoryChangesRequestedEmail(email, comicTitle, comicId, notes = '') {
  const safeTitle = escapeHtml(comicTitle);
  const safeNotes = escapeHtml(notes);
  const html = `
    <div style="font-family: system-ui, sans-serif; max-width: 520px; margin: 0 auto; padding: 20px;">
      <h2>📝 Changes requested for your story</h2>
      <p>Your story <strong>${safeTitle}</strong> has been reviewed. The editor has requested some changes before it can be published.</p>
      ${notes ? `<p><strong>Editor notes:</strong><br>${safeNotes}</p>` : ''}
      <p>Please update your story and re-submit it for review when ready.</p>
      <p style="color:#64748b;font-size:14px;">Thank you!</p>
    </div>
  `;
  await sendEmail(email, `Changes requested for "${subjectText(comicTitle)}"`, html);
  console.log(`\n✅ Changes requested notification sent to ${email} for "${comicTitle}"`);
}

// === AUTH HELPERS ===
function requireAuth(req, res, next) {
  if (req.session && req.session.userId) return next();
  return res.status(401).json({ error: 'Not logged in' });
}

function getCurrentUser(req) {
  if (!req.session.userId) return null;
  const user = db.prepare(`
    SELECT id, email, username, email_verified, is_premium, subscription_status, created_at, role,
           stripe_account_id, stripe_customer_id, credit_balance_cents
    FROM users WHERE id = ?
  `).get(req.session.userId);
  return user || null;
}

function requireVerified(req, res, next) {
  const user = getCurrentUser(req);
  if (user && user.email_verified) return next();
  return res.status(403).json({ error: 'Please verify your email address first' });
}

// SQLite may return numbers while session ids are sometimes strings — never use !== alone
function sameUserId(a, b) {
  return a != null && b != null && Number(a) === Number(b);
}

function requireEditor(req, res, next) {
  const user = getCurrentUser(req);
  if (user && (user.role === 'editor' || user.role === 'admin')) {
    return next();
  }
  return res.status(403).json({ error: 'Editor or admin access required' });
}

function requireAdmin(req, res, next) {
  const user = getCurrentUser(req);
  if (user && user.role === 'admin') {
    return next();
  }
  return res.status(403).json({ error: 'Admin access required' });
}

/** Best-effort remove a file that already resolved inside one comic's upload folder. */
function tryDeleteUploadUrl(url, comicId) {
  if (!url || typeof url !== 'string' || comicId == null) return;
  try {
    const full = uploadPaths.resolveComicUpload(path.join(__dirname, 'uploads', 'comics'), comicId, url);
    if (!full) return;
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch (e) {
    console.warn('Upload cleanup skipped');
  }
}

/**
 * Any content change after approval/publish invalidates marketplace approval.
 * Drops story to draft (off Browse if it was live) so creator must Submit for Review again.
 * Returns true if status changed.
 */
function invalidateComicReviewOnEdit(comicId) {
  const comic = db.prepare('SELECT id, status FROM comics WHERE id = ?').get(comicId);
  if (!comic) return false;
  if (!['published', 'approved', 'submitted', 'in_review'].includes(comic.status)) {
    return false;
  }
  db.prepare(`
    UPDATE comics
    SET status = 'draft',
        reviewed_by = NULL,
        review_notes = NULL
    WHERE id = ?
  `).run(comicId);
  return true;
}

function userHasFullAccess(userId, comicId) {
  if (userId == null || comicId == null) return false;
  const comic = db.prepare('SELECT user_id, reviewed_by, status FROM comics WHERE id = ?').get(comicId);
  if (!comic) return false;
  if (Number(comic.user_id) === Number(userId)) return true;
  // Reviewer who claimed it for review gets full access (bypass paywall)
  if (comic.reviewed_by && Number(comic.reviewed_by) === Number(userId)) {
    return true;  // covers in_review, and even if status changed while reviewing
  }
  const purchase = db.prepare(`
    SELECT 1 FROM purchases WHERE user_id = ? AND comic_id = ?
  `).get(userId, comicId);
  if (purchase) return true;

  // Full access if every paid chapter is unlocked (or there are no paid chapters)
  const paidChapters = db.prepare(`
    SELECT id FROM chapters WHERE comic_id = ? AND price_cents > 0
  `).all(comicId);
  if (paidChapters.length > 0) {
    const unlocked = db.prepare(`
      SELECT COUNT(*) as c FROM chapter_unlocks
      WHERE user_id = ? AND comic_id = ? AND chapter_id IN (
        SELECT id FROM chapters WHERE comic_id = ? AND price_cents > 0
      )
    `).get(userId, comicId, comicId);
    if (unlocked && unlocked.c >= paidChapters.length) return true;
  }
  return false;
}

/** True if user bought full story or any chapter — permanent library license (live edition). */
function userHasPurchasedAccess(userId, comicId) {
  if (userId == null || comicId == null) return false;
  const full = db.prepare(`
    SELECT 1 FROM purchases WHERE user_id = ? AND comic_id = ?
  `).get(userId, comicId);
  if (full) return true;
  const ch = db.prepare(`
    SELECT 1 FROM chapter_unlocks WHERE user_id = ? AND comic_id = ? LIMIT 1
  `).get(userId, comicId);
  return !!ch;
}

function userHasLibrarySave(userId, comicId) {
  if (userId == null || comicId == null) return false;
  return !!db.prepare(`
    SELECT 1 FROM library_saves WHERE user_id = ? AND comic_id = ?
  `).get(userId, comicId);
}

/**
 * Can view comic metadata + pages (live edition).
 * Published for everyone; else owner / reviewer / editor / purchaser / saved (even if unpublished).
 */
function userCanViewComic(req, comic) {
  if (!comic) return false;
  if (comic.status === 'published') return true;
  const currentUser = getCurrentUser(req);
  if (!currentUser) return false;
  if (sameUserId(currentUser.id, comic.user_id)) return true;
  if (currentUser.role === 'editor' || currentUser.role === 'admin') return true;
  if (comic.reviewed_by && sameUserId(currentUser.id, comic.reviewed_by)) return true;
  if (userHasPurchasedAccess(currentUser.id, comic.id)) return true;
  if (userHasLibrarySave(currentUser.id, comic.id)) return true;
  return false;
}

function recordReadingHistory(userId, comicId) {
  if (userId == null || comicId == null) return;
  db.prepare(`
    INSERT INTO reading_history (user_id, comic_id, last_read_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(user_id, comic_id) DO UPDATE SET last_read_at = datetime('now')
  `).run(userId, comicId);
}

// === AUTH ROUTES ===

// Apply rate limiting to auth endpoints
app.post('/api/register', authLimiter, async (req, res) => {
  const { email, password, username } = req.body;

  // Validation
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  // Basic email validation
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address' });
  }

  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long' });
  }

  // Check if email already exists
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase());
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }

  // Username: format + blocklist (brand / reserved / abuse)
  const nameCheck = validateUsername(username);
  if (!nameCheck.ok) {
    return res.status(400).json({ error: nameCheck.error });
  }
  const cleanUsername = nameCheck.username;

  if (cleanUsername) {
    const usernameExists = db.prepare(
      'SELECT id FROM users WHERE lower(username) = lower(?)'
    ).get(cleanUsername);
    if (usernameExists) {
      return res.status(409).json({ error: 'Username is already taken' });
    }
  }

  const hash = bcrypt.hashSync(password, 12); // Increased rounds for security

  // Generate verification token
  const verificationToken = crypto.randomBytes(32).toString('hex');
  const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); // 24 hours

  const result = db.prepare(`
    INSERT INTO users (email, username, password_hash, verification_token, verification_expires, email_verified)
    VALUES (?, ?, ?, ?, ?, 0)
  `).run(email.toLowerCase(), cleanUsername, hash, verificationToken, verificationExpires);

  const userId = result.lastInsertRowid;

  // Send verification email. The account still exists if this fails.
  let emailSent = false;
  try {
    await sendVerificationEmail(email, verificationToken);
    db.prepare('UPDATE users SET verification_sent_at = ? WHERE id = ?').run(new Date().toISOString(), userId);
    emailSent = true;
  } catch (emailErr) {
    console.error('Failed to send verification email:', emailErr);
    // Continue anyway - user can request resend
  }

  // Do NOT log the user in until verified
  res.json(verificationMessages.registerResult(email, emailSent));
});

app.post('/api/login', authLimiter, (req, res) => {
  const { email, password, rememberMe } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());
  
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  if (!user.email_verified) {
    return res.status(403).json({ 
      error: 'Please verify your email address before logging in. Check your inbox and spam/junk folder.',
      requiresVerification: true,
      email: user.email 
    });
  }

  // Regenerate session for security
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'Session error' });

    req.session.userId = user.id;

    // Set cookie duration based on rememberMe
    // Default: 7 days; Remember me: 30 days
    const days = rememberMe ? 30 : 7;
    req.session.cookie.maxAge = 1000 * 60 * 60 * 24 * days;

    req.session.save((saveErr) => {
      if (saveErr) return res.status(500).json({ error: 'Session save error' });

      res.json({ 
        success: true, 
        user: { 
          id: user.id, 
          email: user.email, 
          username: user.username,
          email_verified: !!user.email_verified 
        } 
      });
    });
  });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

app.get('/api/me', (req, res) => {
  const user = getCurrentUser(req);
  res.json({ user });
});

// Email verification endpoint
app.post('/api/verify-email', async (req, res) => {
  const { token } = req.body;

  if (!token) {
    return res.status(400).json({ error: 'Verification token is required' });
  }

  const user = db.prepare(`
    SELECT * FROM users 
    WHERE verification_token = ? AND verification_expires > datetime('now')
  `).get(token);

  if (!user) {
    return res.status(400).json({ error: 'Invalid or expired verification link' });
  }

  db.prepare(`
    UPDATE users 
    SET email_verified = 1, verification_token = NULL, verification_expires = NULL 
    WHERE id = ?
  `).run(user.id);

  // Auto-login after successful verification
  req.session.userId = user.id;

  res.json({ 
    success: true, 
    message: 'Email verified successfully!',
    user: { 
      id: user.id, 
      email: user.email, 
      username: user.username,
      email_verified: true 
    }
  });
});

// Resend verification email
app.post('/api/resend-verification', authLimiter, async (req, res) => {
  const { email } = req.body;

  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());
  const plan = verificationMessages.planResend(user, Date.now());
  if (!plan.send) return res.json(plan.body);

  // Generate new token
  const verificationToken = crypto.randomBytes(32).toString('hex');
  const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const sentAt = new Date().toISOString();

  db.prepare(`
    UPDATE users SET verification_token = ?, verification_expires = ?, verification_sent_at = ? WHERE id = ?
  `).run(verificationToken, verificationExpires, sentAt, user.id);

  try {
    await sendVerificationEmail(user.email, verificationToken);
  } catch (err) {
    console.error('Failed to send resend verification email:', err.message || err);
    return res.status(502).json({
      error: 'Could not send verification email. Please try again in a few minutes or contact support.',
    });
  }

  res.json(plan.body);
});

// Get current verification status
app.get('/api/verification-status', (req, res) => {
  const user = getCurrentUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Not logged in' });
  }
  res.json({ email_verified: !!user.email_verified, email: user.email });
});

// === PASSWORD RESET ===

app.post('/api/forgot-password', authLimiter, async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Email is required' });

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());
  // Always return success to avoid user enumeration
  if (!user) {
    return res.json({ success: true, message: 'If an account exists, a reset link has been sent.' });
  }

  const resetToken = crypto.randomBytes(32).toString('hex');
  const resetExpires = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 hour

  db.prepare(`
    UPDATE users SET password_reset_token = ?, password_reset_expires = ? WHERE id = ?
  `).run(resetToken, resetExpires, user.id);

  try {
    await sendPasswordResetEmail(user.email, resetToken);
  } catch (e) {
    console.error('Failed to send reset email', e);
  }

  res.json({ success: true, message: 'If an account exists, a reset link has been sent.' });
});

app.post('/api/reset-password', authLimiter, async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) {
    return res.status(400).json({ error: 'Token and new password required' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const user = db.prepare(`
    SELECT * FROM users 
    WHERE password_reset_token = ? AND password_reset_expires > datetime('now')
  `).get(token);

  if (!user) {
    return res.status(400).json({ error: 'Invalid or expired reset link' });
  }

  const hash = bcrypt.hashSync(password, 12);
  db.prepare(`
    UPDATE users 
    SET password_hash = ?, password_reset_token = NULL, password_reset_expires = NULL 
    WHERE id = ?
  `).run(hash, user.id);

  res.json({ success: true, message: 'Password reset successfully. You can now log in.' });
});

// Change password for logged-in user (requires knowing current password)
app.post('/api/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword, confirmNewPassword } = req.body;

  if (!currentPassword || !newPassword || !confirmNewPassword) {
    return res.status(400).json({ error: 'All fields are required' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }
  if (newPassword !== confirmNewPassword) {
    return res.status(400).json({ error: 'New passwords do not match' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);
  if (!user || !bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: 'New password must be different from the current password' });
  }

  const hash = bcrypt.hashSync(newPassword, 12);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);

  res.json({ success: true, message: 'Password changed successfully.' });
});

// === STRIPE PAYMENTS (Premium access) ===

app.post('/api/create-checkout-session', requireAuth, async (req, res) => {
  if (!stripe) {
    return res.status(500).json({ error: 'Payments not configured' });
  }

  const user = getCurrentUser(req);
  if (!user) return res.status(401).json({ error: 'Not logged in' });

  try {
    let customerId = user.stripe_customer_id;

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        metadata: { userId: user.id }
      });
      customerId = customer.id;
      db.prepare('UPDATE users SET stripe_customer_id = ? WHERE id = ?').run(customerId, user.id);
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: 'Premium Membership',
              description: 'Unlock unlimited story creation and premium features on Pick Your Path Stories',
            },
            unit_amount: 999, // $9.99
            recurring: { interval: 'month' },
          },
          quantity: 1,
        },
      ],
      success_url: `${APP_URL}/?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${APP_URL}/`,
      metadata: { userId: user.id }
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error('Stripe error:', err);
    res.status(500).json({ error: 'Failed to create checkout session' });
  }
});

// Get current subscription status
app.get('/api/subscription', requireAuth, (req, res) => {
  const user = getCurrentUser(req);
  res.json({
    is_premium: !!user.is_premium,
    subscription_status: user.subscription_status || 'none'
  });
});

// === CREDITS (1 credit = $0.01) ===

app.get('/api/credits/balance', requireAuth, (req, res) => {
  const balance = credits.getBalance(db, req.session.userId);
  res.json({
    balance_cents: balance,
    balance_dollars: (balance / 100).toFixed(2),
    min_topup_cents: credits.CREDIT_MIN_TOPUP_CENTS,
    bonus_threshold_cents: credits.CREDIT_BONUS_THRESHOLD_CENTS,
    bonus_rate: credits.CREDIT_BONUS_RATE,
  });
});

app.get('/api/credits/packages', (req, res) => {
  res.json({
    packages: credits.CREDIT_PACKAGES.map(p => {
      const info = credits.packageInfo(p.cents);
      return {
        ...p,
        credits_granted: info.credits_granted,
        bonus_credits: info.bonus_credits,
        label_detail: info.bonus_credits > 0
          ? `${p.label} → $${(info.credits_granted / 100).toFixed(2)} credits (includes 10% bonus)`
          : `${p.label} → $${(info.credits_granted / 100).toFixed(2)} credits`,
      };
    }),
    note: 'Stripe processing fees are absorbed by the platform. You receive full face value in credits (plus bonus when eligible).',
    rule_text: credits.bonusRuleText(),
  });
});

app.get('/api/credits/ledger', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT id, delta_cents, balance_after, kind, note, comic_id, chapter_id, created_at
    FROM credit_ledger
    WHERE user_id = ?
    ORDER BY id DESC
    LIMIT 50
  `).all(req.session.userId);
  res.json(rows);
});

// Stripe Checkout top-up — buyer pays package amount; fees absorbed by platform
app.post('/api/credits/topup', requireAuth, requireVerified, async (req, res) => {
  if (!stripe) return res.status(500).json({ error: 'Payments not configured' });

  const packageCents = Math.round(Number(req.body.package_cents) || 0);
  const allowed = credits.CREDIT_PACKAGES.some(p => p.cents === packageCents);
  if (!allowed || packageCents < credits.CREDIT_MIN_TOPUP_CENTS) {
    return res.status(400).json({ error: 'Invalid package. Minimum top-up is $5.' });
  }

  const info = credits.packageInfo(packageCents);
  const user = getCurrentUser(req);

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: user.email,
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: 'PYPStories Credits',
            description: info.bonus_credits > 0
              ? `$${(packageCents / 100).toFixed(2)} + 10% bonus = $${(info.credits_granted / 100).toFixed(2)} credits`
              : `$${(info.credits_granted / 100).toFixed(2)} in credits (1 credit = $0.01)`,
          },
          unit_amount: packageCents,
        },
        quantity: 1,
      }],
      success_url: `${APP_URL}/?credits=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${APP_URL}/?credits=cancel`,
      metadata: {
        type: 'credit_topup',
        user_id: String(req.session.userId),
        package_cents: String(packageCents),
        credits_granted: String(info.credits_granted),
      },
    });
    res.json({ url: session.url, ...info });
  } catch (err) {
    console.error('Credit top-up error:', err);
    res.status(500).json({ error: 'Failed to start credit purchase' });
  }
});

// Dev / success-redirect fallback when webhooks are not configured
app.post('/api/credits/topup-complete', requireAuth, async (req, res) => {
  const { session_id } = req.body;
  if (!stripe || !session_id) {
    return res.status(400).json({ error: 'session_id required' });
  }
  try {
    const session = await stripe.checkout.sessions.retrieve(session_id);
    if (session.payment_status !== 'paid') {
      return res.status(400).json({ error: 'Payment not completed' });
    }
    if (session.metadata?.type !== 'credit_topup') {
      return res.status(400).json({ error: 'Not a credit top-up session' });
    }
    if (String(session.metadata.user_id) !== String(req.session.userId)) {
      return res.status(403).json({ error: 'Session does not belong to you' });
    }
    if (session.amount_total == null) {
      return res.status(400).json({ error: 'Payment amount missing' });
    }
    const result = credits.grantTopup(
      db,
      req.session.userId,
      session.amount_total,
      paymentIntentFromSession(session) || session.id
    );
    res.json({ success: true, ...result });
  } catch (e) {
    console.error('Top-up confirm failed:', e.message || e);
    res.status(500).json({ error: 'Could not complete top-up' });
  }
});

// Buy full story with credits (bundle / complete work, min $5.99)
app.post('/api/comics/:id/purchase-credits', requireAuth, requireVerified, (req, res) => {
  try {
    const result = credits.purchaseFullStoryWithCredits(db, req.session.userId, parseInt(req.params.id, 10));
    res.json({ success: true, ...result });
  } catch (e) {
    const msg = e.message || 'Purchase failed';
    const status = msg.includes('Insufficient') ? 400 : msg.includes('not found') ? 404 : 400;
    res.status(status).json({ error: msg });
  }
});

// Buy a comic outright via Stripe (full story / bundle only, min $5.99)
app.post('/api/comics/:id/purchase', requireAuth, async (req, res) => {
  if (!stripe) return res.status(500).json({ error: 'Payments not configured' });

  const comicId = req.params.id;
  const user = getCurrentUser(req);

  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic || !comic.price_cents || comic.price_cents < credits.FULL_STORY_MIN_CENTS) {
    return res.status(400).json({
      error: `Full stories/bundles must be at least $${(credits.FULL_STORY_MIN_CENTS / 100).toFixed(2)}. Use chapter pricing with credits for smaller amounts.`,
    });
  }
  const pageCount = db.prepare('SELECT COUNT(*) as cnt FROM pages WHERE comic_id = ?').get(comicId).cnt;
  if (pageCount < 8) {
    return res.status(400).json({ error: 'Paid stories must have at least 8 pages for quality.' });
  }

  const creator = db.prepare('SELECT * FROM users WHERE id = ?').get(comic.user_id);
  if (!creator || !creator.stripe_account_id) {
    return res.status(400).json({ error: 'Creator has not set up payouts yet' });
  }

  if (Number(comic.user_id) === Number(req.session.userId)) {
    return res.json({ success: true, message: 'You own this comic' });
  }

  const already = db.prepare('SELECT 1 FROM purchases WHERE user_id = ? AND comic_id = ?').get(req.session.userId, comicId);
  if (already) return res.json({ success: true, message: 'Already purchased' });

  try {
    const total = comic.price_cents;

    // Approved split: Stripe fee from total, then platform 15% (10% after $2k creator volume) of net
    const stripeFee = Math.round(total * 0.029) + 30;
    const net = Math.max(0, total - stripeFee);
    const platformRate = credits.getPlatformRate(db, comic.user_id);
    const platformFee = Math.round(net * platformRate);

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: user.email,
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: { name: comic.title, description: 'Full story / bundle — Pick Your Path Stories' },
          unit_amount: total,
        },
        quantity: 1,
      }],
      success_url: `${APP_URL}/?purchased=${comicId}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${APP_URL}/`,
      payment_intent_data: {
        application_fee_amount: platformFee,
        transfer_data: {
          destination: creator.stripe_account_id,
        },
      },
      metadata: {
        type: 'full_story',
        comic_id: String(comicId),
        buyer_id: String(req.session.userId),
        platform_fee: String(platformFee),
        creator_id: String(comic.user_id),
      }
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error('Purchase error:', err);
    res.status(500).json({ error: 'Failed to create purchase session' });
  }
});

function paymentIntentFromSession(session) {
  if (!session || !session.payment_intent) return null;
  return typeof session.payment_intent === 'string'
    ? session.payment_intent
    : session.payment_intent.id || null;
}

// Success-redirect fallback. The browser calls this after Checkout; it must
// not grant access unless Stripe says this session was paid by this user.
app.post('/api/comics/:id/purchase-complete', requireAuth, async (req, res) => {
  const { session_id } = req.body || {};
  if (!stripe || !session_id) {
    return res.status(400).json({ error: 'session_id required' });
  }
  try {
    const session = await stripe.checkout.sessions.retrieve(session_id);
    if (session.payment_status !== 'paid') {
      return res.status(400).json({ error: 'Payment not completed' });
    }
    if (session.metadata?.type !== 'full_story') {
      return res.status(400).json({ error: 'Not a story purchase session' });
    }
    if (String(session.metadata.buyer_id) !== String(req.session.userId)) {
      return res.status(403).json({ error: 'Session does not belong to you' });
    }
    if (String(session.metadata.comic_id) !== String(req.params.id)) {
      return res.status(400).json({ error: 'Session does not match this story' });
    }
    if (session.amount_total == null) {
      return res.status(400).json({ error: 'Payment amount missing' });
    }
    const result = credits.fulfillFullStoryPurchase(db, {
      buyerId: req.session.userId,
      comicId: req.params.id,
      amountCents: session.amount_total,
      paymentIntent: paymentIntentFromSession(session),
    });
    if (result.reversed) {
      return res.status(400).json({ error: 'This payment was refunded or disputed' });
    }
    res.json({ success: true, ...result });
  } catch (e) {
    console.error('Purchase confirm failed:', e.message || e);
    res.status(500).json({ error: 'Could not record purchase' });
  }
});

// === CHAPTERS ===

app.get('/api/comics/:id/chapters', (req, res) => {
  const comicId = req.params.id;
  const rows = db.prepare(`
    SELECT id, comic_id, title, sort_order, price_cents, created_at
    FROM chapters WHERE comic_id = ?
    ORDER BY sort_order ASC, id ASC
  `).all(comicId);

  let unlocked = new Set();
  let hasFull = false;
  if (req.session.userId) {
    hasFull = !!db.prepare(`
      SELECT 1 FROM purchases WHERE user_id = ? AND comic_id = ?
    `).get(req.session.userId, comicId);
    const unlocks = db.prepare(`
      SELECT chapter_id FROM chapter_unlocks WHERE user_id = ? AND comic_id = ?
    `).all(req.session.userId, comicId);
    unlocked = new Set(unlocks.map(u => u.chapter_id));
  }

  res.json(rows.map(ch => ({
    ...ch,
    price: ch.price_cents ? (ch.price_cents / 100).toFixed(2) : null,
    unlocked: hasFull || unlocked.has(ch.id) || !ch.price_cents,
  })));
});

app.post('/api/comics/:id/chapters', requireAuth, requireVerified, (req, res) => {
  const comicId = parseInt(req.params.id, 10);
  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic || !sameUserId(comic.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not your comic' });
  }
  const titleCheck = validateContentText(req.body.title, {
    field: 'Chapter title',
    allowEmpty: false,
    minLen: 1,
    maxLen: 200,
  });
  if (!titleCheck.ok) {
    return res.status(400).json({ error: titleCheck.error, code: titleCheck.code });
  }

  let price_cents = Math.max(0, Math.round(parseFloat(req.body.price || 0) * 100));
  // Chapters can be free or any positive cent amount (e.g. $0.99); full-story min does not apply
  const maxOrder = db.prepare(`
    SELECT COALESCE(MAX(sort_order), 0) as m FROM chapters WHERE comic_id = ?
  `).get(comicId).m;

  const result = db.prepare(`
    INSERT INTO chapters (comic_id, title, sort_order, price_cents)
    VALUES (?, ?, ?, ?)
  `).run(comicId, titleCheck.text, maxOrder + 1, price_cents);
  invalidateComicReviewOnEdit(comicId);

  const chapter = db.prepare('SELECT * FROM chapters WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json(chapter);
});

app.patch('/api/chapters/:id', requireAuth, requireVerified, (req, res) => {
  const chapter = db.prepare(`
    SELECT ch.*, c.user_id as owner_id FROM chapters ch
    JOIN comics c ON c.id = ch.comic_id WHERE ch.id = ?
  `).get(req.params.id);
  if (!chapter || chapter.owner_id !== req.session.userId) {
    return res.status(403).json({ error: 'Not allowed' });
  }

  const updates = [];
  const values = [];
  if (req.body.title !== undefined) {
    const titleCheck = validateContentText(req.body.title, {
      field: 'Chapter title',
      allowEmpty: false,
      minLen: 1,
      maxLen: 200,
    });
    if (!titleCheck.ok) {
      return res.status(400).json({ error: titleCheck.error, code: titleCheck.code });
    }
    updates.push('title = ?');
    values.push(titleCheck.text);
  }
  if (req.body.price !== undefined) {
    updates.push('price_cents = ?');
    values.push(Math.max(0, Math.round(parseFloat(req.body.price) * 100)));
  }
  if (req.body.sort_order !== undefined) {
    updates.push('sort_order = ?');
    values.push(parseInt(req.body.sort_order, 10) || 0);
  }
  if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
  values.push(chapter.id);
  db.prepare(`UPDATE chapters SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  invalidateComicReviewOnEdit(chapter.comic_id);
  res.json(db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapter.id));
});

app.delete('/api/chapters/:id', requireAuth, requireVerified, (req, res) => {
  const chapter = db.prepare(`
    SELECT ch.*, c.user_id as owner_id FROM chapters ch
    JOIN comics c ON c.id = ch.comic_id WHERE ch.id = ?
  `).get(req.params.id);
  if (!chapter || chapter.owner_id !== req.session.userId) {
    return res.status(403).json({ error: 'Not allowed' });
  }
  db.prepare('DELETE FROM chapters WHERE id = ?').run(chapter.id);
  invalidateComicReviewOnEdit(chapter.comic_id);
  res.json({ success: true });
});

app.post('/api/chapters/:id/unlock', requireAuth, requireVerified, (req, res) => {
  try {
    const result = credits.unlockChapterWithCredits(db, req.session.userId, parseInt(req.params.id, 10));
    res.json({ success: true, ...result });
  } catch (e) {
    const msg = e.message || 'Unlock failed';
    const status = msg.includes('Insufficient') ? 400 : 400;
    res.status(status).json({ error: msg });
  }
});

// === CREATOR EARNINGS / PAYOUTS ===

app.get('/api/creator/earnings', requireAuth, (req, res) => {
  const summary = credits.getEarningsSummary(db, req.session.userId);
  const recent = db.prepare(`
    SELECT id, comic_id, chapter_id, gross_cents, platform_fee_cents, creator_cents,
           source, status, available_at, paid_at, created_at
    FROM creator_earnings
    WHERE creator_id = ?
    ORDER BY id DESC
    LIMIT 40
  `).all(req.session.userId);
  res.json({ summary, recent });
});

app.post('/api/creator/payout', requireAuth, requireVerified, async (req, res) => {
  try {
    const result = await credits.requestPayout(db, stripe, req.session.userId);
    res.json({ success: true, ...result });
  } catch (e) {
    const mapped = credits.payoutClientError(e);
    if (mapped) {
      // Raw Stripe details stay in the server log. The response is generic.
      console.error(
        mapped.httpStatus === 202 ? 'Payout left in processing:' : 'Payout Stripe error:',
        e.type || '',
        e.code || '',
        e.statusCode || '',
        e.requestId || '',
        e.message || e
      );
      return res.status(mapped.httpStatus).json(mapped.body);
    }
    res.status(400).json({ error: e.message || 'Payout failed' });
  }
});

// Explicit admin recovery for payouts stuck in processing. Does not run on its own
// and does not create a Stripe transfer.
app.get('/api/admin/payouts/stuck', requireAuth, requireAdmin, (req, res) => {
  res.json(credits.listStuckPayouts(db));
});

app.post('/api/admin/payouts/:id/reconcile', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await credits.reconcileStuckPayout(db, stripe, parseInt(req.params.id, 10));
    res.json({ success: true, ...result });
  } catch (e) {
    console.error('Payout reconcile failed:', e.message || e);
    res.status(400).json({ error: e.message || 'Reconcile failed' });
  }
});

function notificationError(res, err) {
  const status = err && err.status;
  if (status === 400 || status === 403 || status === 404) {
    return res.status(status).json({ error: err.message });
  }
  console.error('Notification request failed');
  return res.status(500).json({ error: 'Could not complete that request' });
}

app.get('/api/admin/notifications/users', requireAuth, requireAdmin, (req, res) => {
  try {
    res.json({ users: notifications.searchUsers(db, req.query.q) });
  } catch (err) {
    notificationError(res, err);
  }
});

app.post('/api/admin/notifications', requireAuth, requireAdmin, adminNotifyLimiter, (req, res) => {
  try {
    const admin = getCurrentUser(req);
    const created = notifications.createNotification(db, admin, req.body || {});
    console.log('Admin notification sent', {
      admin_id: admin && admin.id,
      user_id: created.user_id,
      notification_id: created.id,
    });
    res.status(201).json({ notification: created });
  } catch (err) {
    notificationError(res, err);
  }
});

app.get('/api/notifications', requireAuth, (req, res) => {
  res.json(notifications.listForUser(db, req.session.userId));
});

app.post('/api/notifications/read-all', requireAuth, (req, res) => {
  res.json(notifications.markAllRead(db, req.session.userId));
});

app.post('/api/notifications/:id/read', requireAuth, (req, res) => {
  try {
    res.json(notifications.markRead(db, req.session.userId, req.params.id));
  } catch (err) {
    notificationError(res, err);
  }
});

// Footer contact form. Spam checks live in contact-guard; this passes the session user.
app.post('/api/contact', contactLimiter, (req, res) => {
  const sender = getCurrentUser(req);
  contactGuard.handleContactPost(req, res, {
    db,
    userId: sender ? sender.id : null,
    ip: String(req.ip || req.headers['x-forwarded-for'] || '').slice(0, 80),
    sendEmail,
  }).catch((err) => {
    console.error('Contact handler failed:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Could not save your message. Please try again.' });
    }
  });
});

// Recent contact messages. Admin only. Replies go out as in-site notices.
app.get('/api/admin/contact-messages', requireAuth, requireAdmin, (req, res) => {
  contactMessages.handleList(req, res, { db, user: getCurrentUser(req) });
});

// Public client config (AdSense IDs are meant to be public in page source)
app.get('/api/public-config', (req, res) => {
  const client = (process.env.ADSENSE_CLIENT_ID || '').trim();
  const slot = (process.env.ADSENSE_SLOT_ID || '').trim();
  const enabled = process.env.ADSENSE_ENABLED !== 'false' && !!client && !!slot;
  res.json({
    adsense: {
      enabled,
      client,
      slot,
    },
    // YouTube watch/share/embed URL or bare video id — shown on Create New Story
    tutorialVideoUrl: (process.env.TUTORIAL_VIDEO_URL || '').trim(),
    uploads: {
      formats: ALLOWED_IMAGE_TYPES,
      max_mb: MAX_IMAGE_BYTES / (1024 * 1024),
      max_files: MAX_BULK_FILES,
      max_batch_mb: MAX_BULK_TOTAL_BYTES / (1024 * 1024),
      max_page_images: pageImages.MAX_IMAGES_PER_PAGE,
    },
  });
});

// === COMICS ROUTES ===

// Browse / search comics
app.get('/api/comics', (req, res) => {
  const { q = '', genre = '', sort = 'new', author = '' } = req.query;
  const currentUserId = req.session.userId || 0;
  const isMy = req.query.my === '1' && currentUserId;
  // Exact creator filter for share links: /search/username → ?author=
  const authorFilter = String(author || '').trim();

  let sql = `
    SELECT c.*, u.username as author,
      (SELECT COUNT(*) FROM pages WHERE comic_id = c.id) as page_count,
      c.status,
      (SELECT AVG(stars * 1.0) FROM story_ratings WHERE comic_id = c.id AND chapter_id = 0) as avg_rating,
      (SELECT COUNT(*) FROM story_ratings WHERE comic_id = c.id AND chapter_id = 0) as rating_count,
      (SELECT COUNT(*) FROM story_comments WHERE comic_id = c.id) as comment_count
    FROM comics c
    JOIN users u ON u.id = c.user_id
  `;
  const params = [];

  if (isMy) {
    sql += ` WHERE c.user_id = ? `;
    params.push(currentUserId);
  } else {
    sql += ` WHERE c.status = 'published' `;
  }

  if (authorFilter) {
    sql += ` AND u.username IS NOT NULL AND LOWER(u.username) = LOWER(?) `;
    params.push(authorFilter);
  }

  if (q) {
    sql += ` AND (c.title LIKE ? OR c.description LIKE ? OR u.username LIKE ?)`;
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (genre && genre !== 'All') {
    sql += ` AND c.genre = ?`;
    params.push(genre);
  }

  if (sort === 'popular') {
    sql += ` ORDER BY c.view_count DESC, c.created_at DESC`;
  } else if (sort === 'rating') {
    sql += ` ORDER BY avg_rating DESC NULLS LAST, rating_count DESC, c.created_at DESC`;
  } else if (sort === 'price') {
    sql += ` ORDER BY c.price_cents ASC, c.title COLLATE NOCASE ASC`;
  } else if (sort === 'title') {
    sql += ` ORDER BY c.title COLLATE NOCASE ASC`;
  } else {
    // new
    sql += ` ORDER BY c.submitted_at DESC, c.created_at DESC`;
  }

  let comics;
  try {
    comics = db.prepare(sql).all(...params);
  } catch (e) {
    // Older SQLite without NULLS LAST
    if (sort === 'rating') {
      sql = sql.replace(' ORDER BY avg_rating DESC NULLS LAST, rating_count DESC, c.created_at DESC',
        ' ORDER BY (avg_rating IS NULL), avg_rating DESC, rating_count DESC, c.created_at DESC');
      comics = db.prepare(sql).all(...params);
    } else {
      throw e;
    }
  }
  comics.forEach(c => {
    c.price = c.price_cents ? (c.price_cents / 100).toFixed(2) : null;
    c.avg_rating = c.avg_rating != null ? Math.round(Number(c.avg_rating) * 10) / 10 : null;
    c.rating_count = Number(c.rating_count) || 0;
    c.comment_count = Number(c.comment_count) || 0;
    c.view_count = Number(c.view_count) || 0;
    // Fallback thumbnail: first page image if no cover uploaded
    if (!c.cover_image) {
      const first = db.prepare(`
        SELECT image_path FROM pages
        WHERE comic_id = ? AND image_path IS NOT NULL AND image_path != ''
        ORDER BY is_start DESC, id ASC
        LIMIT 1
      `).get(c.id);
      if (first && first.image_path) c.cover_image = first.image_path;
    }
    c.offline_copy_included = offlineDownload.offlineCopyIncluded(c) ? 1 : 0;
    delete c.next_comic_id;
  });
  res.json(comics);
});

// Get single comic + pages summary
app.get('/api/comics/:id', (req, res) => {
  const currentUser = getCurrentUser(req);
  const comic = db.prepare(`
    SELECT c.*, u.username as author, u.stripe_account_id
    FROM comics c JOIN users u ON u.id = c.user_id
    WHERE c.id = ?
  `).get(req.params.id);

  if (!comic) return res.status(404).json({ error: 'Comic not found' });

  if (!userCanViewComic(req, comic)) {
    return res.status(403).json({ error: 'Not available' });
  }

  const isOwner = currentUser && sameUserId(currentUser.id, comic.user_id);
  const isPurchaser = currentUser && userHasPurchasedAccess(currentUser.id, comic.id);
  comic.library_access = !!(isOwner || isPurchaser);
  comic.purchased = !!(currentUser && userHasPurchasedAccess(currentUser.id, comic.id));

  comic.view_count = Number(comic.view_count) || 0;

  const pages = db.prepare('SELECT id, is_start FROM pages WHERE comic_id = ? ORDER BY id').all(comic.id);
  comic.pageCount = pages.length;
  comic.hasStart = pages.some(p => p.is_start);
  comic.price = comic.price_cents ? (comic.price_cents / 100).toFixed(2) : null;
  const nextPublished = nextComic.publishedNextComic(db, comic);
  delete comic.next_comic_id;
  if (nextPublished) comic.next_comic = nextPublished;
  comic.offline_copy_included = offlineDownload.offlineCopyIncluded(comic) ? 1 : 0;

  const ratingRow = db.prepare(`
    SELECT AVG(stars * 1.0) as avg_rating, COUNT(*) as rating_count
    FROM story_ratings WHERE comic_id = ? AND chapter_id = 0
  `).get(comic.id);
  comic.avg_rating = ratingRow && ratingRow.avg_rating != null
    ? Math.round(Number(ratingRow.avg_rating) * 10) / 10
    : null;
  comic.rating_count = ratingRow ? (Number(ratingRow.rating_count) || 0) : 0;
  comic.comment_count = db.prepare(
    `SELECT COUNT(*) as n FROM story_comments WHERE comic_id = ?`
  ).get(comic.id).n || 0;

  if (currentUser) {
    const mine = db.prepare(`
      SELECT stars FROM story_ratings
      WHERE user_id = ? AND comic_id = ? AND chapter_id = 0
    `).get(currentUser.id, comic.id);
    comic.my_rating = mine ? mine.stars : null;
  } else {
    comic.my_rating = null;
  }

  res.json(comic);
});

app.post('/api/comics/:id/view', (req, res) => {
  const comic = db.prepare('SELECT id, user_id, status, view_count FROM comics WHERE id = ?').get(req.params.id);
  if (!comic) return res.status(404).json({ error: 'Comic not found' });
  if (!userCanViewComic(req, comic)) {
    return res.status(403).json({ error: 'Not available' });
  }
  const viewer = getCurrentUser(req);
  const plan = viewCount.viewSessionPlan(comic, viewer, req.session);
  let count = Number(comic.view_count) || 0;
  if (plan.count) {
    db.prepare('UPDATE comics SET view_count = view_count + 1 WHERE id = ?').run(comic.id);
    if (!Array.isArray(req.session.viewedComicIds)) req.session.viewedComicIds = [];
    req.session.viewedComicIds.push(Number(comic.id));
    count += 1;
  }
  res.json({ view_count: count });
});

// Ratings + comments for a story (and optional chapter via ?chapter_id=)
app.get('/api/comics/:id/feedback', (req, res) => {
  const comicId = parseInt(req.params.id, 10);
  const comic = db.prepare('SELECT id, status, user_id FROM comics WHERE id = ?').get(comicId);
  if (!comic) return res.status(404).json({ error: 'Not found' });

  if (!userCanViewComic(req, comic)) {
    return res.status(403).json({ error: 'Not available' });
  }
  const currentUser = getCurrentUser(req);

  let chapterId = parseInt(req.query.chapter_id, 10);
  if (Number.isNaN(chapterId) || chapterId < 0) chapterId = 0;

  const storyAgg = db.prepare(`
    SELECT AVG(stars * 1.0) as avg_rating, COUNT(*) as rating_count
    FROM story_ratings WHERE comic_id = ? AND chapter_id = 0
  `).get(comicId);

  const chapterAgg = chapterId > 0
    ? db.prepare(`
        SELECT AVG(stars * 1.0) as avg_rating, COUNT(*) as rating_count
        FROM story_ratings WHERE comic_id = ? AND chapter_id = ?
      `).get(comicId, chapterId)
    : null;

  let my_rating = null;
  if (currentUser) {
    const mine = db.prepare(`
      SELECT stars FROM story_ratings
      WHERE user_id = ? AND comic_id = ? AND chapter_id = ?
    `).get(currentUser.id, comicId, chapterId);
    my_rating = mine ? mine.stars : null;
  }

  // chapter_id=0 → all comments for story; otherwise filter to that chapter
  const commentRows = chapterId === 0
    ? db.prepare(`
        SELECT sc.id, sc.body, sc.chapter_id, sc.created_at, sc.user_id,
               COALESCE(NULLIF(u.username, ''), 'Reader') as username
        FROM story_comments sc
        JOIN users u ON u.id = sc.user_id
        WHERE sc.comic_id = ?
        ORDER BY sc.created_at DESC
        LIMIT 100
      `).all(comicId)
    : db.prepare(`
        SELECT sc.id, sc.body, sc.chapter_id, sc.created_at, sc.user_id,
               COALESCE(NULLIF(u.username, ''), 'Reader') as username
        FROM story_comments sc
        JOIN users u ON u.id = sc.user_id
        WHERE sc.comic_id = ? AND sc.chapter_id = ?
        ORDER BY sc.created_at DESC
        LIMIT 100
      `).all(comicId, chapterId);

  res.json({
    comic_id: comicId,
    chapter_id: chapterId,
    story: {
      avg_rating: storyAgg && storyAgg.avg_rating != null
        ? Math.round(Number(storyAgg.avg_rating) * 10) / 10
        : null,
      rating_count: Number(storyAgg && storyAgg.rating_count) || 0,
    },
    chapter: chapterAgg
      ? {
          avg_rating: chapterAgg.avg_rating != null
            ? Math.round(Number(chapterAgg.avg_rating) * 10) / 10
            : null,
          rating_count: Number(chapterAgg.rating_count) || 0,
        }
      : null,
    my_rating,
    comments: commentRows,
  });
});

app.post('/api/comics/:id/rate', requireAuth, requireVerified, (req, res) => {
  const comicId = parseInt(req.params.id, 10);
  const comic = db.prepare('SELECT id, status FROM comics WHERE id = ?').get(comicId);
  if (!comic) return res.status(404).json({ error: 'Not found' });
  if (comic.status !== 'published') {
    return res.status(400).json({ error: 'Only published stories can be rated' });
  }

  const stars = parseInt(req.body.stars, 10);
  if (!stars || stars < 1 || stars > 5) {
    return res.status(400).json({ error: 'Rating must be 1–5 stars' });
  }

  let chapterId = parseInt(req.body.chapter_id, 10);
  if (Number.isNaN(chapterId) || chapterId < 0) chapterId = 0;
  if (chapterId > 0) {
    const ch = db.prepare('SELECT id FROM chapters WHERE id = ? AND comic_id = ?').get(chapterId, comicId);
    if (!ch) return res.status(400).json({ error: 'Invalid chapter' });
  }

  db.prepare(`
    INSERT INTO story_ratings (user_id, comic_id, chapter_id, stars, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, comic_id, chapter_id) DO UPDATE SET
      stars = excluded.stars,
      updated_at = datetime('now')
  `).run(req.session.userId, comicId, chapterId, stars);

  const agg = db.prepare(`
    SELECT AVG(stars * 1.0) as avg_rating, COUNT(*) as rating_count
    FROM story_ratings WHERE comic_id = ? AND chapter_id = ?
  `).get(comicId, chapterId);

  res.json({
    success: true,
    my_rating: stars,
    chapter_id: chapterId,
    avg_rating: agg && agg.avg_rating != null ? Math.round(Number(agg.avg_rating) * 10) / 10 : stars,
    rating_count: Number(agg && agg.rating_count) || 1,
  });
});

app.post('/api/comics/:id/comments', requireAuth, requireVerified, (req, res) => {
  const comicId = parseInt(req.params.id, 10);
  const comic = db.prepare('SELECT id, status FROM comics WHERE id = ?').get(comicId);
  if (!comic) return res.status(404).json({ error: 'Not found' });
  if (comic.status !== 'published') {
    return res.status(400).json({ error: 'Only published stories can be commented on' });
  }

  const textCheck = validatePublicText(req.body.body, {
    field: 'Comment',
    minLen: 2,
    maxLen: 2000,
  });
  if (!textCheck.ok) {
    return res.status(400).json({ error: textCheck.error });
  }
  const body = String(req.body.body || '').trim();

  let chapterId = parseInt(req.body.chapter_id, 10);
  if (Number.isNaN(chapterId) || chapterId < 0) chapterId = 0;
  if (chapterId > 0) {
    const ch = db.prepare('SELECT id FROM chapters WHERE id = ? AND comic_id = ?').get(chapterId, comicId);
    if (!ch) return res.status(400).json({ error: 'Invalid chapter' });
  }

  const result = db.prepare(`
    INSERT INTO story_comments (user_id, comic_id, chapter_id, body)
    VALUES (?, ?, ?, ?)
  `).run(req.session.userId, comicId, chapterId, body);

  const user = getCurrentUser(req);
  res.status(201).json({
    id: result.lastInsertRowid,
    body,
    chapter_id: chapterId,
    created_at: new Date().toISOString(),
    user_id: req.session.userId,
    username: (user && user.username) || 'Reader',
  });
});

app.delete('/api/comments/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM story_comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const user = getCurrentUser(req);
  const isAdmin = user && (user.role === 'admin' || user.role === 'editor');
  if (!sameUserId(row.user_id, req.session.userId) && !isAdmin) {
    return res.status(403).json({ error: 'Not your comment' });
  }
  db.prepare('DELETE FROM story_comments WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// Check if current user has purchased this comic
// Creators always have access to their own comics
app.get('/api/comics/:id/purchased', requireAuth, (req, res) => {
  const comicId = req.params.id;
  const userId = req.session.userId;

  if (userHasFullAccess(userId, comicId)) {
    return res.json({ purchased: true });
  }

  // Fallback (though userHasFullAccess already checks purchases)
  const purchase = db.prepare(`
    SELECT 1 FROM purchases WHERE user_id = ? AND comic_id = ?
  `).get(userId, comicId);
  res.json({ purchased: !!purchase });
});

// Self-contained offline copy. Allowed only when the creator turned downloads on
// and the requester bought the story, owns it, or is an admin.
app.get('/api/comics/:id/offline', requireAuth, async (req, res) => {
  try {
    const current = getCurrentUser(req);
    const result = await offlineDownload.prepareOfflineDownload(db, {
      user: current ? { id: current.id, role: current.role, username: current.username } : null,
      comicId: parseInt(req.params.id, 10),
      uploadsRoot: path.join(__dirname, 'uploads', 'comics'),
    });
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    res.set(result.headers);
    await offlineDownload.streamOfflineHtml(res, result.story, result.buyerName);
  } catch (err) {
    if (!(err && err.code === 'CLIENT_CLOSED')) {
      console.error('Offline download failed', err && (err.code || err.name));
    }
    if (!res.headersSent) res.status(500).json({ error: 'Could not build the offline copy' });
    else res.destroy(err);
  }
});

// My Library — purchased + saved free + previously read (filter via ?filter=)
// filter: all | purchased | saved | read
app.get('/api/me/library', requireAuth, (req, res) => {
  const userId = req.session.userId;
  const filter = String(req.query.filter || 'all').toLowerCase();
  const allowed = new Set(['all', 'purchased', 'saved', 'read']);
  const mode = allowed.has(filter) ? filter : 'all';

  let idSql;
  if (mode === 'purchased') {
    idSql = `
      SELECT comic_id FROM purchases WHERE user_id = ?
      UNION
      SELECT comic_id FROM chapter_unlocks WHERE user_id = ?
    `;
  } else if (mode === 'saved') {
    idSql = `SELECT comic_id FROM library_saves WHERE user_id = ?`;
  } else if (mode === 'read') {
    idSql = `SELECT comic_id FROM reading_history WHERE user_id = ?`;
  } else {
    idSql = `
      SELECT comic_id FROM purchases WHERE user_id = ?
      UNION
      SELECT comic_id FROM chapter_unlocks WHERE user_id = ?
      UNION
      SELECT comic_id FROM library_saves WHERE user_id = ?
      UNION
      SELECT comic_id FROM reading_history WHERE user_id = ?
    `;
  }

  const idParams =
    mode === 'purchased' ? [userId, userId]
    : mode === 'all' ? [userId, userId, userId, userId]
    : [userId];

  const rows = db.prepare(`
    SELECT
      c.id,
      c.title,
      c.description,
      c.genre,
      c.cover_image,
      c.status,
      c.price_cents,
      c.allow_download,
      c.view_count,
      c.created_at,
      u.username as author,
      (SELECT COUNT(*) FROM pages WHERE comic_id = c.id) as page_count,
      CASE WHEN EXISTS (
        SELECT 1 FROM purchases p WHERE p.user_id = ? AND p.comic_id = c.id
      ) THEN 1 ELSE 0 END as has_full_purchase,
      (SELECT COUNT(*) FROM chapter_unlocks cu WHERE cu.user_id = ? AND cu.comic_id = c.id) as chapter_unlock_count,
      CASE WHEN EXISTS (
        SELECT 1 FROM library_saves ls WHERE ls.user_id = ? AND ls.comic_id = c.id
      ) THEN 1 ELSE 0 END as is_saved,
      CASE WHEN EXISTS (
        SELECT 1 FROM reading_history rh WHERE rh.user_id = ? AND rh.comic_id = c.id
      ) THEN 1 ELSE 0 END as is_read,
      (SELECT rh.last_read_at FROM reading_history rh WHERE rh.user_id = ? AND rh.comic_id = c.id) as last_read_at,
      (
        SELECT MAX(t.acquired_at) FROM (
          SELECT p.purchased_at as acquired_at FROM purchases p
            WHERE p.user_id = ? AND p.comic_id = c.id
          UNION ALL
          SELECT cu.created_at as acquired_at FROM chapter_unlocks cu
            WHERE cu.user_id = ? AND cu.comic_id = c.id
          UNION ALL
          SELECT ls.created_at as acquired_at FROM library_saves ls
            WHERE ls.user_id = ? AND ls.comic_id = c.id
          UNION ALL
          SELECT rh.last_read_at as acquired_at FROM reading_history rh
            WHERE rh.user_id = ? AND rh.comic_id = c.id
        ) t
      ) as sort_at
    FROM comics c
    JOIN users u ON u.id = c.user_id
    WHERE c.id IN (${idSql})
    ORDER BY sort_at DESC, c.id DESC
  `).all(userId, userId, userId, userId, userId, userId, userId, userId, userId, ...idParams);

  const counts = {
    all: db.prepare(`
      SELECT COUNT(*) as n FROM (
        SELECT comic_id FROM purchases WHERE user_id = ?
        UNION
        SELECT comic_id FROM chapter_unlocks WHERE user_id = ?
        UNION
        SELECT comic_id FROM library_saves WHERE user_id = ?
        UNION
        SELECT comic_id FROM reading_history WHERE user_id = ?
      )
    `).get(userId, userId, userId, userId).n,
    purchased: db.prepare(`
      SELECT COUNT(*) as n FROM (
        SELECT comic_id FROM purchases WHERE user_id = ?
        UNION
        SELECT comic_id FROM chapter_unlocks WHERE user_id = ?
      )
    `).get(userId, userId).n,
    saved: db.prepare(`SELECT COUNT(*) as n FROM library_saves WHERE user_id = ?`).get(userId).n,
    read: db.prepare(`SELECT COUNT(*) as n FROM reading_history WHERE user_id = ?`).get(userId).n,
  };

  res.json({
    filter: mode,
    counts,
    items: rows.map((c) => {
      let cover = c.cover_image;
      if (!cover) {
        const first = db.prepare(`
          SELECT image_path FROM pages
          WHERE comic_id = ? AND image_path IS NOT NULL AND image_path != ''
          ORDER BY id ASC LIMIT 1
        `).get(c.id);
        if (first && first.image_path) cover = first.image_path;
      }
      const purchased = !!(c.has_full_purchase || c.chapter_unlock_count > 0);
      return {
        id: c.id,
        title: c.title,
        description: c.description,
        genre: c.genre,
        cover_image: cover,
        status: c.status,
        on_marketplace: c.status === 'published',
        price: c.price_cents ? (c.price_cents / 100).toFixed(2) : null,
        page_count: c.page_count || 0,
        view_count: c.view_count || 0,
        author: c.author,
        purchased,
        allow_download: c.allow_download ? 1 : 0,
        can_download_offline: !!(c.allow_download && c.has_full_purchase),
        access: c.has_full_purchase ? 'full' : (c.chapter_unlock_count > 0 ? 'chapter' : null),
        chapter_unlock_count: c.chapter_unlock_count || 0,
        saved: !!c.is_saved,
        previously_read: !!c.is_read,
        last_read_at: c.last_read_at,
        sort_at: c.sort_at,
      };
    }),
  });
});

// Save a free (or any accessible) published story to My Library
app.post('/api/me/library/save/:comicId', requireAuth, (req, res) => {
  const userId = req.session.userId;
  const comicId = parseInt(req.params.comicId, 10);
  const comic = db.prepare('SELECT id, status, price_cents, user_id FROM comics WHERE id = ?').get(comicId);
  if (!comic) return res.status(404).json({ error: 'Story not found' });
  if (comic.status !== 'published' && !userCanViewComic(req, comic)) {
    return res.status(403).json({ error: 'Story not available' });
  }
  // Prefer free saves; still allow save if already purchased (no-op useful for UX)
  db.prepare(`
    INSERT OR IGNORE INTO library_saves (user_id, comic_id, created_at)
    VALUES (?, ?, datetime('now'))
  `).run(userId, comicId);
  res.json({ success: true, saved: true });
});

app.delete('/api/me/library/save/:comicId', requireAuth, (req, res) => {
  const userId = req.session.userId;
  const comicId = parseInt(req.params.comicId, 10);
  db.prepare(`DELETE FROM library_saves WHERE user_id = ? AND comic_id = ?`).run(userId, comicId);
  res.json({ success: true, saved: false });
});

// Record that the user opened this story in the reader (Previously Read)
app.post('/api/me/library/read/:comicId', requireAuth, (req, res) => {
  const userId = req.session.userId;
  const comicId = parseInt(req.params.comicId, 10);
  const comic = db.prepare('SELECT id, user_id, reviewed_by, status FROM comics WHERE id = ?').get(comicId);
  if (!comic) return res.status(404).json({ error: 'Story not found' });
  if (!userCanViewComic(req, comic)) {
    return res.status(403).json({ error: 'Not available' });
  }
  recordReadingHistory(userId, comicId);
  res.json({ success: true });
});

// Library status for a single comic (for info modal Save button)
app.get('/api/me/library/status/:comicId', requireAuth, (req, res) => {
  const userId = req.session.userId;
  const comicId = parseInt(req.params.comicId, 10);
  res.json({
    purchased: userHasPurchasedAccess(userId, comicId),
    saved: userHasLibrarySave(userId, comicId),
    previously_read: !!db.prepare(`
      SELECT 1 FROM reading_history WHERE user_id = ? AND comic_id = ?
    `).get(userId, comicId),
  });
});

// Get how many sample choices the (logged-in) user has used on this comic (now limited to the first choice)
app.get('/api/comics/:id/sample-progress', requireAuth, (req, res) => {
  const comicId = req.params.id;
  const userId = req.session.userId;

  if (userHasFullAccess(userId, comicId)) {
    return res.json({ choicesUsed: 0 });
  }

  const row = db.prepare(`
    SELECT choices_used FROM comic_sample_uses 
    WHERE user_id = ? AND comic_id = ?
  `).get(userId, comicId);
  res.json({ choicesUsed: row ? row.choices_used : 0 });
});

// Record that the user made one sample choice (increments the free sample counter; sample is now just the first page + its choices)
app.post('/api/comics/:id/sample-choice', requireAuth, (req, res) => {
  const comicId = req.params.id;
  const userId = req.session.userId;

  // If already purchased or is reviewer/owner, no need to count samples
  if (userHasFullAccess(userId, comicId)) {
    return res.json({ choicesUsed: 0, purchased: true });
  }

  const purchased = db.prepare(`
    SELECT 1 FROM purchases WHERE user_id = ? AND comic_id = ?
  `).get(userId, comicId);
  if (purchased) {
    return res.json({ choicesUsed: 0, purchased: true });
  }

  // Only count for priced comics
  const comic = db.prepare('SELECT price_cents FROM comics WHERE id = ?').get(comicId);
  if (!comic || !comic.price_cents) {
    return res.json({ choicesUsed: 0 });
  }

  // Increment (or initialize)
  db.prepare(`
    INSERT INTO comic_sample_uses (user_id, comic_id, choices_used)
    VALUES (?, ?, 1)
    ON CONFLICT(user_id, comic_id) DO UPDATE SET 
      choices_used = choices_used + 1,
      updated_at = CURRENT_TIMESTAMP
  `).run(userId, comicId);

  const row = db.prepare(`
    SELECT choices_used FROM comic_sample_uses 
    WHERE user_id = ? AND comic_id = ?
  `).get(userId, comicId);

  res.json({ choicesUsed: row ? row.choices_used : 0 });
});


// Create a new comic (only verified users)
app.post('/api/comics', requireAuth, requireVerified, (req, res) => {
  const { title, description = '', genre = 'Other', price = 0 } = req.body;
  if (!title) return res.status(400).json({ error: 'Title is required' });

  const titleCheck = validateContentText(title, {
    field: 'Story title',
    allowEmpty: false,
    minLen: 1,
    maxLen: 200,
  });
  if (!titleCheck.ok) {
    return res.status(400).json({ error: titleCheck.error, code: titleCheck.code });
  }
  const descCheck = validateContentText(description, {
    field: 'Story description',
    maxLen: 5000,
  });
  if (!descCheck.ok) {
    return res.status(400).json({ error: descCheck.error, code: descCheck.code });
  }

  const price_cents = Math.max(0, Math.round(parseFloat(price) * 100));
  if (price_cents > 0 && price_cents < credits.FULL_STORY_MIN_CENTS) {
    return res.status(400).json({
      error: `Full story / bundle minimum is $${(credits.FULL_STORY_MIN_CENTS / 100).toFixed(2)}. Use $0 for free, or sell chapters (e.g. $0.99) with credits.`,
    });
  }

  // Always create as draft — never accept a client-supplied status
  const result = db.prepare(`
    INSERT INTO comics (user_id, title, description, genre, price_cents, status)
    VALUES (?, ?, ?, ?, ?, 'draft')
  `).run(req.session.userId, titleCheck.text, descCheck.text, genre, price_cents);

  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json(comic);
});

// Update comic details (e.g. price) — status cannot be changed here
app.post('/api/comics/:id', requireAuth, requireVerified, (req, res) => {
  const comicId = req.params.id;
  const { title, description, genre, price, status } = req.body;

  if (status !== undefined) {
    return res.status(400).json({
      error: 'Cannot change story status here. Submit for review, then publish after approval.',
    });
  }

  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic || !sameUserId(comic.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not your comic' });
  }

  let updates = [];
  let values = [];
  const nextDetails = {};

  if (title !== undefined) {
    const titleCheck = validateContentText(title, {
      field: 'Story title',
      allowEmpty: false,
      minLen: 1,
      maxLen: 200,
    });
    if (!titleCheck.ok) {
      return res.status(400).json({ error: titleCheck.error, code: titleCheck.code });
    }
    nextDetails.title = titleCheck.text;
  }
  if (description !== undefined) {
    const descCheck = validateContentText(description, {
      field: 'Story description',
      maxLen: 5000,
    });
    if (!descCheck.ok) {
      return res.status(400).json({ error: descCheck.error, code: descCheck.code });
    }
    nextDetails.description = descCheck.text;
  }
  if (genre !== undefined) {
    nextDetails.genre = genre;
  }
  if (price !== undefined) {
    const price_cents = Math.max(0, Math.round(parseFloat(price) * 100));
    if (price_cents > 0 && price_cents < credits.FULL_STORY_MIN_CENTS) {
      return res.status(400).json({
        error: `Full story / bundle minimum is $${(credits.FULL_STORY_MIN_CENTS / 100).toFixed(2)}. Chapters can be priced lower.`,
      });
    }
    nextDetails.price_cents = price_cents;
  }

  const detailPlan = planComicDetailUpdate(comic, nextDetails);
  if (detailPlan.fields.title !== undefined) {
    updates.push('title = ?');
    values.push(detailPlan.fields.title);
  }
  if (detailPlan.fields.description !== undefined) {
    updates.push('description = ?');
    values.push(detailPlan.fields.description);
  }
  if (detailPlan.fields.genre !== undefined) {
    updates.push('genre = ?');
    values.push(detailPlan.fields.genre);
  }
  if (detailPlan.fields.price_cents !== undefined) {
    updates.push('price_cents = ?');
    values.push(detailPlan.fields.price_cents);
  }
  const contentChanged = detailPlan.contentChanged;

  if (req.body.next_comic_id !== undefined) {
    const parsed = nextComic.parseNextComicId(req.body.next_comic_id);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    if (parsed.present) {
      const nextCheck = nextComic.validateNextComic(db, comic, parsed.value);
      if (!nextCheck.ok) return res.status(400).json({ error: nextCheck.error });
      const storedNext = comic.next_comic_id == null ? null : Number(comic.next_comic_id);
      if (storedNext !== nextCheck.value) {
        updates.push('next_comic_id = ?');
        values.push(nextCheck.value);
      }
    }
  }

  if (req.body.allow_download !== undefined) {
    let downloadChange;
    try {
      downloadChange = offlineDownload.applyAllowDownloadChange(
        comic.allow_download,
        req.body.allow_download,
        req.body.allow_download_ack === true
      );
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    if (downloadChange.changed) {
      updates.push('allow_download = ?');
      values.push(downloadChange.value);
    }
  }

  if (updates.length === 0) {
    return res.json(comic); // no changes
  }

  values.push(comicId);
  db.prepare(`UPDATE comics SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  const reviewInvalidated = contentChanged ? invalidateComicReviewOnEdit(comicId) : false;

  const updated = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  updated.price = updated.price_cents ? (updated.price_cents / 100).toFixed(2) : null;
  updated.review_invalidated = reviewInvalidated;
  res.json(updated);
});

// Upload / replace cover (thumbnail for browse cards)
app.post('/api/comics/:id/cover', requireAuth, requireVerified, uploadSingle('cover'), async (req, res) => {
  const comicId = req.params.id;
  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic || !sameUserId(comic.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not your comic' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Cover image required' });
  }

  const inspected = inspectUpload(req.file);
  if (!inspected) {
    return res.status(400).json({ error: BAD_IMAGE_MESSAGE });
  }
  const filename = generateImageFilename(req.file.originalname, inspected.ext);
  const key = `comics/${comicId}/cover-${filename}`;
  await storageService.upload(req.file.buffer, key);
  const coverUrl = storageService.getPublicUrl(key);
  const previousCover = comic.cover_image;

  db.prepare('UPDATE comics SET cover_image = ? WHERE id = ?').run(coverUrl, comicId);
  if (previousCover && previousCover !== coverUrl) cleanupUnreferenced([previousCover], comicId);
  const reviewInvalidated = invalidateComicReviewOnEdit(comicId);

  const updated = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  updated.price = updated.price_cents ? (updated.price_cents / 100).toFixed(2) : null;
  updated.review_invalidated = reviewInvalidated;
  res.json(updated);
});

// === REVIEW WORKFLOW (Option A - Shared queue with claiming) ===

// Creator submits for review (full content scan first; fail → quarantine)
app.post('/api/comics/:id/submit', requireAuth, requireVerified, (req, res) => {
  const comicId = req.params.id;
  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic || !sameUserId(comic.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not your comic' });
  }
  if (
    comic.status !== 'draft' &&
    comic.status !== 'changes_requested' &&
    comic.status !== 'quarantined'
  ) {
    return res.status(400).json({
      error: 'Can only submit drafts, stories where changes were requested, or stories you fixed after quarantine',
    });
  }

  const bundle = loadComicContentBundle(comicId);
  const scan = scanStoryBundle(bundle || {});
  if (!scan.ok) {
    quarantineComic(comicId, 'Auto-quarantine on submit: ' + scan.error);
    return res.status(400).json({
      error: scan.error,
      code: 'CONTENT_FILTER',
      status: 'quarantined',
      issues: scan.issues,
    });
  }

  db.prepare(`
    UPDATE comics SET status = 'submitted', submitted_at = datetime('now'), review_notes = NULL
    WHERE id = ?
  `).run(comicId);
  res.json({ success: true, status: 'submitted' });
});

// Review queue for editors (includes auto-quarantined for visibility)
app.get('/api/admin/pending-stories', requireAuth, requireEditor, (req, res) => {
  const pending = db.prepare(`
    SELECT c.*, 
           u.username as author,
           (SELECT COUNT(*) FROM pages WHERE comic_id = c.id) as page_count,
           (SELECT username FROM users WHERE id = c.reviewed_by) as claimed_by
    FROM comics c
    JOIN users u ON u.id = c.user_id
    WHERE c.status IN ('submitted', 'in_review', 'quarantined')
    ORDER BY
      CASE c.status WHEN 'quarantined' THEN 0 WHEN 'submitted' THEN 1 ELSE 2 END,
      c.submitted_at ASC
  `).all();
  res.json(pending);
});

// Claim for review (Option A)
app.post('/api/admin/pending/:id/claim', requireAuth, requireEditor, (req, res) => {
  const comicId = req.params.id;
  const userId = req.session.userId;

  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic) return res.status(404).json({ error: 'Not found' });

  if (comic.status !== 'submitted' && !(comic.status === 'in_review' && comic.reviewed_by === userId)) {
    return res.status(400).json({ error: 'Cannot claim this story' });
  }

  db.prepare(`
    UPDATE comics SET status = 'in_review', reviewed_by = ?
    WHERE id = ?
  `).run(userId, comicId);

  res.json({ success: true });
});

// Editor submits decision
app.post('/api/admin/review', requireAuth, requireEditor, async (req, res) => {
  const { comicId, decision, notes = '' } = req.body;
  const userId = req.session.userId;

  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic || comic.reviewed_by !== userId) {
    return res.status(403).json({ error: 'You must claim this story to review it' });
  }

  let newStatus;
  if (decision === 'approve') newStatus = 'approved';
  else if (decision === 'changes_requested') newStatus = 'changes_requested';
  else return res.status(400).json({ error: 'Invalid decision' });

  db.prepare(`
    UPDATE comics SET status = ?, review_notes = ?, last_reviewed_at = datetime('now')
    WHERE id = ?
  `).run(newStatus, notes, comicId);

  // Send email notification to creator
  try {
    const owner = db.prepare(`
      SELECT u.email, c.title 
      FROM comics c 
      JOIN users u ON u.id = c.user_id 
      WHERE c.id = ?
    `).get(comicId);

    if (owner && owner.email) {
      if (newStatus === 'approved') {
        await sendStoryApprovedEmail(owner.email, owner.title, comicId, notes);
      } else if (newStatus === 'changes_requested') {
        await sendStoryChangesRequestedEmail(owner.email, owner.title, comicId, notes);
      }
    }
  } catch (emailErr) {
    console.error('Failed to send review notification email:', emailErr);
    // Don't fail the review if email fails
  }

  if (newStatus === 'approved') notifyStoryOwner(comic, 'approved', notes);
  else if (newStatus === 'changes_requested') notifyStoryOwner(comic, 'changes_requested', notes);

  res.json({ success: true, status: newStatus });
});

// Creator publishes after approval only (random creators cannot skip review)
app.post('/api/comics/:id/publish', requireAuth, requireVerified, (req, res) => {
  const comicId = req.params.id;
  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic || !sameUserId(comic.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not your comic' });
  }
  if (comic.status === 'quarantined') {
    return res.status(400).json({
      error: 'This story is quarantined by the content filter. Fix disallowed language, then re-submit for review.',
      code: 'CONTENT_FILTER',
      status: 'quarantined',
    });
  }
  if (comic.status !== 'approved') {
    return res.status(400).json({
      error: 'Story must be approved by an editor before publishing. Submit it for review first.',
    });
  }

  // Belt-and-suspenders: re-scan before going public
  const bundle = loadComicContentBundle(comicId);
  const scan = scanStoryBundle(bundle || {});
  if (!scan.ok) {
    quarantineComic(comicId, 'Auto-quarantine on publish: ' + scan.error);
    return res.status(400).json({
      error: scan.error,
      code: 'CONTENT_FILTER',
      status: 'quarantined',
      issues: scan.issues,
    });
  }

  db.prepare(`UPDATE comics SET status = 'published' WHERE id = ?`).run(comicId);
  notifyStoryOwner(comic, 'published');
  res.json({ success: true, status: 'published' });
});

// Unpublish: remove from Browse → draft (must Submit for Review again to republish).
// Owner: own story. Admin: any story.
app.post('/api/comics/:id/unpublish', requireAuth, requireVerified, (req, res) => {
  const comicId = req.params.id;
  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic) {
    return res.status(404).json({ error: 'Story not found' });
  }
  const user = getCurrentUser(req);
  const isOwner = sameUserId(comic.user_id, req.session.userId);
  const isAdmin = user && user.role === 'admin';
  if (!isOwner && !isAdmin) {
    return res.status(403).json({ error: 'Not allowed to unpublish this story' });
  }
  if (comic.status !== 'published') {
    return res.status(400).json({ error: 'Only published stories can be unpublished' });
  }
  db.prepare(`
    UPDATE comics
    SET status = 'draft',
        reviewed_by = NULL,
        review_notes = NULL
    WHERE id = ?
  `).run(comicId);
  res.json({ success: true, status: 'draft' });
});

// Admin soft-remove: quarantine (off Browse). Purchasers / unlocks keep access.
app.post('/api/comics/:id/admin-remove', requireAuth, requireAdmin, (req, res) => {
  const comicId = Number(req.params.id);
  const comic = db.prepare('SELECT * FROM comics WHERE id = ?').get(comicId);
  if (!comic) {
    return res.status(404).json({ error: 'Story not found' });
  }
  const note = String(req.body?.notes || 'Removed from Browse by admin. Purchasers retain access. Fix issues and re-submit for review if appropriate.')
    .slice(0, 2000);
  quarantineComic(comicId, note);
  res.json({ success: true, status: 'quarantined' });
});

// Legacy hard-delete route disabled — use admin-remove (quarantine) instead
app.delete('/api/comics/:id', requireAuth, requireAdmin, (req, res) => {
  return res.status(400).json({
    error: 'Hard delete is disabled. Use Remove from Browse (quarantine) so purchasers keep access.',
    code: 'USE_ADMIN_REMOVE',
  });
});

// === END REVIEW WORKFLOW ===

// === PAGES & CHOICES ===

// Full pages for buyers, creators, admins, and reviewers. Published paid
// stories otherwise return the free sample only.
app.get('/api/comics/:id/pages', (req, res) => {
  readAccess.handleComicPages(req, res, { db, user: getCurrentUser(req) });
});

// Upload a new page for a comic
app.post('/api/comics/:comicId/pages', requireAuth, requireVerified, uploadSingle('image'), async (req, res) => {
  try {
    const comicId = req.params.comicId;
    const { title = '', text_content = '', is_start = '0' } = req.body;

    // Verify ownership
    const comic = db.prepare('SELECT user_id FROM comics WHERE id = ?').get(comicId);
    if (!comic || !sameUserId(comic.user_id, req.session.userId)) {
      return res.status(403).json({ error: 'Not your comic' });
    }

    const titleCheck = validateContentText(title, { field: 'Page title', maxLen: 200 });
    if (!titleCheck.ok) {
      return res.status(400).json({ error: titleCheck.error, code: titleCheck.code });
    }
    const textCheck = validateContentText(text_content, { field: 'Page text', maxLen: 50000 });
    if (!textCheck.ok) {
      return res.status(400).json({ error: textCheck.error, code: textCheck.code });
    }

    let imagePath = null;
    let stored = null;
    if (req.file) {
      const inspected = inspectUpload(req.file);
      if (!inspected) {
        return res.status(400).json({ error: BAD_IMAGE_MESSAGE });
      }
      stored = await storeInspectedImage(req.file, comicId, inspected);
      imagePath = stored.image_path;
    }

    const result = db.prepare(`
      INSERT INTO pages (comic_id, title, image_path, text_content, is_start)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      comicId,
      titleCheck.text,
      imagePath,
      textCheck.text,
      is_start === '1' || is_start === 'true' ? 1 : 0
    );
    if (stored) {
      pageImages.appendImages(db, result.lastInsertRowid, [stored], { skipEnsure: true });
    }

    // If this is marked start, unmark any other starts
    if (is_start === '1' || is_start === 'true') {
      db.prepare('UPDATE pages SET is_start = 0 WHERE comic_id = ? AND id != ?')
        .run(comicId, result.lastInsertRowid);
    }

    invalidateComicReviewOnEdit(comicId);
    res.status(201).json(pageWithImages(result.lastInsertRowid));
  } catch (err) {
    console.error('Page upload failed:', err);
    res.status(500).json({ error: 'Server failed to save the image. Check disk permissions on uploads/.' });
  }
});

// Bulk upload multiple pages (for mass image uploads when creating/editing stories)
app.post('/api/comics/:comicId/pages/bulk', requireAuth, requireVerified, uploadArray('images', MAX_BULK_FILES), async (req, res) => {
  try {
    const comicId = req.params.comicId;
    const files = req.files || [];

    if (!files.length) {
      return res.status(400).json({ error: 'No images provided' });
    }

    // Total size safeguard for mass uploads
    const totalSize = files.reduce((sum, f) => sum + (f.size || 0), 0);
    if (totalSize > MAX_BULK_TOTAL_BYTES) {
      return res.status(413).json({
        error: `Total upload exceeds ${MAX_BULK_TOTAL_BYTES / (1024 * 1024)}MB for this batch. Upload in smaller groups.`
      });
    }

    // Verify ownership
    const comic = db.prepare('SELECT user_id FROM comics WHERE id = ?').get(comicId);
    if (!comic || !sameUserId(comic.user_id, req.session.userId)) {
      return res.status(403).json({ error: 'Not your comic' });
    }

    const inserted = [];
    const { title_prefix = '' } = req.body;

    for (const file of files) {
      if (!inspectUpload(file)) {
        return res.status(400).json({ error: BAD_IMAGE_MESSAGE });
      }
    }

    for (const file of files) {
      const inspected = inspectUpload(file);
      const stored = await storeInspectedImage(file, comicId, inspected);
      const imagePath = stored.image_path;

      // Keep original file base name as the page title (structure builder shows this)
      let baseTitle = file.originalname ? path.parse(file.originalname).name : 'Page';
      baseTitle = String(baseTitle || 'Page').trim() || 'Page';
      const prefix = String(title_prefix || '').trim();
      let title = prefix ? `${prefix} ${baseTitle}` : baseTitle;
      const titleCheck = validateContentText(title, { field: 'Page title', maxLen: 200 });
      if (!titleCheck.ok) {
        // File names can trip the filter — fall back to a safe generic title
        title = 'Page';
      } else {
        title = titleCheck.text || 'Page';
      }

      const result = db.prepare(`
        INSERT INTO pages (comic_id, title, image_path, text_content, is_start)
        VALUES (?, ?, ?, ?, 0)
      `).run(comicId, title, imagePath, ''); // text empty for bulk; user can edit later

      pageImages.appendImages(db, result.lastInsertRowid, [stored], { skipEnsure: true });
      inserted.push(pageWithImages(result.lastInsertRowid));
    }

    if (inserted.length) invalidateComicReviewOnEdit(comicId);
    res.status(201).json({ pages: inserted, count: inserted.length });
  } catch (err) {
    console.error('Bulk page upload failed:', err);
    res.status(500).json({ error: 'Server failed to save images. Check disk permissions on uploads/.' });
  }
});

// Update an existing page's title, caption/text, and optionally the image
app.post('/api/pages/:pageId', requireAuth, requireVerified, uploadSingle('image'), async (req, res) => {
  const pageId = req.params.pageId;
  const { title = '', text_content = '' } = req.body;

  const page = db.prepare(`
    SELECT p.*, c.user_id, c.id as comic_id 
    FROM pages p JOIN comics c ON c.id = p.comic_id 
    WHERE p.id = ?
  `).get(pageId);

  if (!page || !sameUserId(page.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not allowed' });
  }

  const titleCheck = validateContentText(title, { field: 'Page title', maxLen: 200 });
  if (!titleCheck.ok) {
    return res.status(400).json({ error: titleCheck.error, code: titleCheck.code });
  }
  const textCheck = validateContentText(text_content, { field: 'Page text', maxLen: 50000 });
  if (!textCheck.ok) {
    return res.status(400).json({ error: textCheck.error, code: textCheck.code });
  }

  let previousPath = null;
  if (req.file) {
    const inspected = inspectUpload(req.file);
    if (!inspected) {
      return res.status(400).json({ error: BAD_IMAGE_MESSAGE });
    }
    const stored = await storeInspectedImage(req.file, page.comic_id, inspected);
    previousPath = pageImages.replaceFirstImage(db, pageId, stored);
  }

  db.prepare(`
    UPDATE pages 
    SET title = ?, text_content = ?
    WHERE id = ?
  `).run(titleCheck.text, textCheck.text, pageId);
  pageImages.syncFirstImage(db, pageId);
  if (previousPath) cleanupUnreferenced([previousPath], page.comic_id);
  invalidateComicReviewOnEdit(page.comic_id);

  res.json(pageWithImages(pageId));
});

app.post('/api/pages/:pageId/images', requireAuth, requireVerified, uploadArray('images', MAX_BULK_FILES), async (req, res) => {
  try {
    const page = loadOwnedPage(req.params.pageId, req.session.userId);
    if (!page) return res.status(403).json({ error: 'Not allowed' });
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'No images provided' });
    const totalSize = files.reduce((sum, file) => sum + (file.size || 0), 0);
    if (totalSize > MAX_BULK_TOTAL_BYTES) {
      return res.status(413).json({
        error: `Total upload exceeds ${MAX_BULK_TOTAL_BYTES / (1024 * 1024)}MB for this batch. Upload in smaller groups.`,
      });
    }
    const existing = pageImages.countImages(db, page.id) || (page.image_path ? 1 : 0);
    if (existing + files.length > pageImages.MAX_IMAGES_PER_PAGE) {
      return res.status(400).json({ error: PAGE_IMAGE_LIMIT_MESSAGE });
    }
    const inspectedFiles = [];
    for (const file of files) {
      const inspected = inspectUpload(file);
      if (!inspected) return res.status(400).json({ error: BAD_IMAGE_MESSAGE });
      inspectedFiles.push({ file: file, inspected: inspected });
    }
    const stored = [];
    try {
      for (const item of inspectedFiles) {
        stored.push(await storeInspectedImage(item.file, page.comic_id, item.inspected));
      }
      pageImages.appendImages(db, page.id, stored);
    } catch (err) {
      stored.forEach((row) => {
        try { tryDeleteUploadUrl(row.image_path, page.comic_id); } catch (cleanupErr) {}
      });
      throw err;
    }
    invalidateComicReviewOnEdit(page.comic_id);
    res.status(201).json(pageWithImages(page.id));
  } catch (err) {
    console.error('Page image upload failed:', err);
    res.status(500).json({ error: 'Server failed to save the image. Check disk permissions on uploads/.' });
  }
});

app.post('/api/pages/:pageId/images/order', requireAuth, requireVerified, (req, res) => {
  const page = loadOwnedPage(req.params.pageId, req.session.userId);
  if (!page) return res.status(403).json({ error: 'Not allowed' });
  const ids = req.body && Array.isArray(req.body.ids) ? req.body.ids : null;
  const order = ids && pageImages.reorderImages(db, page.id, ids);
  if (!order || !order.ok) {
    return res.status(400).json({ error: 'Image order must list every image on this page once.' });
  }
  if (order.changed) invalidateComicReviewOnEdit(page.comic_id);
  res.json(pageWithImages(page.id));
});

app.post('/api/pages/:pageId/images/:imageId', requireAuth, requireVerified, (req, res) => {
  const page = loadOwnedPage(req.params.pageId, req.session.userId);
  if (!page) return res.status(403).json({ error: 'Not allowed' });
  const altCheck = validateContentText(req.body && req.body.alt, { field: 'Alt text', maxLen: 300 });
  if (!altCheck.ok) {
    return res.status(400).json({ error: altCheck.error, code: altCheck.code });
  }
  const altResult = pageImages.setAltText(db, page.id, req.params.imageId, altCheck.text);
  if (!altResult.found) {
    return res.status(404).json({ error: 'Image not found' });
  }
  if (altResult.changed) invalidateComicReviewOnEdit(page.comic_id);
  res.json(pageWithImages(page.id));
});

app.delete('/api/pages/:pageId/images/:imageId', requireAuth, requireVerified, (req, res) => {
  const page = loadOwnedPage(req.params.pageId, req.session.userId);
  if (!page) return res.status(403).json({ error: 'Not allowed' });
  const removed = pageImages.removeImage(db, page.id, req.params.imageId);
  if (!removed) return res.status(404).json({ error: 'Image not found' });
  cleanupUnreferenced([removed], page.comic_id);
  invalidateComicReviewOnEdit(page.comic_id);
  res.json(pageWithImages(page.id));
});

// Add a choice to a page (now supports image for visual choice instead of just text)
app.post('/api/pages/:pageId/choices', requireAuth, requireVerified, resolveComicForChoice, uploadSingle('image'), async (req, res) => {
  const { choice_text = '', to_page_id } = req.body;
  const fromPageId = req.params.pageId;

  if (!to_page_id) {
    return res.status(400).json({ error: 'to_page_id required' });
  }

  // Verify the user owns the comic that contains this from_page
  const fromPage = db.prepare(`
    SELECT p.*, c.user_id 
    FROM pages p JOIN comics c ON c.id = p.comic_id 
    WHERE p.id = ?
  `).get(fromPageId);

  if (!fromPage || !sameUserId(fromPage.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not allowed' });
  }

  // Verify target page exists in same comic
  const target = db.prepare('SELECT comic_id FROM pages WHERE id = ?').get(to_page_id);
  if (!target || target.comic_id !== fromPage.comic_id) {
    return res.status(400).json({ error: 'Target page must be in the same comic' });
  }

  const labelCheck = validateContentText(choice_text, {
    field: 'Choice label',
    maxLen: 200,
  });
  if (!labelCheck.ok) {
    return res.status(400).json({ error: labelCheck.error, code: labelCheck.code });
  }

  let choiceImage = null;
  if (req.file) {
    const inspected = inspectUpload(req.file);
    if (!inspected) {
      return res.status(400).json({ error: BAD_IMAGE_MESSAGE });
    }
    const stored = await storeInspectedImage(req.file, fromPage.comic_id, inspected);
    choiceImage = stored.image_path;
  }

  const result = db.prepare(`
    INSERT INTO choices (from_page_id, choice_text, to_page_id, choice_image)
    VALUES (?, ?, ?, ?)
  `).run(fromPageId, labelCheck.text, to_page_id, choiceImage);
  invalidateComicReviewOnEdit(fromPage.comic_id);

  res.status(201).json({ 
    id: result.lastInsertRowid, 
    text: labelCheck.text, 
    to_page_id: to_page_id,
    image: choiceImage 
  });
});

// Simple delete page (bonus)
app.delete('/api/pages/:pageId', requireAuth, (req, res) => {
  const page = db.prepare(`
    SELECT p.*, c.user_id FROM pages p 
    JOIN comics c ON c.id = p.comic_id 
    WHERE p.id = ?
  `).get(req.params.pageId);

  if (!page || !sameUserId(page.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not allowed' });
  }

  const imageRows = db.prepare('SELECT image_path FROM page_images WHERE page_id = ?').all(page.id);
  const choiceRows = db.prepare('SELECT choice_image FROM choices WHERE from_page_id = ?').all(page.id);
  const paths = imageRows.map((row) => row.image_path)
    .concat(choiceRows.map((row) => row.choice_image))
    .concat([page.image_path]);
  db.prepare('DELETE FROM page_images WHERE page_id = ?').run(page.id);
  db.prepare('DELETE FROM pages WHERE id = ?').run(req.params.pageId);
  cleanupUnreferenced(paths, page.comic_id);
  invalidateComicReviewOnEdit(page.comic_id);
  res.json({ success: true });
});

// Set a page as start for the comic
app.post('/api/pages/:pageId/set-start', requireAuth, requireVerified, (req, res) => {
  const pageId = req.params.pageId;
  const page = db.prepare(`
    SELECT p.*, c.user_id, c.id as comic_id FROM pages p 
    JOIN comics c ON c.id = p.comic_id 
    WHERE p.id = ?
  `).get(pageId);

  if (!page || !sameUserId(page.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not allowed' });
  }

  // Unset all other starts for this comic
  db.prepare('UPDATE pages SET is_start = 0 WHERE comic_id = ?').run(page.comic_id);
  // Set this one
  db.prepare('UPDATE pages SET is_start = 1 WHERE id = ?').run(pageId);
  invalidateComicReviewOnEdit(page.comic_id);

  res.json({ success: true });
});

// Bulk set choices for a page (for the story builder widget)
app.post('/api/pages/:pageId/set-choices', requireAuth, requireVerified, (req, res) => {
  const fromPageId = req.params.pageId;
  // array of {to_page_id, choice_image?, text? / choice_text?} up to 3
  // optional parallel labels: ["label0", "label1", "label2"]
  const { choices, labels } = req.body || {};

  if (!choices || !Array.isArray(choices) || choices.length > 3) {
    return res.status(400).json({ error: 'Up to 3 choices required' });
  }

  const fromPage = db.prepare(`
    SELECT p.*, c.user_id 
    FROM pages p JOIN comics c ON c.id = p.comic_id 
    WHERE p.id = ?
  `).get(fromPageId);

  if (!fromPage || !sameUserId(fromPage.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not allowed' });
  }

  const comicId = fromPage.comic_id;
  const labelList = Array.isArray(labels) ? labels : [];

  // Validate all labels before deleting existing choices
  const pending = [];
  let slotIndex = 0;
  for (const ch of choices) {
    if (!ch.to_page_id) continue;

    // validate target
    const target = db.prepare('SELECT comic_id FROM pages WHERE id = ?').get(ch.to_page_id);
    if (!target || Number(target.comic_id) !== Number(comicId)) continue;

    const imageCheck = choiceImageForComic(ch.choice_image || ch.image || null, comicId, fromPageId);
    if (!imageCheck.ok) {
      return res.status(400).json({ error: imageCheck.error });
    }
    const choiceImage = imageCheck.url;
    // Accept text from multiple field names + parallel labels array (by filled-slot order)
    let choiceText = ch.text ?? ch.choice_text ?? ch.label ?? labelList[slotIndex] ?? '';
    if (choiceText == null) choiceText = '';
    choiceText = String(choiceText).trim().slice(0, 200);

    const labelCheck = validateContentText(choiceText, {
      field: `Choice label #${slotIndex + 1}`,
      maxLen: 200,
    });
    if (!labelCheck.ok) {
      return res.status(400).json({ error: labelCheck.error, code: labelCheck.code });
    }

    pending.push({
      to_page_id: ch.to_page_id,
      choiceText: labelCheck.text,
      choiceImage,
    });
    slotIndex++;
  }

  // Clear existing choices for this page only after validation passes
  db.prepare('DELETE FROM choices WHERE from_page_id = ?').run(fromPageId);

  const saved = [];
  for (const row of pending) {
    db.prepare(`
      INSERT INTO choices (from_page_id, choice_text, to_page_id, choice_image)
      VALUES (?, ?, ?, ?)
    `).run(fromPageId, row.choiceText, row.to_page_id, row.choiceImage);

    saved.push({
      to_page_id: Number(row.to_page_id),
      text: row.choiceText,
      image: row.choiceImage
    });
  }

  invalidateComicReviewOnEdit(comicId);
  res.json({ success: true, choices: saved });
});

// Update only choice labels for a page (order = current choices by id)
app.post('/api/pages/:pageId/choice-labels', requireAuth, requireVerified, (req, res) => {
  const fromPageId = req.params.pageId;
  const { labels } = req.body || {};

  const fromPage = db.prepare(`
    SELECT p.*, c.user_id 
    FROM pages p JOIN comics c ON c.id = p.comic_id 
    WHERE p.id = ?
  `).get(fromPageId);

  if (!fromPage || !sameUserId(fromPage.user_id, req.session.userId)) {
    return res.status(403).json({ error: 'Not allowed' });
  }

  if (!Array.isArray(labels)) {
    return res.status(400).json({ error: 'labels array required' });
  }

  const existing = db.prepare(`
    SELECT id FROM choices WHERE from_page_id = ? ORDER BY id ASC
  `).all(fromPageId);

  // Validate all labels first so a bad label does not partially update
  const cleaned = [];
  for (let i = 0; i < existing.length; i++) {
    const text = String(labels[i] ?? '').trim().slice(0, 200);
    const labelCheck = validateContentText(text, {
      field: `Choice label #${i + 1}`,
      maxLen: 200,
    });
    if (!labelCheck.ok) {
      return res.status(400).json({ error: labelCheck.error, code: labelCheck.code });
    }
    cleaned.push({ id: existing[i].id, text: labelCheck.text });
  }

  const updated = [];
  for (const row of cleaned) {
    db.prepare('UPDATE choices SET choice_text = ? WHERE id = ?').run(row.text, row.id);
    updated.push({ id: row.id, text: row.text });
  }

  invalidateComicReviewOnEdit(fromPage.comic_id);
  res.json({ success: true, choices: updated });
});

// Creator connects Stripe account for payouts (Express Connect onboarding)
app.post('/api/stripe/connect', requireAuth, requireVerified, async (req, res) => {
  if (!stripe) {
    return res.status(503).json({
      error: 'Stripe is not configured on the server (missing STRIPE_SECRET_KEY).',
    });
  }

  try {
    const user = getCurrentUser(req);
    if (!user) return res.status(401).json({ error: 'Not logged in' });

    let accountId = user.stripe_account_id;

    if (!accountId) {
      const account = await stripe.accounts.create({
        type: 'express',
        email: user.email || undefined,
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        metadata: { pyp_user_id: String(user.id) },
      });
      accountId = account.id;
      db.prepare('UPDATE users SET stripe_account_id = ? WHERE id = ?').run(accountId, req.session.userId);
    }

    const base = (process.env.APP_URL || APP_URL || 'https://pypstories.com').replace(/\/$/, '');
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: `${base}/?stripe_connect=refresh`,
      return_url: `${base}/?stripe_connect=return`,
      type: 'account_onboarding',
    });

    if (!link || !link.url) {
      return res.status(502).json({ error: 'Stripe did not return an onboarding link.' });
    }

    res.json({ url: link.url });
  } catch (err) {
    console.error('Stripe Connect error:', err);
    const msg = err && err.message ? String(err.message) : 'Stripe Connect failed';
    // Common: Connect not enabled on the Stripe account, or platform profile incomplete
    let hint = msg;
    if (/signed up for Connect|connect.*not.*enabled|capabilities/i.test(msg)) {
      hint = 'Stripe Connect is not fully enabled for this Stripe account. In Stripe Dashboard → Connect, complete platform profile and enable Express accounts, then try again.';
    } else if (/No such api key|Invalid API Key/i.test(msg)) {
      hint = 'Invalid Stripe secret key on the server. Check STRIPE_SECRET_KEY in .env (use sk_live_… or sk_test_…).';
    }
    res.status(502).json({ error: hint });
  }
});

// Get list of genres for filter UI
app.get('/api/genres', (req, res) => {
  const genres = db.prepare('SELECT DISTINCT genre FROM comics ORDER BY genre').all();
  res.json(['All', ...genres.map(g => g.genre)]);
});

// Start page for reader. Same sample rule as the pages list.
app.get('/api/comics/:id/start', (req, res) => {
  readAccess.handleStartPage(req, res, { db, user: getCurrentUser(req) });
});

// One page plus its choices. Non-sample pages of a paid story are 403.
app.get('/api/pages/:id', (req, res) => {
  readAccess.handlePageById(req, res, { db, user: getCurrentUser(req) });
});

// Unknown paths are a real 404. The app shell is only returned for /, /browse,
// /my-stories, /search/:username, /verify, and /reset-password.
app.use((req, res) => {
  publicPages.handleFallback(req, res, { db, publicDir, indexPath });
});

// Listen on all interfaces so LAN/phone access still works if needed
const HOST = '0.0.0.0';
app.listen(PORT, HOST, () => {
  console.log(`\n🚀 Pick Your Path Stories server running at http://localhost:${PORT}`);
  console.log(`   Database: ${dbPath}`);
  console.log(`   Uploads:  ${UPLOADS_DIR}\n`);
  setImmediate(() => {
    pageImages.backfillDimensions(db, path.join(__dirname, 'uploads', 'comics')).catch(() => {
      console.warn('Page image dimension backfill skipped');
    });
  });
});
