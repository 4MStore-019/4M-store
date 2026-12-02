const express = require('express');
const { PORT, BASE_URL, PUBLIC_DIR, PAYMENT_PROVIDER, ADMIN_TOKEN } = require('./config/env');
const { db } = require('./db/database');
const { createRateLimiter } = require('./middleware/rateLimit');

const publicRoutes = require('./routes/publicRoutes');
const adminRoutes = require('./routes/adminRoutes');

const app = express();

app.disable('x-powered-by');

// Se o site ficar atrás de um proxy (Cloudflare, Nginx, Render, Railway...),
// coloque TRUST_PROXY=1 no .env. Sem isso o limitador enxerga todos os
// clientes como o mesmo IP e pode bloquear compradores de verdade.
app.set('trust proxy', Number(process.env.TRUST_PROXY) || 0);

// Cabeçalhos de segurança
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  next();
});

app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));

// Limites contra spam e tentativas em massa
app.post('/api/orders', createRateLimiter({
  windowMs: 60 * 1000,
  max: 8,
  message: 'Muitos pedidos em pouco tempo. Aguarde um minuto e tente de novo.'
}));
app.post('/api/coupons/validate', createRateLimiter({ windowMs: 60 * 1000, max: 20 }));
app.get('/api/orders/lookup', createRateLimiter({ windowMs: 60 * 1000, max: 20 }));

app.use('/api', publicRoutes);
app.use('/api/admin', adminRoutes);

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Erro interno do servidor.' });
});

function securityWarnings() {
  const isLocal = /localhost|127\.0\.0\.1/.test(BASE_URL);
  if (!isLocal && PAYMENT_PROVIDER === 'mock') {
    console.warn('[ATENÇÃO] PAYMENT_PROVIDER=mock em um site público: qualquer pessoa consegue "simular" o pagamento e receber os produtos de graça!');
  }
  if (!isLocal && !BASE_URL.startsWith('https://')) {
    console.warn('[ATENÇÃO] Site público sem HTTPS: a senha do admin e os dados dos clientes trafegam sem criptografia.');
  }
  if (ADMIN_TOKEN && (ADMIN_TOKEN.length < 16 || ADMIN_TOKEN === 'mude_este_token_super_secreto_123')) {
    console.warn('[ATENÇÃO] ADMIN_TOKEN fraco. Use pelo menos 16 caracteres aleatórios antes de publicar o site.');
  }
}

async function start() {
  await db.ensureReady();
  app.listen(PORT, () => {
    console.log(`[Digital Store Pro] Rodando em ${BASE_URL}`);
    console.log(`[Digital Store Pro] Painel Admin: ${BASE_URL}/admin.html`);
    console.log(`[Digital Store Pro] Provedor de pagamento: ${PAYMENT_PROVIDER}`);
    securityWarnings();
  });
}

start().catch((err) => {
  console.error('Falha ao iniciar o servidor:', err);
  process.exit(1);
});