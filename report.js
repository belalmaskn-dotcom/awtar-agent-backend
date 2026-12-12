// report.js — التقرير اليومي للمدير: كل الناس اللي كلموا البوت في اليوم
const config = require('./config');
const { pool } = require('./db');
const wa = require('./whatsapp');
const {
  riyadhDateString,
  riyadhHour,
  shiftDate,
  arabicDateLabel,
  localPhone,
  sleep,
} = require('./utils');

const DAY_SQL = `(created_at AT TIME ZONE 'Asia/Riyadh')::date = $1::date`;

async function buildDailyReport(dateStr) {
  const customers = await pool.query(
    `SELECT c.phone, c.name, c.interest, COUNT(*) FILTER (WHERE v.role = 'user') AS msgs
     FROM conversations v
     JOIN customers c ON c.phone = v.customer_phone
     WHERE (v.created_at AT TIME ZONE 'Asia/Riyadh')::date = $1::date
     GROUP BY c.phone, c.name, c.interest
     HAVING COUNT(*) FILTER (WHERE v.role = 'user') > 0
     ORDER BY MIN(v.created_at)`,
    [dateStr]
  );

  const shown = await pool.query(
    `SELECT customer_phone, array_agg(DISTINCT property_id) AS ids
     FROM conversations
     WHERE role = 'assistant' AND property_id IS NOT NULL AND ${DAY_SQL}
     GROUP BY customer_phone`,
    [dateStr]
  );
  const shownMap = new Map(shown.rows.map((r) => [r.customer_phone, r.ids]));

  const alerts = await pool.query(
    `SELECT kind, customer_phone, property_id, property_title, broker_name, broker_phone, note
     FROM manager_alerts WHERE ${DAY_SQL} ORDER BY id`,
    [dateStr]
  );

  const viewings = alerts.rows.filter((a) => a.kind === 'viewing' || a.kind === 'handoff');
  const questions = alerts.rows.filter((a) => a.kind === 'question');

  const stats = {
    total: customers.rowCount,
    hot: shownMap.size,
    viewings: viewings.length,
    needs: new Set(questions.map((q) => q.customer_phone)).size,
  };

  const lines = [];
  lines.push(`📊 تقرير يوم ${arabicDateLabel(dateStr)} — ${config.COMPANY_NAME}`);
  lines.push('');
  lines.push(`👥 عدد العملاء اللي كلمونا: ${stats.total}`);
  lines.push(`🏠 اهتموا بعقارات: ${stats.hot}`);
  lines.push(`📅 طلبات معاينة: ${stats.viewings}`);
  lines.push(`🙋 يحتاجون تدخلك: ${stats.needs}`);

  if (!customers.rowCount) {
    lines.push('');
    lines.push('ما كلمنا أحد اليوم.');
  } else {
    lines.push('');
    lines.push('━━━━━━━━━━');

    customers.rows.forEach((c, i) => {
      lines.push('');
      lines.push(`${i + 1}) ${c.name ? c.name + ' — ' : ''}${localPhone(c.phone)}`);
      lines.push(`💬 https://wa.me/${c.phone}`);
      if (c.interest) lines.push(`🎯 الطلب: ${c.interest}`);

      const ids = shownMap.get(c.phone);
      if (ids && ids.length) lines.push(`🏷️ عقارات اتعرضت عليه: ${ids.map((n) => '#' + n).join('، ')}`);

      for (const v of viewings.filter((a) => a.customer_phone === c.phone)) {
        const what = v.kind === 'handoff' ? `🔀 حُوّل للإدارة (${String(v.note || '').split(' | ')[0] || 'طلب'})` : '✅ طلب معاينة';
        lines.push(
          `${what}${v.property_id ? `: #${v.property_id} ${v.property_title}` : ''}` +
            (v.broker_phone
              ? ` — الوسيط: ${v.broker_name ? v.broker_name + ' ' : ''}${localPhone(v.broker_phone)}`
              : '')
        );
      }

      for (const q of questions.filter((a) => a.customer_phone === c.phone)) {
        lines.push(`🙋 يحتاج تدخل: ${q.note || 'سؤال'}`);
      }
    });
  }

  return { fullText: lines.join('\n'), stats };
}

// WhatsApp حد الرسالة 4096 حرف، نقسم لو التقرير طويل
function splitText(text, max = 3500) {
  if (text.length <= max) return [text];
  const parts = [];
  let current = '';
  for (const block of text.split('\n\n')) {
    if ((current + '\n\n' + block).length > max && current) {
      parts.push(current);
      current = block;
    } else {
      current = current ? `${current}\n\n${block}` : block;
    }
  }
  if (current) parts.push(current);
  return parts;
}

async function sendFullText(to, text) {
  let ok = true;
  for (const part of splitText(text)) {
    const r = await wa.sendText(to, part);
    if (!r.ok) ok = false;
    await sleep(400);
  }
  return ok;
}

async function runDailyReport(dateStr, { force = false, manual = false } = {}) {
  if (!manual) {
    const claim = await pool.query(
      `INSERT INTO daily_reports (report_date) VALUES ($1::date)
       ON CONFLICT (report_date) DO NOTHING RETURNING report_date`,
      [dateStr]
    );
    if (!claim.rowCount && !force) return { skipped: true };
  }

  const { fullText, stats } = await buildDailyReport(dateStr);

  if (!manual) {
    await pool.query(
      `INSERT INTO daily_reports (report_date, full_text, sent_at) VALUES ($1::date, $2, NOW())
       ON CONFLICT (report_date) DO UPDATE SET full_text = $2, sent_at = NOW()`,
      [dateStr, fullText]
    );
  }

  let delivered = 0;

  for (const to of config.MANAGER_NUMBERS) {
    if (await wa.isWithin24h(to)) {
      if (await sendFullText(to, fullText)) {
        delivered += 1;
        continue;
      }
    }

    const t = await wa.sendTemplate(to, config.DAILY_REPORT_TEMPLATE, [
      arabicDateLabel(dateStr),
      String(stats.total),
      String(stats.hot),
      String(stats.viewings),
      String(stats.needs),
    ]);
    if (t.ok) delivered += 1;
  }

  console.log(`📊 تقرير ${dateStr}: ${stats.total} عميل، اتبعت لـ ${delivered}`);
  return { sent: true, delivered, stats, fullText, recipients: config.MANAGER_NUMBERS.length };
}

// المدير كتب "تقرير" أو داس زر "التقرير الكامل"
async function sendLatestReportTo(phone) {
  const r = await pool.query(
    `SELECT full_text FROM daily_reports WHERE full_text IS NOT NULL ORDER BY report_date DESC LIMIT 1`
  );
  const text = r.rows[0]?.full_text;
  if (text) {
    await sendFullText(phone, text);
  } else {
    // لسه مفيش تقرير متخزن: نبني تقرير اليوم الحالي
    const { fullText } = await buildDailyReport(riyadhDateString());
    await sendFullText(phone, fullText);
  }
}

// يبعت تقرير أمس تلقائي بعد 12 بالليل بتوقيت السعودية
function startDailyReportScheduler() {
  const tick = async () => {
    try {
      const hour = riyadhHour();
      if (hour >= 6) return;
      await runDailyReport(shiftDate(riyadhDateString(), -1));
    } catch (err) {
      console.error('Daily report error:', err.message);
    }
  };
  setInterval(tick, 60 * 1000);
  setTimeout(tick, 20 * 1000);
}

module.exports = {
  buildDailyReport,
  runDailyReport,
  sendLatestReportTo,
  startDailyReportScheduler,
};
