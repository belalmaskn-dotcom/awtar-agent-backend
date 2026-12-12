// brain.js — عقل البوت: يستقبل رسالة العميل، يرد، يعرض العقارات بصورها،
// ولما العميل يطلب معاينة يبعت للمدير رقم العميل + العقار + رقم الوسيط.
const config = require('./config');
const { pool } = require('./db');
const wa = require('./whatsapp');
const ai = require('./ai');
const { normalizePhone, localPhone, sleep, safeSlice } = require('./utils');

const HISTORY_LIMIT = 16;

const FALLBACK_REPLY =
  'أهلاً وحياك الله 🌹 وصلتنا رسالتك، وبيتواصل معك أحد من فريقنا بأقرب وقت.';

function isManager(phone) {
  return config.MANAGER_NUMBERS.includes(normalizePhone(phone));
}

function extractText(message) {
  if (!message) return '';
  if (message.type === 'text') return String(message.text?.body || '').trim();
  if (message.type === 'button') return String(message.button?.text || message.button?.payload || '').trim();
  if (message.type === 'interactive') {
    const i = message.interactive || {};
    return String(i.button_reply?.title || i.list_reply?.title || '').trim();
  }
  return '';
}

// ---------- قاعدة البيانات ----------

async function saveMessage(phone, role, content, propertyId = null) {
  await pool.query(
    `INSERT INTO conversations (customer_phone, role, content, property_id) VALUES ($1, $2, $3, $4)`,
    [phone, role, content, propertyId]
  );
}

async function getHistory(phone) {
  const r = await pool.query(
    `SELECT role, content FROM (
       SELECT id, CASE WHEN role = 'agent' THEN 'assistant' ELSE role END AS role, content FROM conversations
       WHERE customer_phone = $1 ORDER BY id DESC LIMIT $2
     ) t ORDER BY id ASC`,
    [phone, HISTORY_LIMIT]
  );
  return r.rows;
}

// تنظيف عربي للمقارنة (تشكيل، همزات، ة/ه، ى/ي، أرقام)
function normAr(t = '') {
  return String(t)
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

const STOP = new Set(['ابغي','ابغى','ابي','ابى','اريد','عندكم','عندك','هل','فيه','في','من','عن','على','مع','الي','اللي','وش','ايش','كم','لو','سلام','عليكم','مرحبا','هلا','اهلا','ممكن','لي','لنا','او','ثم','هذا','هذه','ابحث','ادور','محتاج','مناسب','مناسبه','عقار','عقارات','المدينه','المنوره','بالمدينه','للبيع','للايجار','الله','يعطيك','العافيه','شكرا','تمام','طيب','اوكي','نعم','لا'])

const SYN = { فلل: 'فيلا', فيلات: 'فيلا', شقق: 'شقه', اراضي: 'ارض', مزارع: 'مزرعه', عمائر: 'عماره', استراحات: 'استراحه', ادوار: 'دور', محطات: 'محطه', فنادق: 'فندق' };

// نختار العقارات الأقرب لكلام العميل (الكتالوج كبير، فما نرسلش كله للذكاء الاصطناعي)
async function getActiveProperties(queryText = '') {
  const r = await pool.query(
    `SELECT id, title, formatted_text, purpose, property_type, city, district, price
     FROM properties WHERE status = 'active' ORDER BY id DESC`
  );
  const rows = r.rows;
  const LIMIT = 50;
  if (rows.length <= LIMIT) return rows;

  const q = normAr(queryText);
  const tokens = [...new Set(
    (q.match(/[\u0621-\u064Aa-z0-9]+/g) || [])
      .map((w) => w.replace(/^(وال|بال|لل|ال)/, ''))
      .map((w) => SYN[w] || w)
      .map((w) => (w.endsWith('ات') && w.length > 4 ? w.slice(0, -2) : w))
      .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
  )];
  const wantsRent = /ايجار|اجار|مؤجر|للايجار/.test(q);
  const wantsSale = /بيع|شراء|تملك|اشتري|اشتر/.test(q) || (!wantsRent && /ابغي اشتري|ابي اشتري/.test(q));

  const scored = rows.map((p) => {
    const head = normAr(`${p.property_type} ${p.district} ${p.city} ${p.title}`);
    const body = normAr(String(p.formatted_text || '').slice(0, 400));
    let score = 0;
    for (const t of tokens) {
      if (head.includes(t)) score += 4;
      else if (body.includes(t)) score += 1;
    }
    if (wantsRent && p.purpose === 'rent') score += 3;
    if (wantsRent && p.purpose === 'sale') score -= 3;
    if (wantsSale && p.purpose === 'sale') score += 1;
    return { p, score };
  });

  scored.sort((a, b) => b.score - a.score || b.p.id - a.p.id);
  return scored.slice(0, LIMIT).map((x) => x.p);
}

async function getPropertyFull(id) {
  const r = await pool.query(`SELECT * FROM properties WHERE id = $1`, [id]);
  return r.rows[0] || null;
}

async function getPropertyImages(id) {
  const r = await pool.query(
    `SELECT token FROM property_images WHERE property_id = $1 ORDER BY position, id`,
    [id]
  );
  return r.rows;
}

async function upsertCustomer(phone, name) {
  await pool.query(
    `INSERT INTO customers (phone, name, last_seen) VALUES ($1, $2, NOW())
     ON CONFLICT (phone) DO UPDATE SET
       last_seen = NOW(),
       name = CASE WHEN customers.name = '' THEN EXCLUDED.name ELSE customers.name END`,
    [phone, safeSlice(name, 60)]
  );
}

async function updateCustomerInfo(phone, { name, interest }) {
  if (name) {
    await pool.query(
      `UPDATE customers SET name = $2 WHERE phone = $1 AND (name = '' OR name IS NULL)`,
      [phone, name]
    );
  }
  if (interest) {
    await pool.query(`UPDATE customers SET interest = $2 WHERE phone = $1`, [phone, interest]);
  }
}

// ---------- إرسال بطاقة العقار (صور + وصف) ----------

function imageUrl(token) {
  return `${config.PUBLIC_BASE_URL}/media/${token}.jpg`;
}

async function sendPropertyCard(phone, property) {
  const images = (await getPropertyImages(property.id)).slice(0, config.MAX_IMAGES_PER_CARD);
  const text = String(property.formatted_text || '').trim() || property.title;
  let sentAny = false;

  if (images.length && config.PUBLIC_BASE_URL) {
    const captionFits = text.length <= 1000;
    const first = await wa.sendImage(phone, imageUrl(images[0].token), captionFits ? text : '');
    sentAny = first.ok;

    if (first.ok && !captionFits) {
      await sleep(300);
      await wa.sendText(phone, text);
    }

    if (first.ok) {
      for (const img of images.slice(1)) {
        await sleep(400);
        await wa.sendImage(phone, imageUrl(img.token));
      }
    } else {
      // الصورة فشلت: نبعت الوصف على الأقل
      const t = await wa.sendText(phone, text);
      sentAny = t.ok;
    }
  } else {
    const t = await wa.sendText(phone, text);
    sentAny = t.ok;
  }

  return sentAny;
}

// ---------- تنبيهات المدير ----------

async function notifyViewing({ phone, customerName, property, time }) {
  const brokerName = property.broker_name || '';
  const brokerLocal = property.broker_phone ? localPhone(property.broker_phone) : 'غير مسجل';
  const brokerIntl = normalizePhone(property.broker_phone);
  const customerLabel = customerName ? `${customerName} — ` : '';

  const text =
`🏠 طلب معاينة جديد

👤 العميل: ${customerLabel}+${phone}
💬 تواصل معه: https://wa.me/${phone}

🏷️ العقار: #${property.id} — ${property.title}

👨‍💼 صاحب العقار / الوسيط: ${brokerName ? brokerName + ' — ' : ''}${brokerLocal}
${brokerIntl ? `💬 واتساب الوسيط: https://wa.me/${brokerIntl}` : ''}
${time ? `\n⏰ الوقت المفضل للعميل: ${time}` : ''}

العميل عايز يعاين العقار ده، والعقار عند الوسيط المذكور فوق.`.replace(/\n{3,}/g, '\n\n');

  const details =
    `العقار #${property.id} ${property.title} — الوسيط: ${brokerName ? brokerName + ' ' : ''}${brokerLocal}` +
    `${time ? ` — الوقت: ${time}` : ''}`;

  const delivered = await wa.alertManagers({
    label: 'طلب معاينة جديد 🏠',
    phone,
    details,
    text,
  });

  await pool.query(
    `INSERT INTO manager_alerts
       (kind, customer_phone, property_id, property_title, broker_name, broker_phone, note, delivered)
     VALUES ('viewing', $1, $2, $3, $4, $5, $6, $7)`,
    [phone, property.id, property.title, brokerName, property.broker_phone || '', time || '', delivered]
  );

  return delivered;
}

const HANDOFF_LABEL = {
  property: 'طلب عقار',
  photos: 'طلب صور',
  video: 'طلب فيديو',
  location: 'طلب موقع',
  viewing: 'طلب معاينة',
  other: 'عميل يحتاج تدخلك',
};
const HANDOFF_ICON = { property: '🏡', photos: '🖼️', video: '🎬', location: '📍', viewing: '🏠', other: '🙋' };

// تحويل العميل للإدارة: رقم العميل + طلبه + احتياجه + العقارات المرشحة وأرقام وسطائها
async function notifyHandoff({ phone, customerName, type, properties, time, interest, reason, lastMessage }) {
  const label = HANDOFF_LABEL[type] || HANDOFF_LABEL.other;
  const icon = HANDOFF_ICON[type] || '🙋';
  const customerLabel = customerName ? `${customerName} — ` : '';

  const propLines = properties.map((p) => {
    const local = p.broker_phone ? localPhone(p.broker_phone) : 'غير مسجل';
    const intl = normalizePhone(p.broker_phone);
    return `🏷️ #${p.id} — ${p.title}\n   👨‍💼 ${p.broker_name ? p.broker_name + ' — ' : ''}${local}${intl ? `\n   💬 https://wa.me/${intl}` : ''}`;
  });

  const text =
`${icon} ${label}

👤 العميل: ${customerLabel}+${phone}
💬 تواصل معه: https://wa.me/${phone}
${interest ? `\n🎯 احتياجه: ${interest}` : ''}${time ? `\n⏰ الوقت المفضل: ${time}` : ''}${reason ? `\n📝 ملاحظة: ${reason}` : ''}
${propLines.length ? `\nالعقارات المرشحة وأرقام وسطائها:\n${propLines.join('\n')}` : '\n(ما حدد عقار معين — اعرف منه المطلوب)'}
${lastMessage ? `\nآخر رسالة منه:\n${safeSlice(lastMessage, 300)}` : ''}`.replace(/\n{3,}/g, '\n\n');

  const details =
    `${interest ? 'احتياجه: ' + interest + ' — ' : ''}` +
    (properties.length
      ? properties.map((p) => `#${p.id} ${p.title} (الوسيط: ${p.broker_phone ? localPhone(p.broker_phone) : 'غير مسجل'})`).join(' | ')
      : 'ما حدد عقار معين') +
    `${time ? ` — الوقت: ${time}` : ''}`;

  const delivered = await wa.alertManagers({ label: `${label} ${icon}`, phone, details, text });

  const first = properties[0] || null;
  const note = [label, interest ? `احتياجه: ${interest}` : '', time ? `الوقت: ${time}` : '', reason ? `ملاحظة: ${reason}` : '',
    properties.length > 1 ? `عقارات مرشحة: ${properties.map((p) => '#' + p.id).join('، ')}` : '']
    .filter(Boolean).join(' | ');

  await pool.query(
    `INSERT INTO manager_alerts
       (kind, customer_phone, property_id, property_title, broker_name, broker_phone, note, delivered)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      type === 'viewing' && properties.length === 1 ? 'viewing' : 'handoff',
      phone,
      first ? first.id : null,
      first ? first.title : '',
      first ? first.broker_name || '' : '',
      first ? first.broker_phone || '' : '',
      note,
      delivered,
    ]
  );

  return delivered;
}

async function notifyQuestion({ phone, customerName, reason, lastMessage }) {
  const customerLabel = customerName ? `${customerName} — ` : '';
  const text =
`🙋 عميل يحتاج تدخلك

👤 العميل: ${customerLabel}+${phone}
💬 تواصل معه: https://wa.me/${phone}

📝 السبب: ${reason || 'سؤال البوت ما قدر يجاوبه'}
${lastMessage ? `\nآخر رسالة منه:\n${safeSlice(lastMessage, 300)}` : ''}`;

  const delivered = await wa.alertManagers({
    label: 'عميل يحتاج تدخلك 🙋',
    phone,
    details: `${reason || 'سؤال البوت ما قدر يجاوبه'}${lastMessage ? ` — آخر رسالة: ${safeSlice(lastMessage, 150)}` : ''}`,
    text,
  });

  await pool.query(
    `INSERT INTO manager_alerts (kind, customer_phone, note, delivered)
     VALUES ('question', $1, $2, $3)`,
    [phone, reason || '', delivered]
  );

  return delivered;
}

// ---------- رسالة المدير (أوامر بسيطة) ----------

async function handleManagerMessage(phone, text, report) {
  const t = String(text || '').trim();

  if (/تقرير/.test(t)) {
    await report.sendLatestReportTo(phone);
    return;
  }

  await wa.sendText(
    phone,
    'أهلاً بك 🌹 هنا توصلك تنبيهات العملاء والمعاينات.\nاكتب كلمة "تقرير" وتوصلك آخر تقرير يومي.'
  );
}

// ---------- الدالة الرئيسية ----------

async function handleIncoming(message, contactName, report) {
  const phone = normalizePhone(message.from);
  if (!phone) return;

  await wa.markInbound(phone);

  const text = extractText(message);

  if (isManager(phone)) {
    await handleManagerMessage(phone, text, report);
    return;
  }

  await upsertCustomer(phone, contactName);

  // الإدارة وقفت البوت لهذا العميل: نسجل رسالته بس (تظهر في اللوحة) ومنردش
  const paused = await pool.query(`SELECT bot_paused FROM customers WHERE phone = $1`, [phone]);
  if (paused.rows[0]?.bot_paused) {
    const label = text || (message.type === 'audio' ? '[رسالة صوتية]' : message.type === 'sticker' ? '[ستيكر]' : '[رسالة غير نصية]');
    await saveMessage(phone, 'user', label);
    return;
  }

  if (!text) {
    const type = message.type;
    let label = '[رسالة غير نصية]';
    let reply =
      'أهلاً بك 🌹 حالياً أقدر أرد على الرسائل المكتوبة بس، تقدر تكتب لي طلبك (بيع أو إيجار، نوع العقار، الحي) وأنا حاضر.';
    let alertManager = false;

    if (type === 'audio') {
      label = '[رسالة صوتية]';
      reply =
        'وصلتني رسالتك الصوتية 🎙️ بس ما أقدر أسمع الصوت حالياً. تكرم اكتب لي طلبك (بيع أو إيجار، نوع العقار، الحي) وأعرض لك المناسب، وفريقنا أيضاً بيتواصل معك قريباً 🌹';
      alertManager = true;
    } else if (type === 'sticker') {
      label = '[ستيكر]';
      reply =
        'أهلاً وسهلاً فيك 🌹 كيف أقدر أخدمك؟ اكتب لي طلبك (بيع أو إيجار، نوع العقار، الحي) وأعرض لك العقارات المناسبة.';
    }

    await saveMessage(phone, 'user', label);
    await wa.sendText(phone, reply);
    await saveMessage(phone, 'assistant', reply);

    if (alertManager) {
      const recent = await pool.query(
        `SELECT 1 FROM manager_alerts
         WHERE kind = 'question' AND customer_phone = $1 AND created_at > NOW() - INTERVAL '3 hours' LIMIT 1`,
        [phone]
      );
      if (!recent.rowCount) {
        await notifyQuestion({
          phone,
          customerName: await customerName(phone),
          reason: 'العميل أرسل رسالة صوتية والبوت ما يقدر يسمعها — تواصل معه',
          lastMessage: label,
        });
      }
    }
    return;
  }

  await saveMessage(phone, 'user', text);

  const history = await getHistory(phone);
  const isFirstMessage = !history.some((h) => h.role === 'assistant');
  const recentUserText = history.filter((h) => h.role === 'user').slice(-4).map((h) => h.content).join(' ');
  const properties = await getActiveProperties(recentUserText);
  const result = await ai.generateCustomerReply(history, properties, isFirstMessage);

  if (!result) {
    // الذكاء الاصطناعي ما اشتغل: نرد برد آمن وننبه المدير
    await wa.sendText(phone, FALLBACK_REPLY);
    await saveMessage(phone, 'assistant', FALLBACK_REPLY);
    await notifyQuestion({
      phone,
      customerName: await customerName(phone),
      reason: 'البوت ما قدر يرد (مشكلة تقنية مؤقتة)',
      lastMessage: text,
    });
    return;
  }

  await updateCustomerInfo(phone, { name: result.customerName, interest: result.interest });

  // 1) رد البوت (البوت ما يبعت صور ولا بطاقات عقارات: ده شغل الإدارة)
  await wa.sendText(phone, result.reply);
  await saveMessage(phone, 'assistant', result.reply);

  // 2) تحويل للإدارة: بس لما العميل يطلب العقار/صور/فيديو/موقع/معاينة...
  if (result.handoff.needed) {
    const h = result.handoff;
    const dup = await pool.query(
      `SELECT 1 FROM manager_alerts
       WHERE kind IN ('viewing','handoff') AND customer_phone = $1 AND created_at > NOW() - INTERVAL '3 hours'
         AND note LIKE $2 LIMIT 1`,
      [phone, `${HANDOFF_LABEL[h.type] || HANDOFF_LABEL.other}%`]
    );
    if (!dup.rowCount) {
      const props = [];
      for (const id of h.propertyIds) {
        const full = await getPropertyFull(id);
        if (full) props.push(full);
      }
      await notifyHandoff({
        phone,
        customerName: await customerName(phone),
        type: h.type,
        properties: props,
        time: h.time,
        interest: result.interest || (await customerInterest(phone)),
        reason: h.reason,
        lastMessage: text,
      });
    }
  }
}

async function customerInterest(phone) {
  const r = await pool.query(`SELECT interest FROM customers WHERE phone = $1`, [phone]);
  return r.rows[0]?.interest || '';
}

async function customerName(phone) {
  const r = await pool.query(`SELECT name FROM customers WHERE phone = $1`, [phone]);
  return r.rows[0]?.name || '';
}

module.exports = { handleIncoming, sendPropertyCard, isManager, getActiveProperties };
