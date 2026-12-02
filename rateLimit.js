// Limitador de requisições simples, em memória (sem dependências).
// Guarda quantas vezes cada IP fez uma ação dentro de uma janela de tempo.

function createRateLimiter({ windowMs, max, message }) {
  const hits = new Map();

  const cleaner = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, 60 * 1000);
  cleaner.unref();

  return function rateLimit(req, res, next) {
    const key = req.ip || 'unknown';
    const now = Date.now();
    let entry = hits.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;
    if (entry.count > max) {
      const retry = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retry));
      return res.status(429).json({ error: message || 'Muitas tentativas. Aguarde um pouco e tente de novo.' });
    }
    next();
  };
}

module.exports = { createRateLimiter };