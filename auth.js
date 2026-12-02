const { ADMIN_TOKEN } = require('../config/env');
const { timingSafeEqualStr } = require('../utils/security');

// Bloqueio por IP depois de muitas senhas erradas (proteção contra força bruta).
const MAX_FAILS = 8;
const WINDOW_MS = 15 * 60 * 1000;
const fails = new Map();

function isBlocked(ip) {
  const entry = fails.get(ip);
  if (!entry) return false;
  if (entry.resetAt <= Date.now()) {
    fails.delete(ip);
    return false;
  }
  return entry.count >= MAX_FAILS;
}

function registerFail(ip) {
  const now = Date.now();
  const entry = fails.get(ip);
  if (!entry || entry.resetAt <= now) {
    fails.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function requireAdmin(req, res, next) {
  if (!ADMIN_TOKEN) {
    return res.status(503).json({ error: 'ADMIN_TOKEN não configurado no arquivo .env.' });
  }

  const ip = req.ip || 'unknown';
  if (isBlocked(ip)) {
    return res.status(429).json({ error: 'Muitas tentativas erradas. Tente novamente em alguns minutos.' });
  }

  const provided = req.headers['x-admin-token'];
  if (typeof provided !== 'string' || !timingSafeEqualStr(provided, ADMIN_TOKEN)) {
    registerFail(ip);
    return res.status(401).json({ error: 'Token de administrador inválido ou ausente.' });
  }

  fails.delete(ip);
  next();
}

module.exports = { requireAdmin };