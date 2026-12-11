// config.js — كل الإعدادات من متغيرات البيئة (Environment Variables)
require('dotenv').config();

const { normalizePhone } = require('./utils');

const env = process.env;

module.exports = {
  PORT: Number(env.PORT) || 3000,

  DATABASE_URL: env.DATABASE_URL || '',

  WHATSAPP_TOKEN: env.WHATSAPP_TOKEN || '',
  PHONE_NUMBER_ID: env.WHATSAPP_PHONE_NUMBER_ID || '',
  VERIFY_TOKEN: env.WHATSAPP_VERIFY_TOKEN || '',
  META_APP_SECRET: env.META_APP_SECRET || '',
  GRAPH_BASE: (env.GRAPH_API_BASE || 'https://graph.facebook.com/v23.0').replace(/\/$/, ''),

  ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY || '',
  ANTHROPIC_BASE: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
  CLAUDE_MODEL: env.CLAUDE_MODEL || 'claude-sonnet-5-5',

  DASHBOARD_PASSWORD: env.DASHBOARD_PASSWORD || '',
  PUBLIC_BASE_URL: (env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),

  MANAGER_NUMBERS: String(env.MANAGER_WHATSAPP_NUMBERS || env.MANAGER_WHATSAPP_NUMBER || '')
    .split(',')
    .map((n) => normalizePhone(n))
    .filter(Boolean),

  MANAGER_ALERT_TEMPLATE: env.MANAGER_ALERT_TEMPLATE || 'manager_alert',
  DAILY_REPORT_TEMPLATE: env.DAILY_REPORT_TEMPLATE || 'daily_report',

  COMPANY_NAME: env.COMPANY_NAME || 'أوتار النفوذ العقارية',
  CONTACT_NUMBER: env.CONTACT_NUMBER || '',
  MAX_IMAGES_PER_CARD: Math.max(1, Math.min(8, Number(env.MAX_IMAGES_PER_CARD) || 4)),

  REPORT_CRON_TOKEN: env.REPORT_CRON_TOKEN || '',
};
