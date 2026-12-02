const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const { DATA_DIR } = require('../config/env');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const dbFilePath = path.join(DATA_DIR, 'store.sqlite');
let rawDb = null;
let readyPromise = null;
let txDepth = 0;

function nowSql() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function persist() {
  if (!rawDb || txDepth > 0) return;
  const data = rawDb.export();
  fs.writeFileSync(dbFilePath, Buffer.from(data));
}

function normalizeParams(params) {
  if (params.length === 1 && params[0] && typeof params[0] === 'object' && !Array.isArray(params[0])) {
    const obj = params[0];
    const mapped = {};
    for (const [k, v] of Object.entries(obj)) {
      mapped[k.startsWith('@') || k.startsWith(':') || k.startsWith('$') ? k : `@${k}`] = v;
    }
    return mapped;
  }
  return params;
}

function createStatement(sql) {
  return {
    run(...params) {
      const bound = normalizeParams(params);
      const beforeChanges = rawDb.getRowsModified();
      rawDb.run(sql, bound);
      const lastIdRes = rawDb.exec('SELECT last_insert_rowid() AS id');
      const lastInsertRowid = lastIdRes[0]?.values?.[0]?.[0] ?? 0;
      const changes = rawDb.getRowsModified();
      persist();
      return { changes: changes || beforeChanges, lastInsertRowid };
    },
    get(...params) {
      const bound = normalizeParams(params);
      const stmt = rawDb.prepare(sql);
      try {
        stmt.bind(bound);
        if (!stmt.step()) return undefined;
        return stmt.getAsObject();
      } finally {
        stmt.free();
      }
    },
    all(...params) {
      const bound = normalizeParams(params);
      const stmt = rawDb.prepare(sql);
      const rows = [];
      try {
        stmt.bind(bound);
        while (stmt.step()) {
          rows.push(stmt.getAsObject());
        }
        return rows;
      } finally {
        stmt.free();
      }
    }
  };
}

function exec(sql) {
  rawDb.exec(sql);
  persist();
}

function transaction(fn) {
  return (...args) => {
    rawDb.exec('BEGIN TRANSACTION');
    txDepth++;
    try {
      const result = fn(...args);
      rawDb.exec('COMMIT');
      txDepth--;
      persist();
      return result;
    } catch (err) {
      txDepth--;
      try {
        rawDb.exec('ROLLBACK');
      } catch (_e) {}
      throw err;
    }
  };
}

function initSchema() {
  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Geral',
      summary TEXT NOT NULL,
      description TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      delivery_type TEXT NOT NULL CHECK (delivery_type IN ('file', 'license', 'hybrid')) DEFAULT 'file',
      file_path TEXT,
      version TEXT NOT NULL DEFAULT '1.0.0',
      active INTEGER NOT NULL DEFAULT 1,
      featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS license_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      license_key TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('available', 'assigned', 'revoked')) DEFAULT 'available',
      order_id TEXT,
      assigned_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS coupons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      discount_type TEXT NOT NULL CHECK (discount_type IN ('percentage', 'fixed')),
      discount_value INTEGER NOT NULL CHECK (discount_value > 0),
      max_uses INTEGER,
      used_count INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      product_id INTEGER NOT NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      coupon_code TEXT,
      subtotal_cents INTEGER NOT NULL,
      discount_cents INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled', 'refunded')) DEFAULT 'pending',
      payment_provider TEXT NOT NULL,
      provider_payment_id TEXT,
      provider_checkout_url TEXT,
      provider_qr_code TEXT,
      download_token TEXT UNIQUE,
      download_expires_at TEXT,
      download_count INTEGER NOT NULL DEFAULT 0,
      max_downloads INTEGER NOT NULL DEFAULT 5,
      delivered_license_key TEXT,
      created_at TEXT NOT NULL,
      paid_at TEXT,
      FOREIGN KEY (product_id) REFERENCES products(id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orders_email ON orders(customer_email);
    CREATE INDEX IF NOT EXISTS idx_orders_provider_id ON orders(provider_payment_id);
    CREATE INDEX IF NOT EXISTS idx_license_product_status ON license_keys(product_id, status);
  `);
  persist();
}

function ensureReady() {
  if (rawDb) return Promise.resolve();
  if (!readyPromise) {
    readyPromise = (async () => {
      const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.js'));
      const SQL = await initSqlJs({
        locateFile: (file) => path.join(wasmDir, file)
      });
      if (fs.existsSync(dbFilePath)) {
        const fileBuffer = fs.readFileSync(dbFilePath);
        rawDb = new SQL.Database(fileBuffer);
      } else {
        rawDb = new SQL.Database();
      }
      initSchema();
    })();
  }
  return readyPromise;
}

const db = {
  ensureReady,
  prepare: createStatement,
  exec,
  transaction,
  nowSql
};

function logAudit(actor, action, targetType, targetId = null, details = null) {
  db.prepare(`
    INSERT INTO audit_logs (actor, action, target_type, target_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    actor,
    action,
    targetType,
    targetId ? String(targetId) : null,
    details ? JSON.stringify(details) : null,
    nowSql()
  );
}

module.exports = { db, logAudit };