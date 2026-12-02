const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { db, logAudit } = require('../db/database');
const { PAYMENT_PROVIDER } = require('../config/env');
const { isValidEmail, resolveSafeStorageFile } = require('../utils/security');
const { fulfillOrderTx, buildOrderDeliveryPayload } = require('../services/fulfillmentService');
const {
  createPaymentIntent,
  verifyMercadoPagoSignature,
  fetchMercadoPagoPayment
} = require('../services/paymentService');

const router = express.Router();

function evaluateCoupon(code, subtotalCents) {
  if (!code || typeof code !== 'string') {
    return { valid: false, discountCents: 0, coupon: null };
  }
  const normalized = code.trim().toUpperCase();
  const coupon = db.prepare(`
    SELECT * FROM coupons
    WHERE code = ? AND active = 1
  `).get(normalized);

  if (!coupon) {
    return { valid: false, error: 'Cupom inválido ou inativo.' };
  }
  if (coupon.expires_at && new Date(coupon.expires_at).getTime() < Date.now()) {
    return { valid: false, error: 'Este cupom expirou.' };
  }
  if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) {
    return { valid: false, error: 'Limite de usos do cupom atingido.' };
  }

  let discountCents = 0;
  if (coupon.discount_type === 'percentage') {
    discountCents = Math.floor((subtotalCents * coupon.discount_value) / 100);
  } else {
    discountCents = Math.min(subtotalCents, coupon.discount_value);
  }

  return {
    valid: true,
    discountCents,
    coupon
  };
}

router.get('/products', (req, res) => {
  const { q = '', category = '' } = req.query;
  const search = `%${String(q).trim()}%`;
  const cat = String(category).trim();

  let sql = `
    SELECT
      p.id,
      p.slug,
      p.title,
      p.category,
      p.summary,
      p.description,
      p.price_cents,
      p.delivery_type,
      p.version,
      p.featured,
      (SELECT COUNT(*) FROM license_keys lk WHERE lk.product_id = p.id AND lk.status = 'available') AS available_keys
    FROM products p
    WHERE p.active = 1
      AND (p.title LIKE ? OR p.summary LIKE ? OR p.description LIKE ?)
  `;
  const params = [search, search, search];

  if (cat && cat !== 'Todas') {
    sql += ' AND p.category = ?';
    params.push(cat);
  }

  sql += ' ORDER BY p.featured DESC, p.id DESC';

  const products = db.prepare(sql).all(...params).map((p) => ({
    ...p,
    inStock:
      p.delivery_type === 'file'
        ? true
        : Number(p.available_keys) > 0
  }));

  const categories = db
    .prepare('SELECT DISTINCT category FROM products WHERE active = 1 ORDER BY category ASC')
    .all()
    .map((r) => r.category);

  res.json({ products, categories, paymentProvider: PAYMENT_PROVIDER });
});

router.post('/coupons/validate', (req, res) => {
  const { productId, couponCode } = req.body || {};
  const product = db.prepare('SELECT id, price_cents FROM products WHERE id = ? AND active = 1').get(productId);
  if (!product) {
    return res.status(404).json({ error: 'Produto não encontrado.' });
  }

  const check = evaluateCoupon(couponCode, product.price_cents);
  if (!check.valid) {
    return res.status(400).json({ error: check.error || 'Cupom inválido.' });
  }

  res.json({
    code: check.coupon.code,
    discountCents: check.discountCents,
    totalCents: Math.max(0, product.price_cents - check.discountCents)
  });
});

router.post('/orders', async (req, res) => {
  try {
    const { productId, customerName, customerEmail, couponCode } = req.body || {};

    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ error: 'Produto inválido.' });
    }
    if (typeof customerName !== 'string' || customerName.trim().length < 2 || customerName.trim().length > 100) {
      return res.status(400).json({ error: 'Informe seu nome completo (2 a 100 caracteres).' });
    }
    if (!isValidEmail(customerEmail)) {
      return res.status(400).json({ error: 'Informe um e-mail válido.' });
    }

    const product = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(productId);
    if (!product) {
      return res.status(404).json({ error: 'Produto não encontrado.' });
    }

    if (product.delivery_type === 'file' || product.delivery_type === 'hybrid') {
      const safeFile = resolveSafeStorageFile(product.file_path);
      if (!safeFile || !fs.existsSync(safeFile)) {
        return res.status(503).json({ error: 'Arquivo do produto temporariamente indisponível.' });
      }
    }

    if (product.delivery_type === 'license' || product.delivery_type === 'hybrid') {
      const available = Number(
        db.prepare("SELECT COUNT(*) AS cnt FROM license_keys WHERE product_id = ? AND status = 'available'").get(product.id).cnt
      );
      if (available <= 0) {
        return res.status(409).json({ error: 'Produto esgotado (sem chaves de licença em estoque).' });
      }
    }

    let discountCents = 0;
    let appliedCouponCode = null;
    if (couponCode && String(couponCode).trim()) {
      const check = evaluateCoupon(couponCode, product.price_cents);
      if (!check.valid) {
        return res.status(400).json({ error: check.error });
      }
      discountCents = check.discountCents;
      appliedCouponCode = check.coupon.code;
    }

    const subtotalCents = product.price_cents;
    const totalCents = Math.max(0, subtotalCents - discountCents);
    const orderId = crypto.randomUUID();

    db.prepare(`
      INSERT INTO orders (
        id, product_id, customer_name, customer_email, coupon_code,
        subtotal_cents, discount_cents, total_cents, status, payment_provider, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(
      orderId,
      product.id,
      customerName.trim(),
      customerEmail.trim().toLowerCase(),
      appliedCouponCode,
      subtotalCents,
      discountCents,
      totalCents,
      PAYMENT_PROVIDER,
      db.nowSql()
    );

    if (totalCents === 0) {
      const fulfilled = fulfillOrderTx(orderId, 'coupon_100');
      return res.status(201).json({
        order: fulfilled,
        payment: { mode: 'free_coupon' }
      });
    }

    const orderRecord = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    const payment = await createPaymentIntent(orderRecord, product);

    db.prepare(`
      UPDATE orders
      SET provider_payment_id = ?, provider_checkout_url = ?, provider_qr_code = ?
      WHERE id = ?
    `).run(payment.providerPaymentId, payment.checkoutUrl, payment.qrCode, orderId);

    logAudit('customer', 'ORDER_CREATED', 'order', orderId, {
      productId: product.id,
      totalCents,
      provider: payment.provider
    });

    const freshOrder = db.prepare(`
      SELECT o.*, p.delivery_type, p.title AS product_title
      FROM orders o
      JOIN products p ON p.id = o.product_id
      WHERE o.id = ?
    `).get(orderId);

    res.status(201).json({
      order: buildOrderDeliveryPayload(freshOrder),
      payment
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Erro interno ao criar pedido.' });
  }
});

router.get('/orders/lookup', (req, res) => {
  const { orderId, email } = req.query;
  if (typeof orderId !== 'string' || !orderId.trim() || !isValidEmail(email)) {
    return res.status(400).json({ error: 'Informe o ID do pedido e o e-mail usado na compra.' });
  }

  const order = db.prepare(`
    SELECT o.*, p.delivery_type, p.title AS product_title
    FROM orders o
    JOIN products p ON p.id = o.product_id
    WHERE o.id = ? AND o.customer_email = ?
  `).get(orderId.trim(), String(email).trim().toLowerCase());

  if (!order) {
    return res.status(404).json({ error: 'Pedido não encontrado para este e-mail.' });
  }

  res.json({
    order: buildOrderDeliveryPayload(order),
    payment: {
      provider: order.payment_provider,
      checkoutUrl: order.provider_checkout_url,
      qrCode: order.provider_qr_code
    }
  });
});

router.post('/orders/:id/confirm-mock', (req, res) => {
  if (PAYMENT_PROVIDER !== 'mock') {
    return res.status(403).json({ error: 'Endpoint disponível apenas quando PAYMENT_PROVIDER=mock.' });
  }

  try {
    const fulfilled = fulfillOrderTx(req.params.id, 'mock_checkout');
    res.json({ order: fulfilled });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/webhooks/mercadopago', async (req, res) => {
  try {
    if (!verifyMercadoPagoSignature(req)) {
      return res.status(401).json({ error: 'Assinatura de webhook inválida.' });
    }

    const topic = req.body?.type || req.query?.topic;
    const paymentId = req.body?.data?.id || req.query?.['data.id'];

    if (topic === 'payment' && paymentId) {
      const mpPayment = await fetchMercadoPagoPayment(paymentId);
      if (mpPayment.status === 'approved' && mpPayment.external_reference) {
        fulfillOrderTx(mpPayment.external_reference, 'webhook_mercadopago');
      }
    }

    res.status(200).json({ received: true });
  } catch (err) {
    logAudit('webhook', 'WEBHOOK_ERROR', 'mercadopago', null, { message: err.message });
    res.status(500).json({ error: 'Erro ao processar webhook.' });
  }
});

router.get('/download/:token', (req, res) => {
  const { token } = req.params;
  if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) {
    return res.status(400).json({ error: 'Token de download inválido.' });
  }

  const order = db.prepare(`
    SELECT o.*, p.file_path, p.slug, p.version
    FROM orders o
    JOIN products p ON p.id = o.product_id
    WHERE o.download_token = ?
  `).get(token);

  if (!order || order.status !== 'paid') {
    return res.status(403).json({ error: 'Acesso negado.' });
  }

  if (order.download_expires_at && new Date(order.download_expires_at).getTime() < Date.now()) {
    return res.status(410).json({ error: 'Este link de download expirou.' });
  }

  if (order.download_count >= order.max_downloads) {
    return res.status(410).json({ error: 'Limite máximo de downloads atingido para este pedido.' });
  }

  const safeFile = resolveSafeStorageFile(order.file_path);
  if (!safeFile || !fs.existsSync(safeFile)) {
    return res.status(404).json({ error: 'Arquivo não encontrado no servidor.' });
  }

  db.prepare('UPDATE orders SET download_count = download_count + 1 WHERE id = ?').run(order.id);
  logAudit('customer', 'FILE_DOWNLOADED', 'order', order.id, {
    attempt: order.download_count + 1
  });

  const ext = path.extname(safeFile);
  res.download(safeFile, `${order.slug}-v${order.version}${ext}`);
});

module.exports = router;
