const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { db, logAudit } = require('../db/database');
const { STORAGE_DIR } = require('../config/env');
const { requireAdmin } = require('../middleware/auth');
const { sanitizeSlug, resolveSafeStorageFile } = require('../utils/security');
const { fulfillOrderTx } = require('../services/fulfillmentService');

const router = express.Router();
router.use(requireAdmin);

if (!fs.existsSync(STORAGE_DIR)) {
  fs.mkdirSync(STORAGE_DIR, { recursive: true });
}

const storageEngine = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, STORAGE_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const base = path
      .basename(file.originalname, ext)
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .slice(0, 50) || 'arquivo';
    cb(null, `${Date.now()}-${base}${ext}`);
  }
});

const upload = multer({
  storage: storageEngine,
  limits: { fileSize: 250 * 1024 * 1024 }
});

router.get('/dashboard', (_req, res) => {
  const stats = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM products WHERE active = 1) AS active_products,
      (SELECT COUNT(*) FROM orders) AS total_orders,
      (SELECT COUNT(*) FROM orders WHERE status = 'paid') AS paid_orders,
      (SELECT COALESCE(SUM(total_cents), 0) FROM orders WHERE status = 'paid') AS revenue_cents,
      (SELECT COUNT(*) FROM license_keys WHERE status = 'available') AS available_keys
  `).get();

  const recentLogs = db
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 25')
    .all();

  res.json({ stats, recentLogs });
});

router.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
  }
  logAudit('admin', 'FILE_UPLOADED', 'storage', req.file.filename, {
    size: req.file.size,
    originalName: req.file.originalname
  });
  res.status(201).json({
    filePath: req.file.filename,
    size: req.file.size
  });
});

router.get('/storage-files', (_req, res) => {
  const entries = fs
    .readdirSync(STORAGE_DIR, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name !== '.gitkeep')
    .map((d) => {
      const full = path.join(STORAGE_DIR, d.name);
      const st = fs.statSync(full);
      return { name: d.name, sizeBytes: st.size, updatedAt: st.mtime.toISOString() };
    });
  res.json({ files: entries });
});

router.get('/products', (_req, res) => {
  const products = db.prepare(`
    SELECT
      p.*,
      (SELECT COUNT(*) FROM license_keys lk WHERE lk.product_id = p.id AND lk.status = 'available') AS available_keys,
      (SELECT COUNT(*) FROM license_keys lk WHERE lk.product_id = p.id AND lk.status = 'assigned') AS assigned_keys
    FROM products p
    ORDER BY p.id DESC
  `).all();
  res.json({ products });
});

router.post('/products', (req, res) => {
  const {
    slug,
    title,
    category = 'Geral',
    summary,
    description,
    priceCents,
    deliveryType = 'file',
    filePath = null,
    version = '1.0.0',
    featured = false
  } = req.body || {};

  const cleanSlug = sanitizeSlug(slug);
  if (!cleanSlug || typeof title !== 'string' || !title.trim() || typeof summary !== 'string' || !summary.trim()) {
    return res.status(400).json({ error: 'Slug, título e resumo são obrigatórios.' });
  }
  if (!Number.isInteger(priceCents) || priceCents < 0) {
    return res.status(400).json({ error: 'priceCents deve ser um inteiro >= 0.' });
  }
  if (!['file', 'license', 'hybrid'].includes(deliveryType)) {
    return res.status(400).json({ error: 'deliveryType inválido.' });
  }

  let validatedFilePath = null;
  if (deliveryType === 'file' || deliveryType === 'hybrid') {
    const safeFile = resolveSafeStorageFile(filePath);
    if (!safeFile || !fs.existsSync(safeFile)) {
      return res.status(400).json({ error: 'Para entrega de arquivo, informe um filePath existente em storage/.' });
    }
    validatedFilePath = path.basename(safeFile);
  }

  try {
    const now = db.nowSql();
    const info = db.prepare(`
      INSERT INTO products (
        slug, title, category, summary, description, price_cents,
        delivery_type, file_path, version, active, featured, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(
      cleanSlug,
      title.trim(),
      String(category).trim() || 'Geral',
      summary.trim(),
      String(description || summary).trim(),
      priceCents,
      deliveryType,
      validatedFilePath,
      String(version).trim() || '1.0.0',
      featured ? 1 : 0,
      now,
      now
    );

    logAudit('admin', 'PRODUCT_CREATED', 'product', info.lastInsertRowid, { slug: cleanSlug });
    res.status(201).json({ id: info.lastInsertRowid });
  } catch (err) {
    res.status(409).json({ error: 'Slug duplicado ou falha ao criar produto.' });
  }
});

router.patch('/products/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Produto não encontrado.' });
  }

  const active = typeof req.body.active === 'boolean' ? (req.body.active ? 1 : 0) : existing.active;
  const featured = typeof req.body.featured === 'boolean' ? (req.body.featured ? 1 : 0) : existing.featured;
  const priceCents = Number.isInteger(req.body.priceCents) && req.body.priceCents >= 0 ? req.body.priceCents : existing.price_cents;
  const version = typeof req.body.version === 'string' && req.body.version.trim() ? req.body.version.trim() : existing.version;

  db.prepare(`
    UPDATE products
    SET active = ?, featured = ?, price_cents = ?, version = ?, updated_at = ?
    WHERE id = ?
  `).run(active, featured, priceCents, version, db.nowSql(), id);

  logAudit('admin', 'PRODUCT_UPDATED', 'product', id, { active, featured, priceCents, version });
  res.json({ updated: true });
});

router.post('/products/:id/keys', (req, res) => {
  const productId = Number(req.params.id);
  const product = db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
  if (!product) {
    return res.status(404).json({ error: 'Produto não encontrado.' });
  }

  const rawKeys = Array.isArray(req.body?.keys)
    ? req.body.keys
    : typeof req.body?.keysText === 'string'
      ? req.body.keysText.split(/\r?\n/)
      : [];

  const cleaned = [...new Set(rawKeys.map((k) => String(k).trim()).filter(Boolean))];
  if (cleaned.length === 0) {
    return res.status(400).json({ error: 'Nenhuma chave válida informada.' });
  }

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO license_keys (product_id, license_key, status, created_at)
    VALUES (?, ?, 'available', ?)
  `);

  let inserted = 0;
  const now = db.nowSql();
  const insertMany = db.transaction((keys) => {
    for (const k of keys) {
      const info = insertStmt.run(productId, k, now);
      inserted += info.changes;
    }
  });
  insertMany(cleaned);

  logAudit('admin', 'LICENSE_KEYS_ADDED', 'product', productId, { submitted: cleaned.length, inserted });
  res.status(201).json({ submitted: cleaned.length, inserted });
});

router.get('/coupons', (_req, res) => {
  const coupons = db.prepare('SELECT * FROM coupons ORDER BY id DESC').all();
  res.json({ coupons });
});

router.post('/coupons', (req, res) => {
  const { code, discountType, discountValue, maxUses = null, expiresAt = null } = req.body || {};
  const cleanCode = typeof code === 'string' ? code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') : '';

  if (!cleanCode || !['percentage', 'fixed'].includes(discountType) || !Number.isInteger(discountValue) || discountValue <= 0) {
    return res.status(400).json({ error: 'Dados do cupom inválidos.' });
  }
  if (discountType === 'percentage' && discountValue > 100) {
    return res.status(400).json({ error: 'Desconto percentual não pode passar de 100%.' });
  }

  try {
    const info = db.prepare(`
      INSERT INTO coupons (code, discount_type, discount_value, max_uses, expires_at, active, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `).run(
      cleanCode,
      discountType,
      discountValue,
      Number.isInteger(maxUses) && maxUses > 0 ? maxUses : null,
      expiresAt || null,
      db.nowSql()
    );
    logAudit('admin', 'COUPON_CREATED', 'coupon', cleanCode);
    res.status(201).json({ id: info.lastInsertRowid });
  } catch (err) {
    res.status(409).json({ error: 'Cupom já existente.' });
  }
});

router.get('/orders', (_req, res) => {
  const orders = db.prepare(`
    SELECT o.*, p.title AS product_title
    FROM orders o
    JOIN products p ON p.id = o.product_id
    ORDER BY o.created_at DESC
    LIMIT 100
  `).all();
  res.json({ orders });
});

router.post('/orders/:id/fulfill', (req, res) => {
  try {
    const payload = fulfillOrderTx(req.params.id, 'admin_manual');
    res.json({ order: payload });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
