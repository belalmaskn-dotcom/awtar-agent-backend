// whatsapp.js — إرسال الرسائل عبر واتساب (نص / صورة / قالب) وتنبيه المدير
const axios = require('axios');
const config = require('./config');
const { pool } = require('./db');
const { normalizePhone, cleanTemplateParam, safeSlice, cleanSurrogates } = require('./utils');

const SESSION_WINDOW_MS = 23 * 60 * 60 * 1000;

function endpoint() {
  return `${config.GRAPH_BASE}/${config.PHONE_NUMBER_ID}/messages`;
}

function headers() {
  return {
    Authorization: `Bearer ${config.WHATSAPP_TOKEN}`,
    'Content-Type': 'application/json',
  };
}

function errText(err) {
  const e = err.response?.data?.error;
  return e?.error_user_msg || e?.message || err.message || String(err);
}

function hasCredentials() {
  if (!config.WHATSAPP_TOKEN || !config.PHONE_NUMBER_ID) {
    console.error('⚠️ مفاتيح واتساب ناقصة (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID)');
    return false;
  }
  return true;
}

// ---------- نافذة الـ 24 ساعة ----------

async function markInbound(phone) {
  await pool.query(
    `INSERT INTO inbound_windows (phone, last_inbound_at) VALUES ($1, NOW())
     ON CONFLICT (phone) DO UPDATE SET last_inbound_at = NOW()`,
    [normalizePhone(phone)]
  );
}

async function isWithin24h(phone) {
  const r = await pool.query(
    `SELECT last_inbound_at FROM inbound_windows WHERE phone = $1`,
    [normalizePhone(phone)]
  );
  if (!r.rowCount) return false;
  return Date.now() - new Date(r.rows[0].last_inbound_at).getTime() < SESSION_WINDOW_MS;
}

// ---------- الإرسال ----------

async function sendText(to, body) {
  if (!hasCredentials()) return { ok: false, error: 'no_credentials' };
  try {
    const r = await axios.post(
      endpoint(),
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: normalizePhone(to),
        type: 'text',
        text: { preview_url: false, body: safeSlice(body, 4000) },
      },
      { headers: headers(), timeout: 30000 }
    );
    return { ok: true, id: r.data?.messages?.[0]?.id };
  } catch (err) {
    console.error('WhatsApp sendText error:', errText(err));
    return { ok: false, error: errText(err) };
  }
}

async function sendImage(to, imageUrl, caption = '') {
  if (!hasCredentials()) return { ok: false, error: 'no_credentials' };
  try {
    const image = { link: imageUrl };
    if (caption) image.caption = safeSlice(caption, 1000);
    const r = await axios.post(
      endpoint(),
      {
        messaging_product: 'whatsapp',
        to: normalizePhone(to),
        type: 'image',
        image,
      },
      { headers: headers(), timeout: 30000 }
    );
    return { ok: true, id: r.data?.messages?.[0]?.id };
  } catch (err) {
    console.error('WhatsApp sendImage error:', errText(err));
    return { ok: false, error: errText(err) };
  }
}

async function sendTemplate(to, name, params = []) {
  if (!hasCredentials()) return { ok: false, error: 'no_credentials' };
  try {
    const r = await axios.post(
      endpoint(),
      {
        messaging_product: 'whatsapp',
        to: normalizePhone(to),
        type: 'template',
        template: {
          name,
          language: { code: 'ar' },
          components: [
            {
              type: 'body',
              parameters: params.map((p) => ({ type: 'text', text: cleanTemplateParam(p, 500) })),
            },
          ],
        },
      },
      { headers: headers(), timeout: 30000 }
    );
    return { ok: true, id: r.data?.messages?.[0]?.id };
  } catch (err) {
    console.error(`WhatsApp template "${name}" error (${to}):`, errText(err));
    return { ok: false, error: errText(err) };
  }
}

// ---------- تنبيه المدير ----------
// alert = { label, phone (العميل), details (سطر واحد للقالب), text (النص الكامل) }
// لو نافذة الـ 24 ساعة مفتوحة نبعت النص الكامل، غير كده القالب المعتمد.

async function deliverAlert(to, alert) {
  if (await isWithin24h(to)) {
    const r = await sendText(to, alert.text);
    if (r.ok) return true;
  }

  const t = await sendTemplate(to, config.MANAGER_ALERT_TEMPLATE, [
    alert.label,
    `+${alert.phone}`,
    alert.details,
    `https://wa.me/${alert.phone}`,
  ]);
  if (t.ok) return true;

  console.error(
    `❌ قالب التنبيه "${config.MANAGER_ALERT_TEMPLATE}" ما اشتغل مع ${to}: ${t.error}`
  );

  // آخر محاولة: رسالة عادية (تنجح لو النافذة مفتوحة فعلاً)
  const last = await sendText(to, alert.text);
  return last.ok;
}

async function alertManagers(alert) {
  let delivered = false;
  for (const m of config.MANAGER_NUMBERS) {
    try {
      if (await deliverAlert(m, alert)) delivered = true;
    } catch (err) {
      console.error('alertManagers error:', err.message);
    }
  }
  return delivered;
}

module.exports = {
  markInbound,
  isWithin24h,
  sendText,
  sendImage,
  sendTemplate,
  deliverAlert,
  alertManagers,
};
