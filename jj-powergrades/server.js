require('dotenv').config();
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const Stripe = require('stripe');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || './uploads');
const DOWNLOAD_DIR = path.resolve(process.env.DOWNLOAD_DIR || './private-downloads');
for (const dir of [DATA_DIR, UPLOAD_DIR, DOWNLOAD_DIR]) fs.mkdirSync(dir, { recursive: true });
const PRODUCTS_FILE = path.join(DATA_DIR, 'products.json');
const PROFILE_FILE = path.join(DATA_DIR, 'profile.json');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
if (!fs.existsSync(PRODUCTS_FILE)) writeJson(PRODUCTS_FILE, []);
if (!fs.existsSync(PROFILE_FILE)) writeJson(PROFILE_FILE, { name: 'JJ', bio: 'Cinematic colour, inspired by the places and stories around us.', photo: '' });
if (!fs.existsSync(ORDERS_FILE)) writeJson(ORDERS_FILE, []);

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
// Stripe needs the unparsed body to verify webhook signatures.
app.post('/api/stripe-webhook', express.raw({ type: 'application/json' }), (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).send('Stripe webhook is not configured.');
  let event;
  try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET); }
  catch (err) { return res.status(400).send(`Webhook signature verification failed: ${err.message}`); }
  if (event.type === 'checkout.session.completed') {
    const s = event.data.object;
    const orders = readJson(ORDERS_FILE, []);
    if (!orders.some(o => o.sessionId === s.id)) {
      orders.push({ sessionId: s.id, productId: s.metadata?.productId, email: s.customer_details?.email || '', amountTotal: s.amount_total, currency: s.currency, paid: s.payment_status === 'paid', created: new Date().toISOString() });
      writeJson(ORDERS_FILE, orders);
    }
  }
  res.json({ received: true });
});
app.use(express.json({ limit: '2mb' }));
const sessionConfig = { secret: process.env.SESSION_SECRET || 'development-only-change-this-secret', resave: false, saveUninitialized: false, cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 } };
if (process.env.DATABASE_URL) sessionConfig.store = new PgSession({ conString: process.env.DATABASE_URL, createTableIfMissing: true, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false } });
else if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production for persistent admin sessions.');
app.use(session(sessionConfig));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use('/api/', rateLimit({ windowMs: 15 * 60 * 1000, limit: 150, standardHeaders: 'draft-7', legacyHeaders: false }));
const adminOnly = (req, res, next) => req.session?.admin ? next() : res.status(401).json({ error: 'Please sign in as the store owner.' });
const imageStorage = multer.diskStorage({ destination: UPLOAD_DIR, filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`) });
const productStorage = multer.diskStorage({ destination: DOWNLOAD_DIR, filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`) });
const imageUpload = multer({ storage: imageStorage, limits: { fileSize: 8 * 1024 * 1024 }, fileFilter: (req, file, cb) => cb(null, /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) });
const productUpload = multer({ storage: productStorage, limits: { fileSize: 150 * 1024 * 1024 }, fileFilter: (req, file, cb) => cb(null, /\.(drx|cube|zip)$/i.test(file.originalname)) });

app.get('/api/products', (req, res) => res.json(readJson(PRODUCTS_FILE, []).map(({ id, name, description, preview, prices, type }) => ({ id, name, description, preview, prices, type }))));
app.get('/api/profile', (req, res) => res.json(readJson(PROFILE_FILE, {})));
app.post('/api/admin/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 8 }), (req, res) => {
  const { email, password } = req.body || {};
  const goodEmail = String(email || '').toLowerCase() === String(process.env.ADMIN_EMAIL || '').toLowerCase();
  const expected = String(process.env.ADMIN_PASSWORD || '');
  const supplied = String(password || '');
  const goodPassword = expected.length > 0 && supplied.length === expected.length && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
  if (!goodEmail || !goodPassword) return res.status(401).json({ error: 'Email or password is incorrect.' });
  req.session.admin = true; res.json({ ok: true });
});
app.post('/api/admin/logout', adminOnly, (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get('/api/admin/orders', adminOnly, (req, res) => res.json(readJson(ORDERS_FILE, [])));
app.post('/api/admin/profile', adminOnly, imageUpload.fields([{ name: 'photo', maxCount: 1 }, { name: 'beforeImage', maxCount: 1 }, { name: 'afterImage', maxCount: 1 }]), (req, res) => {
  const profile = readJson(PROFILE_FILE, {});
  profile.name = String(req.body.name || 'JJ').slice(0, 80);
  profile.bio = String(req.body.bio || '').slice(0, 1000);
  if (req.files?.photo?.[0]) profile.photo = `/uploads/${req.files.photo[0].filename}`;
  if (req.files?.beforeImage?.[0]) profile.beforeImage = `/uploads/${req.files.beforeImage[0].filename}`;
  if (req.files?.afterImage?.[0]) profile.afterImage = `/uploads/${req.files.afterImage[0].filename}`;
  writeJson(PROFILE_FILE, profile); res.json(profile);
});
app.post('/api/admin/products', adminOnly, productUpload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Upload a .drx, .cube or .zip product file.' });
  let prices;
  try { prices = JSON.parse(req.body.prices || '{}'); } catch { return res.status(400).json({ error: 'Prices must be valid JSON.' }); }
  const allowed = ['cad', 'usd', 'aud', 'gbp', 'eur'];
  for (const c of allowed) if (!Number.isInteger(Number(prices[c])) || Number(prices[c]) < 100) return res.status(400).json({ error: `Enter a price in minor units for ${c.toUpperCase()} (e.g. 1900 = $19.00).` });
  const products = readJson(PRODUCTS_FILE, []);
  const product = { id: crypto.randomUUID(), name: String(req.body.name || 'Untitled PowerGrade').slice(0, 100), description: String(req.body.description || '').slice(0, 1000), type: path.extname(req.file.originalname).slice(1).toUpperCase(), file: req.file.filename, preview: '', prices: Object.fromEntries(allowed.map(c => [c, Number(prices[c])])) };
  // Preview is optional; uploaded product files remain outside the public folder.
  if (req.file && req.body.preview) product.preview = String(req.body.preview).slice(0, 500);
  products.push(product); writeJson(PRODUCTS_FILE, products); res.json({ id: product.id });
});
app.delete('/api/admin/products/:id', adminOnly, (req, res) => {
  const products = readJson(PRODUCTS_FILE, []); const p = products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Product not found.' });
  try { fs.unlinkSync(path.join(DOWNLOAD_DIR, p.file)); } catch {}
  writeJson(PRODUCTS_FILE, products.filter(x => x.id !== p.id)); res.json({ ok: true });
});
app.post('/api/checkout', async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Payments are not configured yet. Add your Stripe test key first.' });
    const { productId, currency } = req.body || {};
    const c = String(currency || '').toLowerCase();
    if (!['cad', 'usd', 'aud', 'gbp', 'eur'].includes(c)) return res.status(400).json({ error: 'Unsupported currency.' });
    const product = readJson(PRODUCTS_FILE, []).find(p => p.id === productId);
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    const session = await stripe.checkout.sessions.create({ mode: 'payment', line_items: [{ price_data: { currency: c, unit_amount: product.prices[c], product_data: { name: product.name, description: product.description.slice(0, 500) } }, quantity: 1 }], metadata: { productId: product.id }, success_url: `${BASE_URL}/success.html?session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${BASE_URL}/?cancelled=1` });
    res.json({ url: session.url });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Could not start checkout. Check the Stripe configuration.' }); }
});
app.get('/api/download/:sessionId', async (req, res) => {
  try {
    if (!stripe) return res.status(503).send('Payments are not configured.');
    const session = await stripe.checkout.sessions.retrieve(req.params.sessionId);
    if (session.payment_status !== 'paid') return res.status(403).send('Payment has not been confirmed.');
    const product = readJson(PRODUCTS_FILE, []).find(p => p.id === session.metadata?.productId);
    if (!product) return res.status(404).send('This product is no longer available. Contact the store owner.');
    const file = path.resolve(DOWNLOAD_DIR, product.file);
    if (!file.startsWith(DOWNLOAD_DIR + path.sep) || !fs.existsSync(file)) return res.status(404).send('The download file is unavailable.');
    res.download(file, `${product.name.replace(/[^a-z0-9-_ ]/gi, '').trim()}.${product.type.toLowerCase()}`);
  } catch (err) { console.error(err); res.status(400).send('This download link is invalid or expired.'); }
});
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.listen(PORT, () => console.log(`JJ PowerGrades running at ${BASE_URL}`));
