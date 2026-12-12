// dashboard.js — لوحة التحكم: إضافة العقارات + العملاء + المعاينات + التقرير
const crypto = require('crypto');
const path = require('path');
const config = require('./config');
const { pool } = require('./db');
const ai = require('./ai');
const wa = require('./whatsapp');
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


  // ---------- تطبيق الجوال (PWA): يتثبّت على الشاشة الرئيسية ----------
  const ICON_192 = Buffer.from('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', 'base64');
  const ICON_512 = Buffer.from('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', 'base64');
  const ICON_MASK = Buffer.from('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', 'base64');
  app.get('/admin/manifest.webmanifest', (req, res) => {
    res.type('application/manifest+json').json({
      name: 'لوحة أوتار النفوذ', short_name: 'أوتار النفوذ', lang: 'ar', dir: 'rtl',
      start_url: '/admin', scope: '/admin', display: 'standalone',
      background_color: '#0a111f', theme_color: '#0a111f',
      icons: [
        { src: '/admin/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/admin/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/admin/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    });
  });
  app.get('/admin/icon-192.png', (req, res) => res.type('image/png').set('Cache-Control', 'public, max-age=86400').send(ICON_192));
  app.get('/admin/icon-512.png', (req, res) => res.type('image/png').set('Cache-Control', 'public, max-age=86400').send(ICON_512));
  app.get('/admin/icon-maskable.png', (req, res) => res.type('image/png').set('Cache-Control', 'public, max-age=86400').send(ICON_MASK));
  app.get('/admin/sw.js', (req, res) => {
    res.type('application/javascript').set('Service-Worker-Allowed', '/admin').set('Cache-Control', 'no-cache')
      .send("self.addEventListener('install',function(){self.skipWaiting();});self.addEventListener('activate',function(e){e.waitUntil(self.clients.claim());});self.addEventListener('fetch',function(){});");
  });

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

  async function loadProperties(whereSql = '', params = [], limit = 300, offset = 0) {
    const props = await pool.query(
      `SELECT * FROM properties ${whereSql} ORDER BY id DESC LIMIT ${Number(limit) || 300} OFFSET ${Number(offset) || 0}`,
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

  // قائمة العقارات: بحث + فلاتر + صفحات (limit/offset)
  app.get('/admin/api/properties', requireLogin, async (req, res) => {
    try {
      const q = req.query || {};
      const where = [];
      const params = [];
      const add = (sql, v) => {
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };

      const text = String(q.q || '').trim().slice(0, 80);
      if (text) {
        const digits = toEnglishDigits(text).replace(/\D/g, '');
        params.push(`%${text}%`);
        const i = params.length;
        let cond = `(title ILIKE $${i} OR district ILIKE $${i} OR property_type ILIKE $${i} OR broker_name ILIKE $${i} OR raw_text ILIKE $${i} OR CAST(id AS TEXT) = TRIM('%' FROM $${i})`;
        if (digits.length >= 4) {
          params.push(`%${digits}%`);
          cond += ` OR broker_phone LIKE $${params.length}`;
        }
        where.push(cond + ')');
      }
      if (['active', 'sold', 'hidden'].includes(q.status)) add('status = ?', q.status);
      if (['sale', 'rent'].includes(q.purpose)) add('purpose = ?', q.purpose);
      if (q.type) add('property_type = ?', String(q.type).slice(0, 60));
      if (q.broker) add('broker_phone = ?', normalizePhone(q.broker));
      if (String(q.no_images) === '1') where.push('NOT EXISTS (SELECT 1 FROM property_images i WHERE i.property_id = properties.id)');

      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = (await pool.query(`SELECT COUNT(*)::int AS n FROM properties ${whereSql}`, params)).rows[0].n;

      const hasPaging = q.limit !== undefined;
      const limit = hasPaging ? Math.min(Math.max(Number(q.limit) || 24, 1), 100) : 300;
      const offset = hasPaging ? Math.max(Number(q.offset) || 0, 0) : 0;

      res.json({ properties: await loadProperties(whereSql, params, limit, offset), total });
    } catch (err) {
      console.error('List properties error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  // تفاصيل عقار واحد
  app.get('/admin/api/properties/:id(\\d+)', requireLogin, async (req, res) => {
    try {
      const [property] = await loadProperties('WHERE id = $1', [Number(req.params.id)]);
      if (!property) return res.status(404).json({ error: 'not_found' });
      const alerts = await pool.query(
        `SELECT a.id, a.kind, a.customer_phone, a.note, a.delivered, a.created_at, c.name AS customer_name
         FROM manager_alerts a LEFT JOIN customers c ON c.phone = a.customer_phone
         WHERE a.property_id = $1 ORDER BY a.id DESC LIMIT 20`,
        [property.id]
      );
      res.json({
        property,
        alerts: alerts.rows.map((a) => ({ ...a, customer_phone_local: localPhone(a.customer_phone) })),
      });
    } catch (err) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  // أنواع العقارات والوسطاء (للفلاتر وتبويب الوسطاء)
  app.get('/admin/api/facets', requireLogin, async (req, res) => {
    try {
      const types = await pool.query(
        `SELECT property_type AS name, COUNT(*)::int AS n FROM properties
         WHERE property_type <> '' GROUP BY property_type ORDER BY n DESC`
      );
      const brokers = await pool.query(
        `SELECT broker_phone AS phone,
                (ARRAY_AGG(NULLIF(broker_name, '') ORDER BY (broker_name = '') , id DESC))[1] AS name,
                COUNT(*)::int AS n,
                COUNT(*) FILTER (WHERE status = 'active')::int AS active
         FROM properties WHERE broker_phone <> '' GROUP BY broker_phone ORDER BY n DESC`
      );
      res.json({
        types: types.rows,
        brokers: brokers.rows.map((b) => ({ ...b, name: b.name || '', phone_local: localPhone(b.phone) })),
      });
    } catch (err) {
      console.error('Facets error:', err.message);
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
      if (typeof b.property_type === 'string') add('property_type', b.property_type.trim().slice(0, 60));
      if (typeof b.city === 'string') add('city', b.city.trim().slice(0, 80));
      if (typeof b.district === 'string') add('district', b.district.trim().slice(0, 120));
      if (typeof b.purpose === 'string' && ['sale', 'rent', ''].includes(b.purpose)) add('purpose', b.purpose);
      if (b.price !== undefined) {
        const n = Number(String(b.price ?? '').replace(/[^\d.]/g, ''));
        add('price', Number.isFinite(n) && n > 0 ? n : null);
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
        `SELECT c.phone, c.name, c.interest, c.first_seen, c.last_seen, c.bot_paused,
                (SELECT content FROM conversations WHERE customer_phone = c.phone
                  ORDER BY id DESC LIMIT 1) AS last_message,
                (SELECT role FROM conversations WHERE customer_phone = c.phone
                  ORDER BY id DESC LIMIT 1) AS last_role,
                (SELECT COUNT(*)::int FROM manager_alerts WHERE customer_phone = c.phone AND kind IN ('viewing','handoff')) AS viewings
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

  // تفاصيل عميل: بياناته + محادثته + تنبيهاته
  app.get('/admin/api/customers/:phone', requireLogin, async (req, res) => {
    try {
      const phone = normalizePhone(req.params.phone);
      const c = await pool.query(`SELECT phone, name, interest, first_seen, last_seen, bot_paused FROM customers WHERE phone = $1`, [phone]);
      if (!c.rowCount) return res.status(404).json({ error: 'not_found' });
      const msgs = await pool.query(
        `SELECT role, content, created_at FROM conversations WHERE customer_phone = $1 ORDER BY id ASC LIMIT 500`,
        [phone]
      );
      const alerts = await pool.query(
        `SELECT id, kind, property_id, property_title, broker_name, broker_phone, note, delivered, created_at
         FROM manager_alerts WHERE customer_phone = $1 ORDER BY id DESC LIMIT 50`,
        [phone]
      );
      res.json({
        customer: { ...c.rows[0], phone_local: localPhone(phone) },
        messages: msgs.rows,
        alerts: alerts.rows.map((a) => ({ ...a, broker_phone_local: a.broker_phone ? localPhone(a.broker_phone) : '' })),
      });
    } catch (err) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  // إيقاف / تشغيل البوت لعميل
  app.post('/admin/api/customers/:phone/pause', requireLogin, async (req, res) => {
    try {
      const phone = normalizePhone(req.params.phone);
      const paused = req.body?.paused === true;
      const r = await pool.query(
        `UPDATE customers SET bot_paused = $2, bot_paused_at = CASE WHEN $2 THEN NOW() ELSE NULL END WHERE phone = $1 RETURNING phone`,
        [phone, paused]
      );
      if (!r.rowCount) return res.status(404).json({ error: 'not_found' });
      res.json({ ok: true, paused });
    } catch (err) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  // الإدارة ترد على العميل من اللوحة (يتحفظ في المحادثة باسم "الإدارة")
  app.post('/admin/api/customers/:phone/send', requireLogin, async (req, res) => {
    try {
      const phone = normalizePhone(req.params.phone);
      const text = String(req.body?.text || '').trim().slice(0, 3000);
      if (!text) return res.status(400).json({ error: 'text_required', message: 'اكتب الرسالة الأول' });
      const exists = await pool.query(`SELECT 1 FROM customers WHERE phone = $1`, [phone]);
      if (!exists.rowCount) return res.status(404).json({ error: 'not_found' });

      const sent = await wa.sendText(phone, text);
      if (!sent.ok) {
        return res.status(502).json({
          error: 'send_failed',
          message: 'ما قدرتش أبعت الرسالة. غالباً مرّ أكتر من 24 ساعة على آخر رسالة من العميل، كلّمه من واتساب مباشرة.',
        });
      }
      await pool.query(`INSERT INTO conversations (customer_phone, role, content) VALUES ($1, 'agent', $2)`, [phone, text]);
      res.json({ ok: true });
    } catch (err) {
      console.error('Agent send error:', err.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  // نظرة عامة: أرقام + عملاء آخر 7 أيام + أحدث التنبيهات والعملاء
  app.get('/admin/api/overview', requireLogin, async (req, res) => {
    try {
      const today = riyadhDateString();
      const days = await pool.query(
        `SELECT (created_at AT TIME ZONE 'Asia/Riyadh')::date::text AS d, COUNT(DISTINCT customer_phone)::int AS n
         FROM conversations
         WHERE role = 'user' AND created_at > NOW() - INTERVAL '10 days'
         GROUP BY 1 ORDER BY 1`
      );
      const map = new Map(days.rows.map((r) => [r.d, r.n]));
      const last7 = [];
      for (let i = 6; i >= 0; i--) {
        const d = shiftDate(today, -i);
        last7.push({ date: d, n: map.get(d) || 0 });
      }
      const alerts = await pool.query(
        `SELECT a.id, a.kind, a.customer_phone, a.property_id, a.property_title, a.broker_name, a.broker_phone,
                a.note, a.delivered, a.created_at, c.name AS customer_name
         FROM manager_alerts a LEFT JOIN customers c ON c.phone = a.customer_phone
         ORDER BY a.id DESC LIMIT 6`
      );
      const customers = await pool.query(
        `SELECT phone, name, interest, last_seen FROM customers ORDER BY last_seen DESC LIMIT 6`
      );
      res.json({
        last7,
        alerts: alerts.rows.map((a) => ({
          ...a,
          customer_phone_local: localPhone(a.customer_phone),
          broker_phone_local: a.broker_phone ? localPhone(a.broker_phone) : '',
        })),
        customers: customers.rows.map((c) => ({ ...c, phone_local: localPhone(c.phone) })),
      });
    } catch (err) {
      console.error('Overview error:', err.message);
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
           (SELECT COUNT(*)::int FROM properties) AS total_properties,
           (SELECT COUNT(*)::int FROM properties WHERE status = 'sold') AS sold_properties,
           (SELECT COUNT(*)::int FROM properties WHERE status = 'hidden') AS hidden_properties,
           (SELECT COUNT(*)::int FROM properties p WHERE NOT EXISTS (SELECT 1 FROM property_images i WHERE i.property_id = p.id)) AS no_image_properties,
           (SELECT COUNT(*)::int FROM customers) AS customers_total,
           (SELECT COUNT(*)::int FROM manager_alerts WHERE delivered = FALSE) AS undelivered_alerts,
           (SELECT COUNT(DISTINCT customer_phone)::int FROM conversations
              WHERE role = 'user' AND (created_at AT TIME ZONE 'Asia/Riyadh')::date = $1::date) AS customers_today,
           (SELECT COUNT(*)::int FROM manager_alerts
              WHERE kind IN ('viewing','handoff') AND (created_at AT TIME ZONE 'Asia/Riyadh')::date = $1::date) AS viewings_today`,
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
