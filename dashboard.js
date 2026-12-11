// dashboard.js — لوحة التحكم: إضافة العقارات + العملاء + المعاينات + التقرير
const crypto = require('crypto');
const path = require('path');
const config = require('./config');
const { pool } = require('./db');
const ai = require('./ai');
const { normalizePhone, localPhone, toEnglishDigits, riyadhDateString, shiftDate } = require('./utils');

const COOKIE_NAME = 'awtar_admin';
const MAX_IMAGES_PER_PROPERTY = 8;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // واتساب حده 5 ميجا

function registerDashboard(app, { report }) {
  const secret = config.DASHBOARD_PASSWORD;

  const tokenFor = () =>
    crypto.createHmac('sha256', `awtar:${secret}`).update('dashboard-session').digest('hex');

  function readCookie(req, name) {
    for (const part of (req.headers.cookie || '').split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === name) return decodeURIComponent(v.join('='));
    }
    return null;
  }

  function isLoggedIn(req) {
    if (!secret) return false;
    const token = readCookie(req, COOKIE_NAME);
    if (!token) return false;
    const expected = tokenFor();
    return (
      token.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))
    );
  }

  function requireLogin(req, res, next) {
    if (isLoggedIn(req)) return next();
    return res.status(401).json({ error: 'login_required' });
  }

  // حماية من تخمين كلمة السر: 5 محاولات كل 15 دقيقة
  const attempts = new Map();
  function tooManyAttempts(ip) {
    const now = Date.now();
    const a = attempts.get(ip) || { count: 0, first: now };
    if (now - a.first > 15 * 60 * 1000) {
      a.count = 0;
      a.first = now;
    }
    attempts.set(ip, a);
    return a.count >= 5;
  }

  // ---------- الصفحة ----------

  app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
  });

  // ---------- الدخول ----------

  app.post('/admin/api/login', (req, res) => {
    const ip = req.ip || 'unknown';
    if (tooManyAttempts(ip)) return res.status(429).json({ error: 'too_many' });

    const given = toEnglishDigits(req.body?.password || '').trim();
    if (!secret || given !== secret) {
      attempts.get(ip).count++;
      return res.status(401).json({ error: 'wrong_password' });
    }

    attempts.delete(ip);
    const secure = req.secure ? ' Secure;' : '';
    res.setHeader(
      'Set-Cookie',
      `${COOKIE_NAME}=${tokenFor()}; Path=/admin; HttpOnly;${secure} SameSite=Lax; Max-Age=${7 * 24 * 3600}`
    );
    res.json({ ok: true });
  });

  app.post('/admin/api/logout', (req, res) => {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/admin; HttpOnly; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });

  app.get('/admin/api/me', (req, res) => {
    res.json({ loggedIn: isLoggedIn(req), company: config.COMPANY_NAME });
  });

  // ---------- العقارات ----------

  function imageUrl(token) {
    return `${config.PUBLIC_BASE_URL}/media/${token}.jpg`;
  }

  async function loadProperties(whereSql = '', params = []) {
    const props = await pool.query(
      `SELECT * FROM properties ${whereSql} ORDER BY id DESC LIMIT 300`,
      params
    );
    if (!props.rowCount) return [];

    const ids = props.rows.map((p) => p.id);
    const imgs = await pool.query(
      `SELECT id, property_id, token FROM property_images
       WHERE property_id = ANY($1::int[]) ORDER BY position, id`,
      [ids]
    );

    return props.rows.map((p) => ({
      id: p.id,
      title: p.title,
      raw_text: p.raw_text,
      formatted_text: p.formatted_text,
      broker_name: p.broker_name,
      broker_phone: p.broker_phone,
      broker_phone_local: p.broker_phone ? localPhone(p.broker_phone) : '',
      purpose: p.purpose,
      property_type: p.property_type,
      city: p.city,
      district: p.district,
      price: p.price === null ? null : Number(p.price),
      status: p.status,
      created_at: p.created_at,
      images: imgs.rows
        .filter((i) => i.property_id === p.id)
        .map((i) => ({ id: i.id, url: `/media/${i.token}.jpg` })),
    }));
  }

  app.get('/admin/api/properties', requireLogin, async (req, res) => {
    try {
      res.json({ properties: await loadProperties() });
    } catch (err) {
      console.error('List properties error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  // data URL -> { mime, buffer }
  function parseDataUrl(value) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(String(value || ''));
    if (!m) return null;
    const buffer = Buffer.from(m[2], 'base64');
    if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) return null;
    return { mime: m[1].toLowerCase(), buffer };
  }

  async function saveImages(propertyId, images) {
    const existing = await pool.query(
      `SELECT COUNT(*)::int AS n, COALESCE(MAX(position), -1) AS maxpos
       FROM property_images WHERE property_id = $1`,
      [propertyId]
    );
    let count = existing.rows[0].n;
    let pos = Number(existing.rows[0].maxpos) + 1;
    let saved = 0;
    let skipped = 0;

    for (const item of images || []) {
      if (count >= MAX_IMAGES_PER_PROPERTY) {
        skipped++;
        continue;
      }
      const parsed = parseDataUrl(item);
      if (!parsed) {
        skipped++;
        continue;
      }
      await pool.query(
        `INSERT INTO property_images (property_id, token, mime, data, position)
         VALUES ($1, $2, $3, $4, $5)`,
        [propertyId, crypto.randomBytes(16).toString('hex'), parsed.mime, parsed.buffer, pos++]
      );
      count++;
      saved++;
    }
    return { saved, skipped };
  }

  // إضافة عقار جديد: النص الخام + رقم الوسيط + الصور → الذكاء الاصطناعي ينسق الرسالة
  app.post('/admin/api/properties', requireLogin, async (req, res) => {
    try {
      const rawText = String(req.body?.raw_text || '').trim();
      const brokerPhone = normalizePhone(req.body?.broker_phone);
      const brokerName = String(req.body?.broker_name || '').trim().slice(0, 80);

      if (rawText.length < 10) {
        return res.status(400).json({ error: 'text_required', message: 'اكتب بيانات العقار الأول' });
      }
      if (!/^\d{9,15}$/.test(brokerPhone)) {
        return res.status(400).json({ error: 'phone_required', message: 'رقم الوسيط مش صحيح' });
      }

      const formatted = await ai.formatProperty(rawText);

      const ins = await pool.query(
        `INSERT INTO properties
           (title, raw_text, formatted_text, broker_name, broker_phone, purpose, property_type, city, district, price)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [
          formatted.title,
          rawText,
          formatted.formatted_text,
          brokerName,
          brokerPhone,
          formatted.purpose,
          formatted.property_type,
          formatted.city,
          formatted.district,
          formatted.price,
        ]
      );

      const id = ins.rows[0].id;
      const imgResult = await saveImages(id, req.body?.images);
      const [property] = await loadProperties('WHERE id = $1', [id]);

      res.json({ ok: true, property, ai: formatted.ai, images: imgResult });
    } catch (err) {
      console.error('Add property error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  // تعديل عقار (الرسالة، رقم الوسيط، الحالة ...)
  app.put('/admin/api/properties/:id', requireLogin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad_id' });

      const b = req.body || {};
      const fields = [];
      const values = [];
      const add = (col, val) => {
        values.push(val);
        fields.push(`${col} = $${values.length}`);
      };

      if (typeof b.formatted_text === 'string') add('formatted_text', b.formatted_text.trim().slice(0, 1500));
      if (typeof b.title === 'string') add('title', b.title.trim().slice(0, 120));
      if (typeof b.broker_name === 'string') add('broker_name', b.broker_name.trim().slice(0, 80));
      if (typeof b.broker_phone === 'string') {
        const p = normalizePhone(b.broker_phone);
        if (!/^\d{9,15}$/.test(p)) return res.status(400).json({ error: 'phone_required', message: 'رقم الوسيط مش صحيح' });
        add('broker_phone', p);
      }
      if (typeof b.status === 'string' && ['active', 'sold', 'hidden'].includes(b.status)) add('status', b.status);

      if (!fields.length) return res.status(400).json({ error: 'nothing_to_update' });

      values.push(id);
      const r = await pool.query(
        `UPDATE properties SET ${fields.join(', ')}, updated_at = NOW() WHERE id = $${values.length} RETURNING id`,
        values
      );
      if (!r.rowCount) return res.status(404).json({ error: 'not_found' });

      const [property] = await loadProperties('WHERE id = $1', [id]);
      res.json({ ok: true, property });
    } catch (err) {
      console.error('Update property error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  // إعادة تنسيق الرسالة بالذكاء الاصطناعي من النص الخام
  app.post('/admin/api/properties/:id/reformat', requireLogin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const cur = await pool.query(`SELECT raw_text FROM properties WHERE id = $1`, [id]);
      if (!cur.rowCount) return res.status(404).json({ error: 'not_found' });

      const f = await ai.formatProperty(cur.rows[0].raw_text);
      await pool.query(
        `UPDATE properties SET title=$2, formatted_text=$3, purpose=$4, property_type=$5, city=$6, district=$7,
                price=$8, updated_at=NOW() WHERE id=$1`,
        [id, f.title, f.formatted_text, f.purpose, f.property_type, f.city, f.district, f.price]
      );
      const [property] = await loadProperties('WHERE id = $1', [id]);
      res.json({ ok: true, property, ai: f.ai });
    } catch (err) {
      console.error('Reformat error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.post('/admin/api/properties/:id/images', requireLogin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const exists = await pool.query(`SELECT 1 FROM properties WHERE id = $1`, [id]);
      if (!exists.rowCount) return res.status(404).json({ error: 'not_found' });

      const result = await saveImages(id, req.body?.images);
      const [property] = await loadProperties('WHERE id = $1', [id]);
      res.json({ ok: true, property, images: result });
    } catch (err) {
      console.error('Add images error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.delete('/admin/api/images/:id', requireLogin, async (req, res) => {
    try {
      await pool.query(`DELETE FROM property_images WHERE id = $1`, [Number(req.params.id)]);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.delete('/admin/api/properties/:id', requireLogin, async (req, res) => {
    try {
      await pool.query(`DELETE FROM properties WHERE id = $1`, [Number(req.params.id)]);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  // ---------- العملاء والمحادثات ----------

  app.get('/admin/api/customers', requireLogin, async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT c.phone, c.name, c.interest, c.first_seen, c.last_seen,
                (SELECT content FROM conversations WHERE customer_phone = c.phone AND role = 'user'
                  ORDER BY id DESC LIMIT 1) AS last_message,
                (SELECT COUNT(*)::int FROM manager_alerts WHERE customer_phone = c.phone AND kind = 'viewing') AS viewings
         FROM customers c ORDER BY c.last_seen DESC LIMIT 300`
      );
      res.json({
        customers: r.rows.map((c) => ({ ...c, phone_local: localPhone(c.phone) })),
      });
    } catch (err) {
      console.error('Customers error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.get('/admin/api/conversation/:phone', requireLogin, async (req, res) => {
    try {
      const phone = normalizePhone(req.params.phone);
      const r = await pool.query(
        `SELECT role, content, created_at FROM conversations WHERE customer_phone = $1 ORDER BY id ASC LIMIT 500`,
        [phone]
      );
      res.json({ messages: r.rows });
    } catch (err) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.get('/admin/api/viewings', requireLogin, async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT a.id, a.kind, a.customer_phone, a.property_id, a.property_title, a.broker_name,
                a.broker_phone, a.note, a.delivered, a.created_at, c.name AS customer_name
         FROM manager_alerts a LEFT JOIN customers c ON c.phone = a.customer_phone
         ORDER BY a.id DESC LIMIT 300`
      );
      res.json({
        alerts: r.rows.map((a) => ({
          ...a,
          customer_phone_local: localPhone(a.customer_phone),
          broker_phone_local: a.broker_phone ? localPhone(a.broker_phone) : '',
        })),
      });
    } catch (err) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.get('/admin/api/stats', requireLogin, async (req, res) => {
    try {
      const today = riyadhDateString();
      const r = await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM properties WHERE status = 'active') AS active_properties,
           (SELECT COUNT(DISTINCT customer_phone)::int FROM conversations
              WHERE role = 'user' AND (created_at AT TIME ZONE 'Asia/Riyadh')::date = $1::date) AS customers_today,
           (SELECT COUNT(*)::int FROM manager_alerts
              WHERE kind = 'viewing' AND (created_at AT TIME ZONE 'Asia/Riyadh')::date = $1::date) AS viewings_today`,
        [today]
      );
      res.json({ ...r.rows[0], managers: config.MANAGER_NUMBERS.length });
    } catch (err) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  // ---------- التقرير ----------

  app.post('/admin/api/send-report', requireLogin, async (req, res) => {
    try {
      const which = req.body?.which === 'yesterday' ? 'yesterday' : 'today';
      const today = riyadhDateString();
      const date = which === 'yesterday' ? shiftDate(today, -1) : today;
      const result = await report.runDailyReport(date, { manual: true });
      res.json({
        ok: true,
        delivered: result.delivered,
        recipients: result.recipients,
        stats: result.stats,
        fullText: result.fullText,
      });
    } catch (err) {
      console.error('Send report error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });
}

module.exports = { registerDashboard };
