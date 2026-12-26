require('dotenv').config();

const crypto = require('node:crypto');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const express = require('express');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const { DATA } = require('./data');

const app = express();
const port = Number(process.env.PORT || 3000);
const production = process.env.NODE_ENV === 'production';
const sessionSecret = process.env.SESSION_SECRET;
const paystackSecret = process.env.PAYSTACK_SECRET_KEY;
const demoShopEnabled = Boolean(paystackSecret && paystackSecret.startsWith('sk_test_'));
const configuredOrigin = new URL(process.env.APP_ORIGIN || 'http://localhost:3000');
if (configuredOrigin.pathname !== '/' || configuredOrigin.search || configuredOrigin.hash) {
  throw new Error('APP_ORIGIN must be an origin without a path, query, or fragment.');
}
const appOrigin = configuredOrigin.origin;
const sessionCookie = 'nexis_session';
const sessionDuration = 7 * 24 * 60 * 60 * 1000;
const databasePath = path.resolve(__dirname, process.env.DATABASE_PATH || '../nexis-data.sqlite');
const shopProducts = Object.entries(DATA.markets).flatMap(([category, assets]) =>
  assets.map((asset) => ({
    id: `${category}:${asset.symbol}`,
    symbol: asset.symbol,
    name: asset.name,
    category,
    pricePesewas: Math.round(asset.price * 100),
    durationDays: null,
    dailyIncomePesewas: null,
    expectedRevenuePesewas: null,
    earningTime: null,
    initialStock: 20,
  })),
);
const shopProductsById = new Map(shopProducts.map((product) => [product.id, product]));

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port.');
}
if (!sessionSecret || Buffer.byteLength(sessionSecret) < 32) {
  throw new Error('Set SESSION_SECRET to at least 32 random characters.');
}
if (production && !process.env.APP_ORIGIN) {
  throw new Error('Set APP_ORIGIN to the public HTTPS origin in production.');
}
if (production && new URL(appOrigin).protocol !== 'https:') {
  throw new Error('APP_ORIGIN must use HTTPS in production.');
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const db = new Database(databasePath);
db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    balance_pesewas INTEGER NOT NULL DEFAULT 0 CHECK (balance_pesewas >= 0),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS payments (
    reference TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    amount_pesewas INTEGER NOT NULL CHECK (amount_pesewas > 0),
    network TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'success', 'failed')),
    created_at TEXT NOT NULL,
    paid_at TEXT
  );

  CREATE INDEX IF NOT EXISTS payments_user_created
    ON payments(user_id, created_at DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS one_pending_payment_per_user
    ON payments(user_id) WHERE status = 'pending';

  CREATE TABLE IF NOT EXISTS shop_inventory (
    product_id TEXT PRIMARY KEY,
    stock INTEGER NOT NULL CHECK (stock >= 0)
  );

  CREATE TABLE IF NOT EXISTS shop_orders (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    total_pesewas INTEGER NOT NULL CHECK (total_pesewas > 0),
    status TEXT NOT NULL CHECK (status = 'demo'),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS shop_order_items (
    order_id TEXT NOT NULL REFERENCES shop_orders(id),
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_pesewas INTEGER NOT NULL CHECK (unit_price_pesewas > 0),
    PRIMARY KEY (order_id, product_id)
  );

  CREATE INDEX IF NOT EXISTS shop_orders_user_created
    ON shop_orders(user_id, created_at DESC);
`);
const insertInventory = db.prepare('INSERT OR IGNORE INTO shop_inventory (product_id, stock) VALUES (?, ?)');
shopProducts.forEach((product) => insertInventory.run(product.id, product.initialStock));
const accountPendingPayment = db.prepare(`
  SELECT reference, amount_pesewas, network
  FROM payments WHERE user_id = ? AND status = 'pending'
  ORDER BY created_at DESC LIMIT 1
`);

const findUserByEmail = db.prepare('SELECT id, email, password_hash FROM users WHERE email = ?');
const findUserById = db.prepare('SELECT id, email FROM users WHERE id = ?');
const findPayment = db.prepare('SELECT * FROM payments WHERE reference = ? AND user_id = ?');
const findPaymentByReference = db.prepare('SELECT * FROM payments WHERE reference = ?');
const findPendingPayment = db.prepare(`
  SELECT reference, amount_pesewas, network, created_at
  FROM payments WHERE user_id = ? AND status = 'pending'
  ORDER BY created_at DESC LIMIT 1
`);
const insertPayment = db.prepare(`
  INSERT INTO payments (reference, user_id, amount_pesewas, network, status, created_at)
  VALUES (?, ?, ?, ?, 'pending', ?)
`);
const markPaymentFailed = db.prepare(`
  UPDATE payments SET status = 'failed' WHERE reference = ? AND status = 'pending'
`);
const creditPayment = db.transaction((reference) => {
  const payment = findPaymentByReference.get(reference);
  if (!payment || payment.status === 'success') return false;

  const update = db.prepare(`
    UPDATE payments SET status = 'success', paid_at = ?
    WHERE reference = ? AND status != 'success'
  `).run(new Date().toISOString(), reference);
  if (update.changes !== 1) return false;

  db.prepare('UPDATE users SET balance_pesewas = balance_pesewas + ? WHERE id = ?')
    .run(payment.amount_pesewas, payment.user_id);
  return true;
});
const accountBalance = db.prepare('SELECT balance_pesewas FROM users WHERE id = ?');
const accountPayments = db.prepare(`
  SELECT amount_pesewas, network, status, created_at
  FROM payments WHERE user_id = ? AND status = 'success'
  ORDER BY created_at DESC LIMIT 50
`);
const accountDepositTotal = db.prepare(`
  SELECT COALESCE(SUM(amount_pesewas), 0) AS total
  FROM payments WHERE user_id = ? AND status = 'success'
`);
const listShopInventory = db.prepare('SELECT product_id, stock FROM shop_inventory');
const accountShopOrders = db.prepare(`
  SELECT orders.id, orders.total_pesewas, orders.status, orders.created_at,
         GROUP_CONCAT(items.product_name, ', ') AS items,
         SUM(items.quantity) AS quantity
  FROM shop_orders AS orders
  JOIN shop_order_items AS items ON items.order_id = orders.id
  WHERE orders.user_id = ?
  GROUP BY orders.id
  ORDER BY orders.created_at DESC
  LIMIT 20
`);
const createShopOrder = db.transaction((userId, product, quantity) => {
  const totalPesewas = product.pricePesewas * quantity;
  if (!Number.isSafeInteger(totalPesewas)) {
    throw new HttpError(400, 'The order total is too large.');
  }

  const stockUpdate = db.prepare(`
    UPDATE shop_inventory SET stock = stock - ?
    WHERE product_id = ? AND stock >= ?
  `).run(quantity, product.id, quantity);
  if (stockUpdate.changes !== 1) {
    throw new HttpError(409, 'There is not enough demo stock for this quantity.');
  }

  const debit = db.prepare(`
    UPDATE users SET balance_pesewas = balance_pesewas - ?
    WHERE id = ? AND balance_pesewas >= ?
  `).run(totalPesewas, userId, totalPesewas);
  if (debit.changes !== 1) {
    throw new HttpError(409, 'Insufficient balance for this order.');
  }

  const orderId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO shop_orders (id, user_id, total_pesewas, status, created_at)
    VALUES (?, ?, ?, 'demo', ?)
  `).run(orderId, userId, totalPesewas, createdAt);
  db.prepare(`
    INSERT INTO shop_order_items (order_id, product_id, product_name, quantity, unit_price_pesewas)
    VALUES (?, ?, ?, ?, ?)
  `).run(orderId, product.id, `${product.symbol} · ${product.name}`, quantity, product.pricePesewas);

  return {
    id: orderId,
    total: totalPesewas / 100,
    balance: accountBalance.get(userId).balance_pesewas / 100,
    date: createdAt.slice(0, 10),
  };
});

function setSession(res, userId) {
  const payload = Buffer.from(JSON.stringify({
    sub: userId,
    exp: Date.now() + sessionDuration,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  res.cookie(sessionCookie, `${payload}.${signature}`, {
    httpOnly: true,
    secure: production,
    sameSite: 'lax',
    path: '/',
    maxAge: sessionDuration,
  });
}

function clearSession(res) {
  res.clearCookie(sessionCookie, {
    httpOnly: true,
    secure: production,
    sameSite: 'lax',
    path: '/',
  });
}

function readSession(req) {
  const cookie = (req.headers.cookie || '').split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookie}=`));
  if (!cookie) return null;

  const token = cookie.slice(sessionCookie.length + 1);
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', sessionSecret).update(payload).digest();
  let actual;
  try {
    actual = Buffer.from(signature, 'base64url');
  } catch (error) {
    return null;
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number.isSafeInteger(session.sub) && session.exp > Date.now() ? session.sub : null;
  } catch (error) {
    return null;
  }
}

function requireUser(req, res, next) {
  const userId = readSession(req);
  const user = userId && findUserById.get(userId);
  if (!user) return res.status(401).json({ error: 'Please sign in to continue.' });
  req.user = user;
  next();
}

function requireSameOrigin(req, res, next) {
  if (req.get('origin') !== appOrigin) {
    return res.status(403).json({ error: 'Request origin was not allowed.' });
  }
  next();
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

async function paystackRequest(endpoint, method, body) {
  if (!paystackSecret) throw new HttpError(503, 'Paystack is not configured on the server.');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`https://api.paystack.co${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${paystackSecret}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    let result;
    try {
      result = await response.json();
    } catch (error) {
      throw new HttpError(502, 'Paystack returned an invalid response.');
    }
    if (!response.ok || !result.status || !result.data) {
      throw new HttpError(502, 'Paystack could not process the request. Please try again.');
    }
    return result;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Paystack request failed:', error.message);
    throw new HttpError(502, 'Unable to reach Paystack. Please try again.');
  } finally {
    clearTimeout(timeout);
  }
}

function confirmPaid(reference, amount, currency) {
  const payment = findPaymentByReference.get(reference);
  if (!payment) throw new HttpError(404, 'Payment record was not found.');
  if (currency !== 'GHS' || amount !== payment.amount_pesewas) {
    console.error('Paystack payment amount/currency mismatch for reference:', reference);
    throw new HttpError(409, 'Payment details did not match the pending deposit.');
  }
  creditPayment(reference);
}

async function verifyPayment(reference) {
  const result = await paystackRequest(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    'GET',
  );
  const transaction = result.data;
  if (transaction.reference !== reference) {
    throw new HttpError(502, 'Paystack returned a different payment reference.');
  }
  if (transaction.status === 'success') {
    confirmPaid(transaction.reference, transaction.amount, transaction.currency);
  } else if (transaction.status === 'failed' || transaction.status === 'abandoned') {
    markPaymentFailed.run(reference);
  }
  return findPaymentByReference.get(reference);
}

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false }));

app.post('/api/paystack/webhook', express.raw({ type: 'application/json', limit: '64kb' }), (req, res) => {
  if (!paystackSecret) return res.status(503).send('Webhook is not configured.');
  if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);
  const signature = req.get('x-paystack-signature') || '';
  const expected = crypto.createHmac('sha512', paystackSecret).update(req.body).digest();
  let actual;
  try {
    actual = Buffer.from(signature, 'hex');
  } catch (error) {
    return res.sendStatus(401);
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return res.sendStatus(401);
  }

  let event;
  try {
    event = JSON.parse(req.body.toString('utf8'));
  } catch (error) {
    return res.sendStatus(400);
  }
  if (event.event !== 'charge.success' || !event.data) return res.sendStatus(200);
  if (typeof event.data.reference !== 'string' ||
      !Number.isSafeInteger(event.data.amount) ||
      typeof event.data.currency !== 'string') {
    return res.sendStatus(400);
  }

  try {
    confirmPaid(event.data.reference, event.data.amount, event.data.currency);
    return res.sendStatus(200);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      console.error('Received Paystack success for unknown reference:', event.data.reference);
      return res.sendStatus(200);
    }
    console.error('Could not apply Paystack webhook:', error.message);
    return res.sendStatus(400);
  }
});

app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) req.body = {};
  next();
});
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return requireSameOrigin(req, res, next);
  }
  next();
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});

app.post('/api/auth/register', authLimiter, asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = req.body.password;
  if (!email) throw new HttpError(400, 'Enter a valid email address.');
  if (typeof password !== 'string' || password.length < 12 ||
      Buffer.byteLength(password, 'utf8') > 72) {
    throw new HttpError(400, 'Use a password of at least 12 characters (maximum 72 bytes).');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  let result;
  try {
    result = db.prepare(`
      INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)
    `).run(email, passwordHash, new Date().toISOString());
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new HttpError(409, 'An account with that email already exists.');
    }
    throw error;
  }

  const user = { id: Number(result.lastInsertRowid), email };
  setSession(res, user.id);
  res.status(201).json({ user });
}));

app.post('/api/auth/login', authLimiter, asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = req.body.password;
  if (!email || typeof password !== 'string') {
    throw new HttpError(400, 'Enter your email and password.');
  }
  const user = findUserByEmail.get(email);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw new HttpError(401, 'Email or password is incorrect.');
  }

  setSession(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
}));

app.post('/api/auth/logout', (req, res) => {
  clearSession(res);
  res.sendStatus(204);
});

app.get('/api/auth/me', requireUser, (req, res) => {
  res.json({ user: req.user });
});

app.get('/api/account', requireUser, (req, res) => {
  const balance = accountBalance.get(req.user.id).balance_pesewas / 100;
  const total = accountDepositTotal.get(req.user.id).total / 100;
  const deposits = accountPayments.all(req.user.id).map((payment) => ({
    amount: payment.amount_pesewas / 100,
    network: payment.network,
    status: 'Paid',
    date: payment.created_at.slice(0, 10),
  }));
  const orders = accountShopOrders.all(req.user.id).map((order) => ({
    id: order.id,
    amount: order.total_pesewas / 100,
    items: order.items,
    quantity: order.quantity,
    status: order.status,
    date: order.created_at.slice(0, 10),
  }));
  res.json({
    account: {
      balance,
      deposits,
      withdrawals: [],
      orders,
      totalDeposited: total,
      pendingPayment: accountPendingPayment.get(req.user.id),
    },
  });
});

app.get('/api/products', requireUser, (req, res) => {
  const inventory = new Map(listShopInventory.all().map((item) => [item.product_id, item.stock]));
  res.json({
    demoOnly: true,
    enabled: demoShopEnabled,
    products: shopProducts.map((product) => ({
      id: product.id,
      symbol: product.symbol,
      name: product.name,
      category: product.category,
      price: product.pricePesewas / 100,
      stock: inventory.get(product.id) || 0,
      durationDays: product.durationDays,
      dailyIncome: product.dailyIncomePesewas === null ? null : product.dailyIncomePesewas / 100,
      expectedRevenue: product.expectedRevenuePesewas === null ? null : product.expectedRevenuePesewas / 100,
      earningTime: product.earningTime,
    })),
  });
});

app.post('/api/shop/orders', requireUser, (req, res) => {
  if (!demoShopEnabled) {
    throw new HttpError(403, 'The demo shop is available only with a Paystack test key.');
  }

  const product = shopProductsById.get(req.body.productId);
  const quantity = req.body.quantity;
  if (!product) throw new HttpError(400, 'Choose a valid shop item.');
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > product.initialStock) {
    throw new HttpError(400, `Choose a quantity from 1 to ${product.initialStock}.`);
  }

  const order = createShopOrder(req.user.id, product, quantity);
  res.status(201).json({
    order: {
      ...order,
      items: `${product.symbol} · ${product.name} x${quantity}`,
      status: 'demo',
    },
  });
});

app.post('/api/payments', requireUser, asyncRoute(async (req, res) => {
  const amount = req.body.amount;
  const amountPesewas = Math.round(Number(amount) * 100);
  if (!Number.isFinite(Number(amount)) || !Number.isSafeInteger(amountPesewas) || amountPesewas < 100 ||
      Math.abs(Number(amount) * 100 - amountPesewas) > 0.000001) {
    throw new HttpError(400, 'Enter a valid amount of at least GH₵1.00 with no more than two decimal places.');
  }

  const pending = findPendingPayment.get(req.user.id);
  if (pending) {
    throw new HttpError(409, 'A deposit is still pending. Finish or cancel it at Paystack before starting another.');
  }
  const reference = `NX${crypto.randomUUID().replace(/-/g, '')}`;
  try {
    insertPayment.run(
      reference,
      req.user.id,
      amountPesewas,
      'Mobile money',
      new Date().toISOString(),
    );
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new HttpError(409, 'A deposit is already pending. Finish or cancel it at Paystack before starting another.');
    }
    throw error;
  }

  let result;
  try {
    result = await paystackRequest('/transaction/initialize', 'POST', {
      email: req.user.email,
      amount: amountPesewas,
      currency: 'GHS',
      reference,
      channels: ['mobile_money'],
      callback_url: `${appOrigin}/payment-return`,
    });
  } catch (error) {
    markPaymentFailed.run(reference);
    throw error;
  }
  const authorizationUrl = result.data.authorization_url;
  let checkoutOrigin;
  try {
    checkoutOrigin = new URL(authorizationUrl).origin;
  } catch (error) {
    checkoutOrigin = '';
  }
  if (checkoutOrigin !== 'https://checkout.paystack.com') {
    markPaymentFailed.run(reference);
    throw new HttpError(502, 'Paystack did not return a valid checkout URL.');
  }
  res.status(201).json({
    payment: {
      reference,
      status: 'pending',
      authorizationUrl,
    },
  });
}));

app.post('/api/payments/:reference/verify', requireUser, asyncRoute(async (req, res) => {
  const payment = findPayment.get(req.params.reference, req.user.id);
  if (!payment) throw new HttpError(404, 'Payment was not found.');
  const verified = payment.status === 'pending'
    ? await verifyPayment(payment.reference)
    : payment;
  res.json({
    payment: {
      reference: verified.reference,
      status: verified.status,
      message: verified.status === 'pending' ? 'Waiting for Paystack payment confirmation.' : '',
    },
  });
}));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/index.html', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/payment-return', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/style.css', (req, res) => res.sendFile(path.join(__dirname, 'style.css')));
app.get('/data.js', (req, res) => res.sendFile(path.join(__dirname, 'data.js')));
app.get('/app.js', (req, res) => res.sendFile(path.join(__dirname, 'app.js')));

app.use((req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof SyntaxError && error.status === 400 && Object.prototype.hasOwnProperty.call(error, 'body')) {
    return res.status(400).json({ error: 'Request body must contain valid JSON.' });
  }
  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: error.message });
  }
  console.error('Unhandled server error:', error);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Nexis Holdings server listening on port ${port}`);
});
