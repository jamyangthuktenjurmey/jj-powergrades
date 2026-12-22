
require('dotenv').config();

const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const Stripe = require('stripe');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');

const required = [
  'DATABASE_URL',
  'R2_ENDPOINT',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET_NAME',
  'ADMIN_EMAIL',
  'ADMIN_PASSWORD',
  'SESSION_SECRET'
];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false'
    ? false
    : { rejectUnauthorized: false }
});

const s3 = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  }
});

const BUCKET = process.env.R2_BUCKET_NAME;
const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;

const allowedCurrencies = ['cad', 'usd', 'aud', 'gbp', 'eur'];

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL,
      file_key TEXT NOT NULL,
      preview TEXT NOT NULL DEFAULT '',
      preview_key TEXT NOT NULL DEFAULT '',
      prices JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS store_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL DEFAULT 'JJ',
      bio TEXT NOT NULL DEFAULT '',
      photo_key TEXT NOT NULL DEFAULT '',
      before_image_key TEXT NOT NULL DEFAULT '',
      after_image_key TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS orders (
      session_id TEXT PRIMARY KEY,
      product_id TEXT,
      email TEXT NOT NULL DEFAULT '',
      amount_total INTEGER,
      currency TEXT,
      paid BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    INSERT INTO store_profile (id, name, bio)
    VALUES (1, 'JJ', 'Cinematic colour, inspired by the places and stories around us.')
    ON CONFLICT (id) DO NOTHING
  `);
}

const sessionConfig = {
  store: new PgSession({
    pool,
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 8 * 60 * 60 * 1000
  }
};

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));

// Stripe webhook must receive the original, unparsed request body.
app.post(
  '/api/stripe-webhook',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
      return res.status(503).send('Stripe webhook is not configured.');
    }

    let event;

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        req.headers['stripe-signature'],
        process.env.STRIPE_WEBHOOK_SECRET
      );
    } catch (err) {
      return res.status(400).send('Webhook signature verification failed.');
    }

    try {
      if (event.type === 'checkout.session.completed') {
        const checkout = event.data.object;

        await pool.query(
          `INSERT INTO orders
            (session_id, product_id, email, amount_total, currency, paid)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (session_id) DO NOTHING`,
          [
            checkout.id,
            checkout.metadata?.productId || '',
            checkout.customer_details?.email || '',
            checkout.amount_total,
            checkout.currency,
            checkout.payment_status === 'paid'
          ]
        );
      }

      res.json({ received: true });
    } catch (err) {
      console.error('Webhook database error:', err);
      res.status(500).send('Could not save payment notification.');
    }
  }
);

app.use(express.json({ limit: '2mb' }));
app.use(session(sessionConfig));
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api/', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  standardHeaders: 'draft-7',
  legacyHeaders: false
}));

const adminOnly = (req, res, next) => {
  if (req.session?.admin) return next();
  res.status(401).json({ error: 'Please sign in as the store owner.' });
};

const memoryStorage = multer.memoryStorage();

const imageUpload = multer({
  storage: memoryStorage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const valid = /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype);
    cb(valid ? null : new Error('Use a JPG, PNG, WEBP or GIF image.'), valid);
  }
});

const productUpload = multer({
  storage: memoryStorage,
  limits: { fileSize: 150 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const valid = /\.(drx|cube|zip)$/i.test(file.originalname);
    cb(valid ? null : new Error('Only .drx, .cube or .zip files are allowed.'), valid);
  }
});

async function uploadToR2(file, folder) {
  const extension = path.extname(file.originalname).toLowerCase();
  const key = `${folder}/${crypto.randomUUID()}${extension}`;

  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: file.buffer,
    ContentType: file.mimetype || 'application/octet-stream'
  }));

  return key;
}

async function deleteFromR2(key) {
  if (!key) return;

  await s3.send(new DeleteObjectCommand({
    Bucket: BUCKET,
    Key: key
  }));
}

async function signedImage(key) {
  if (!key) return '';

  return getSignedUrl(
    s3,
    new GetObjectCommand({ Bucket: BUCKET, Key: key }),
    { expiresIn: 3600 }
  );
}

// Public product catalogue.
app.get('/api/products', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, description, type, preview, preview_key, prices
       FROM products ORDER BY created_at DESC`
    );

    const products = await Promise.all(result.rows.map(async product => ({
      id: product.id,
      name: product.name,
      description: product.description,
      type: product.type,
      preview: product.preview_key
        ? await signedImage(product.preview_key)
        : product.preview,
      prices: product.prices
    })));

    res.json(products);
  } catch (err) {
    console.error('Product catalogue error:', err);
    res.status(500).json({ error: 'Could not load products.' });
  }
});

// Public profile.
app.get('/api/profile', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT name, bio, photo_key, before_image_key, after_image_key FROM store_profile WHERE id = 1'
    );

    const profile = result.rows[0] || {};

    res.json({
      name: profile.name || 'JJ',
      bio: profile.bio || '',
      photo: await signedImage(profile.photo_key),
      beforeImage: await signedImage(profile.before_image_key),
      afterImage: await signedImage(profile.after_image_key)
    });
  } catch (err) {
    console.error('Profile error:', err);
    res.status(500).json({ error: 'Could not load profile.' });
  }
});

// Admin login.
app.post(
  '/api/admin/login',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 8 }),
  (req, res) => {
    const { email, password } = req.body || {};

    const goodEmail =
      String(email || '').toLowerCase() ===
      String(process.env.ADMIN_EMAIL).toLowerCase();

    const expected = String(process.env.ADMIN_PASSWORD);
    const supplied = String(password || '');

    const goodPassword =
      expected.length > 0 &&
      supplied.length === expected.length &&
      crypto.timingSafeEqual(
        Buffer.from(supplied),
        Buffer.from(expected)
      );

    if (!goodEmail || !goodPassword) {
      return res.status(401).json({
        error: 'Email or password is incorrect.'
      });
    }

    req.session.admin = true;
    res.json({ ok: true });
  }
);

app.post('/api/admin/logout', adminOnly, (req, res) => {
  req.session.destroy(err => {
    if (err) return res.status(500).json({ error: 'Could not log out.' });
    res.json({ ok: true });
  });
});

// Admin order list.
app.get('/api/admin/orders', adminOnly, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT session_id AS "sessionId",
              product_id AS "productId",
              email,
              amount_total AS "amountTotal",
              currency,
              paid,
              created_at AS created
       FROM orders ORDER BY created_at DESC`
    );

    res.json(result.rows);
  } catch (err) {
    console.error('Orders error:', err);
    res.status(500).json({ error: 'Could not load orders.' });
  }
});

// Save profile and optional images.
app.post(
  '/api/admin/profile',
  adminOnly,
  imageUpload.fields([
    { name: 'photo', maxCount: 1 },
    { name: 'beforeImage', maxCount: 1 },
    { name: 'afterImage', maxCount: 1 }
  ]),
  async (req, res) => {
    const uploadedKeys = [];

    try {
      const current = await pool.query(
        'SELECT * FROM store_profile WHERE id = 1'
      );

      const old = current.rows[0] || {};
      let photoKey = old.photo_key || '';
      let beforeKey = old.before_image_key || '';
      let afterKey = old.after_image_key || '';

      if (req.files?.photo?.[0]) {
        photoKey = await uploadToR2(req.files.photo[0], 'profile');
        uploadedKeys.push(photoKey);
      }

      if (req.files?.beforeImage?.[0]) {
        beforeKey = await uploadToR2(req.files.beforeImage[0], 'comparisons');
        uploadedKeys.push(beforeKey);
      }

      if (req.files?.afterImage?.[0]) {
        afterKey = await uploadToR2(req.files.afterImage[0], 'comparisons');
        uploadedKeys.push(afterKey);
      }

      await pool.query(
        `UPDATE store_profile
         SET name = $1, bio = $2, photo_key = $3,
             before_image_key = $4, after_image_key = $5
         WHERE id = 1`,
        [
          String(req.body.name || 'JJ').slice(0, 80),
          String(req.body.bio || '').slice(0, 1000),
          photoKey,
          beforeKey,
          afterKey
        ]
      );

      for (const key of [
        req.files?.photo?.[0] ? old.photo_key : '',
        req.files?.beforeImage?.[0] ? old.before_image_key : '',
        req.files?.afterImage?.[0] ? old.after_image_key : ''
      ]) {
        if (key) await deleteFromR2(key).catch(console.error);
      }

      res.json({
        name: String(req.body.name || 'JJ'),
        bio: String(req.body.bio || ''),
        photo: await signedImage(photoKey),
        beforeImage: await signedImage(beforeKey),
        afterImage: await signedImage(afterKey)
      });
    } catch (err) {
      for (const key of uploadedKeys) {
        await deleteFromR2(key).catch(console.error);
      }

      console.error('Profile save error:', err);
      res.status(500).json({ error: 'Could not save profile.' });
    }
  }
);

// Add product file and optional cover image.
app.post(
  '/api/admin/products',
  adminOnly,
  productUpload.fields([
    { name: 'file', maxCount: 1 },
    { name: 'previewImage', maxCount: 1 }
  ]),
  async (req, res) => {
    let productKey = '';
    let previewKey = '';

    try {
      const file = req.files?.file?.[0];

      if (!file) {
        return res.status(400).json({
          error: 'Upload a .drx, .cube or .zip product file.'
        });
      }

      let prices;

      try {
        prices = JSON.parse(req.body.prices || '{}');
      } catch {
        return res.status(400).json({
          error: 'Prices must be valid JSON.'
        });
      }

      for (const currency of allowedCurrencies) {
        if (
          !Number.isInteger(Number(prices[currency])) ||
          Number(prices[currency]) < 100
        ) {
          return res.status(400).json({
            error: `Enter a price in minor units for ${currency.toUpperCase()} (e.g. 1900 = $19.00).`
          });
        }
      }

      productKey = await uploadToR2(file, 'products');

      const cover = req.files?.previewImage?.[0];

      if (cover) {
        previewKey = await uploadToR2(cover, 'product-covers');
      }

      const id = crypto.randomUUID();
      const type = path.extname(file.originalname).slice(1).toUpperCase();

      await pool.query(
        `INSERT INTO products
          (id, name, description, type, file_key, preview, preview_key, prices)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          id,
          String(req.body.name || 'Untitled PowerGrade').slice(0, 100),
          String(req.body.description || '').slice(0, 1000),
          type,
          productKey,
          String(req.body.preview || '').slice(0, 500),
          previewKey,
          Object.fromEntries(
            allowedCurrencies.map(c => [c, Number(prices[c])])
          )
        ]
      );

      res.json({ id });
    } catch (err) {
      if (productKey) await deleteFromR2(productKey).catch(console.error);
      if (previewKey) await deleteFromR2(previewKey).catch(console.error);

      console.error('Product upload error:', err);
      res.status(500).json({ error: 'Could not save product.' });
    }
  }
);

// Delete product and its stored files.
app.delete('/api/admin/products/:id', adminOnly, async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM products WHERE id = $1 RETURNING file_key, preview_key',
      [req.params.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    await deleteFromR2(result.rows[0].file_key);
    await deleteFromR2(result.rows[0].preview_key);

    res.json({ ok: true });
  } catch (err) {
    console.error('Product deletion error:', err);
    res.status(500).json({ error: 'Could not delete product.' });
  }
});

// Create Stripe Checkout session.
app.post('/api/checkout', async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({
        error: 'Payments are not configured. Add your Stripe secret key.'
      });
    }

    const { productId, currency } = req.body || {};
    const c = String(currency || '').toLowerCase();

    if (!allowedCurrencies.includes(c)) {
      return res.status(400).json({ error: 'Unsupported currency.' });
    }

    const result = await pool.query(
      'SELECT * FROM products WHERE id = $1',
      [productId]
    );

    const product = result.rows[0];

    if (!product) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const sessionResult = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: c,
          unit_amount: product.prices[c],
          product_data: {
            name: product.name,
            description: product.description.slice(0, 500)
          }
        },
        quantity: 1
      }],
      metadata: { productId: product.id },
      success_url: `${BASE_URL}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${BASE_URL}/?cancelled=1`
    });

    res.json({ url: sessionResult.url });
  } catch (err) {
    console.error('Stripe checkout error:', err);
    res.status(500).json({
      error: 'Could not start checkout. Check the Stripe configuration.'
    });
  }
});

// Secure download: Stripe must confirm payment before a temporary link is issued.
app.get('/api/download/:sessionId', async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).send('Payments are not configured.');
    }

    const checkout = await stripe.checkout.sessions.retrieve(
      req.params.sessionId
    );

    if (
      checkout.payment_status !== 'paid' ||
      checkout.status !== 'complete'
    ) {
      return res.status(403).send('Payment has not been confirmed.');
    }

    const result = await pool.query(
      'SELECT * FROM products WHERE id = $1',
      [checkout.metadata?.productId]
    );

    const product = result.rows[0];

    if (!product) {
      return res.status(404).send(
        'This product is no longer available. Contact the store owner.'
      );
    }

    const url = await getSignedUrl(
      s3,
      new GetObjectCommand({
        Bucket: BUCKET,
        Key: product.file_key,
        ResponseContentDisposition:
          `attachment; filename="${product.name.replace(/[^a-z0-9-_ ]/gi, '').trim()}.${product.type.toLowerCase()}"`
      }),
      { expiresIn: 300 }
    );

    res.redirect(url);
  } catch (err) {
    console.error('Download error:', err);
    res.status(400).send('This download link is invalid or unavailable.');
  }
});

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, database: true });
  } catch (err) {
    res.status(500).json({ ok: false, database: false });
  }
});

// Handle upload validation errors.
app.use((err, req, res, next) => {
  console.error('Request error:', err);
  if (res.headersSent) return next(err);
  res.status(400).json({ error: err.message || 'Invalid request.' });
});

initializeDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`JJ PowerGrades running at ${BASE_URL}`);
    });
  })
  .catch(err => {
    console.error('Database initialization failed:', err);
    process.exit(1);
  });
