// server.js — السيرفر الرئيسي لبوت أوتار النفوذ
const express = require('express');
const crypto = require('crypto');
const config = require('./config');
const { pool, initDb } = require('./db');
const { handleIncoming } = require('./brain');
const { registerDashboard } = require('./dashboard');
const report = require('./report');
const { runSeed, runCsvSeed } = require('./seed');
const { normalizePhone, runInQueue, riyadhDateString, shiftDate } = require('./utils');

const app = express();
app.set('trust proxy', 1);

app.use(
  express.json({
    limit: '40mb',
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  })
);

// ---------- صحة السيرفر ----------

app.get('/', (req, res) => {
  res.status(200).send('Awtar AI Agent is running');
});

// ---------- الصور (واتساب يحمّلها من هنا) ----------

app.get('/media/:file', async (req, res) => {
  try {
    const token = String(req.params.file || '').replace(/\.(jpg|jpeg|png|webp)$/i, '');
    if (!/^[a-f0-9]{32}$/.test(token)) return res.sendStatus(404);

    const r = await pool.query(`SELECT mime, data FROM property_images WHERE token = $1`, [token]);
    if (!r.rowCount) return res.sendStatus(404);

    res.set('Content-Type', r.rows[0].mime);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(r.rows[0].data);
  } catch (err) {
    console.error('Media error:', err.message);
    res.sendStatus(500);
  }
});

// ---------- ويب هوك واتساب ----------

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && config.VERIFY_TOKEN && token === config.VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

function validSignature(req) {
  if (!config.META_APP_SECRET) return true; // التحقق اختياري
  const header = String(req.headers['x-hub-signature-256'] || '');
  if (!header.startsWith('sha256=') || !req.rawBody) return false;
  const expected = crypto.createHmac('sha256', config.META_APP_SECRET).update(req.rawBody).digest('hex');
  const given = header.slice(7);
  return (
    given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  );
}

// نتجاهل الرسايل المكررة (Meta ممكن تعيد الإرسال)
const seen = new Map();
function alreadySeen(id) {
  if (!id) return false;
  if (seen.has(id)) return true;
  seen.set(id, Date.now());
  if (seen.size > 2000) {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [k, t] of seen) if (t < cutoff) seen.delete(k);
  }
  return false;
}

app.post('/webhook', (req, res) => {
  if (!validSignature(req)) {
    console.error('🚫 ويب هوك مرفوض: التوقيع غلط (راجع META_APP_SECRET)');
    return res.sendStatus(403);
  }

  // Meta تحتاج 200 بسرعة، فنرد الأول ونكمل الشغل
  res.sendStatus(200);

  const body = req.body;
  console.log(
    `📨 ويب هوك وصل: ${body?.object || '?'} / ${body?.entry?.[0]?.changes?.[0]?.field || '?'}`
  );
  if (body?.object !== 'whatsapp_business_account') return;

  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const contacts = value.contacts || [];

      for (const message of value.messages || []) {
        if (alreadySeen(message.id)) continue;

        const from = normalizePhone(message.from);
        console.log(`📩 رسالة واردة من ...${from.slice(-4)} نوعها ${message.type}`);
        const contact = contacts.find((c) => normalizePhone(c.wa_id) === from);
        const name = contact?.profile?.name || '';

        runInQueue(from, () => handleIncoming(message, name, report)).catch((err) => {
          console.error('Process message error:', err);
        });
      }
    }
  }
});

// ---------- اللوحة ----------

registerDashboard(app, { report });

// ---------- سياسة الخصوصية (Meta تطلب رابط لها لنشر التطبيق) ----------

function privacyHtml() {
  const company = config.COMPANY_NAME;
  const contact = config.CONTACT_NUMBER
    ? `<p>للتواصل بخصوص بياناتك: ${config.CONTACT_NUMBER}</p>`
    : '<p>للتواصل بخصوص بياناتك: راسلنا على نفس رقم الواتساب الذي تتواصل معنا عليه.</p>';

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>سياسة الخصوصية — ${company}</title>
<style>
  body { font-family: Tahoma, Arial, sans-serif; max-width: 760px; margin: 0 auto; padding: 24px; line-height: 1.9; color: #222; }
  h1 { font-size: 24px; } h2 { font-size: 18px; margin-top: 28px; }
</style>
</head>
<body>
<h1>سياسة الخصوصية</h1>
<p>${company} تقدم خدمة الرد على استفسارات العملاء العقارية عبر واتساب. توضح هذه الصفحة كيف نتعامل مع بياناتك عند التواصل معنا.</p>

<h2>البيانات التي نجمعها</h2>
<p>رقم هاتفك واسمك الظاهر في واتساب، ومحتوى رسائلك التي ترسلها لنا، وطلبك العقاري (نوع العقار، الحي، الميزانية، طلب المعاينة).</p>

<h2>كيف نستخدم بياناتك</h2>
<p>نستخدمها للرد على استفساراتك، وعرض العقارات المناسبة لك، وتنسيق طلبات المعاينة مع فريقنا، وتحسين الخدمة. لا نبيع بياناتك لأي جهة.</p>

<h2>الجهات التي تعالج البيانات</h2>
<p>تتم معالجة الرسائل عبر منصة واتساب للأعمال من شركة Meta، وخدمة ذكاء اصطناعي لفهم الرسائل وصياغة الردود، واستضافة سحابية لتخزين البيانات. وقد نشارك رقمك مع وسيط العقار أو فريقنا فقط عند طلبك معاينة عقار.</p>

<h2>مدة الاحتفاظ</h2>
<p>نحتفظ بالمحادثات للمدة اللازمة لخدمتك ومتابعة طلبك، ويمكنك طلب حذفها في أي وقت.</p>

<h2>حقوقك</h2>
<p>يمكنك طلب الاطلاع على بياناتك أو تصحيحها أو حذفها، أو إيقاف التواصل معك بإرسال رسالة لنا.</p>

${contact}
<p>آخر تحديث: ${riyadhDateString()}</p>
</body>
</html>`;
}

app.get('/privacy', (req, res) => {
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(privacyHtml());
});

// ---------- رابط احتياطي للتقرير (لو الخطة مجانية والسيرفر بينام) ----------
// /cron/daily-report?key=REPORT_CRON_TOKEN

app.get('/cron/daily-report', async (req, res) => {
  if (!config.REPORT_CRON_TOKEN || req.query.key !== config.REPORT_CRON_TOKEN) {
    return res.status(403).json({ error: 'forbidden' });
  }
  try {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || ''))
      ? req.query.date
      : shiftDate(riyadhDateString(), -1);
    const result = await report.runDailyReport(date, { force: req.query.force === '1' });
    res.json(result);
  } catch (err) {
    console.error('Cron daily report error:', err.message);
    res.status(500).json({ error: 'server_error' });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// ---------- التشغيل ----------

async function start() {
  if (!config.DATABASE_URL) {
    throw new Error('DATABASE_URL غير موجود');
  }
  await initDb();

  const warnings = [];
  if (!config.WHATSAPP_TOKEN) warnings.push('WHATSAPP_TOKEN');
  if (!config.PHONE_NUMBER_ID) warnings.push('WHATSAPP_PHONE_NUMBER_ID');
  if (!config.VERIFY_TOKEN) warnings.push('WHATSAPP_VERIFY_TOKEN');
  if (!config.ANTHROPIC_API_KEY) warnings.push('ANTHROPIC_API_KEY');
  if (!config.DASHBOARD_PASSWORD) warnings.push('DASHBOARD_PASSWORD');
  if (!config.PUBLIC_BASE_URL) warnings.push('PUBLIC_BASE_URL (من غيره الصور مش هتتبعت)');
  if (!config.MANAGER_NUMBERS.length) warnings.push('MANAGER_WHATSAPP_NUMBERS');
  if (warnings.length) console.warn('⚠️ إعدادات ناقصة:', warnings.join(' ، '));

  app.listen(config.PORT, () => {
    console.log(`🚀 Awtar agent شغال على بورت ${config.PORT}`);
  });

  report.startDailyReportScheduler();

  // إضافة العقارات الجديدة من ملف properties.txt (في الخلفية)
  runCsvSeed()
    .then(() => runSeed())
    .catch((err) => console.error('Seed error:', err.message));
}

start().catch((err) => {
  console.error('فشل تشغيل السيرفر:', err);
  process.exit(1);
});
