require('dotenv').config();
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..', '..');

module.exports = {
  ROOT_DIR,
  DATA_DIR: path.join(ROOT_DIR, 'data'),
  STORAGE_DIR: path.join(ROOT_DIR, 'storage'),
  PUBLIC_DIR: path.join(ROOT_DIR, 'public'),
  PORT: Number(process.env.PORT) || 3000,
  BASE_URL: (process.env.BASE_URL || `http://localhost:${Number(process.env.PORT) || 3000}`).replace(/\/$/, ''),
  ADMIN_TOKEN: process.env.ADMIN_TOKEN || '',
  PAYMENT_PROVIDER: (process.env.PAYMENT_PROVIDER || 'mock').toLowerCase(),
  MERCADOPAGO_ACCESS_TOKEN: process.env.MERCADOPAGO_ACCESS_TOKEN || '',
  MERCADOPAGO_WEBHOOK_SECRET: process.env.MERCADOPAGO_WEBHOOK_SECRET || '',
  DEFAULT_MAX_DOWNLOADS: Number(process.env.DEFAULT_MAX_DOWNLOADS) || 5,
  DOWNLOAD_LINK_TTL_HOURS: Number(process.env.DOWNLOAD_LINK_TTL_HOURS) || 72
};
