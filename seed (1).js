// seed.js — إضافة العقارات من ملف properties.txt تلقائياً عند تشغيل السيرفر.
// إنت بتعدّل الملف على GitHub، والسيرفر بيتحدّث، والعقارات الجديدة بس بتتضاف.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pool } = require('./db');
const ai = require('./ai');
const { normalizePhone, stripPhones, safeSlice, cleanSurrogates } = require('./utils');

const SEED_FILE = process.env.PROPERTIES_FILE || path.join(__dirname, 'properties.txt');

const PHONE_LINE = /^\s*(?:رقم\s*الوسيط|جوال\s*الوسيط|رقم\s*صاحب\s*العقار|رقم\s*المعلن)\s*[:：]\s*(.+?)\s*$/;
const NAME_LINE = /^\s*(?:اسم\s*الوسيط|اسم\s*صاحب\s*العقار|اسم\s*المعلن)\s*[:：]\s*(.+?)\s*$/;
const SEPARATOR = /^\s*={3,}\s*$/;

// يقرأ الملف ويرجّع { items, errors }
function parseSeedText(text) {
  const items = [];
  const errors = [];
  const blocks = String(text || '').replace(/\r/g, '').split('\n');

  let current = [];
  let blockNo = 0;
  const flush = () => {
    const lines = current;
    current = [];
    const meaningful = lines.filter((l) => l.trim() && !l.trim().startsWith('#'));
    if (!meaningful.length) return;

    blockNo++;
    let phone = '';
    let name = '';
    const body = [];

    for (const line of lines) {
      if (line.trim().startsWith('#')) continue;
      const p = line.match(PHONE_LINE);
      if (p) { phone = normalizePhone(p[1]); continue; }
      const n = line.match(NAME_LINE);
      if (n) { name = n[1].trim(); continue; }
      body.push(line);
    }

    const rawText = body.join('\n').trim();
    if (rawText.length < 10) {
      errors.push(`العقار رقم ${blockNo} في الملف: بيانات العقار قصيرة أو فاضية`);
      return;
    }
    if (!/^[1-9]\d{10,14}$/.test(phone)) {
      errors.push(`العقار رقم ${blockNo} في الملف (${rawText.slice(0, 30).replace(/\n/g, ' ')}...): رقم الوسيط ناقص أو غلط`);
      return;
    }
    items.push({ blockNo, rawText, phone, name: name.slice(0, 80) });
  };

  for (const line of blocks) {
    if (SEPARATOR.test(line)) flush();
    else current.push(line);
  }
  flush();

  return { items, errors };
}

function hashOf(item) {
  return crypto.createHash('sha256').update(`${item.rawText}|${item.phone}`).digest('hex');
}

async function runSeed() {
  if (!fs.existsSync(SEED_FILE)) return;

  const { items, errors } = parseSeedText(fs.readFileSync(SEED_FILE, 'utf8'));
  errors.forEach((e) => console.error('⚠️', e));
  if (!items.length) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS seed_imports (
      hash VARCHAR(64) PRIMARY KEY,
      property_id INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const stats = { added: 0, existing: 0, failed: 0 };

  async function processItem(item) {
    const hash = hashOf(item);

    // اتضاف قبل كده من الملف (حتى لو اتمسح من اللوحة بعدين، ما نرجّعوش)
    const done = await pool.query(`SELECT 1 FROM seed_imports WHERE hash = $1`, [hash]);
    if (done.rowCount) { stats.existing++; return; }

    // نفس العقار مضاف يدوي من اللوحة
    const manual = await pool.query(
      `SELECT id FROM properties WHERE raw_text = $1 AND broker_phone = $2 LIMIT 1`,
      [item.rawText, item.phone]
    );
    if (manual.rowCount) {
      await pool.query(
        `INSERT INTO seed_imports (hash, property_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [hash, manual.rows[0].id]
      );
      stats.existing++;
      return;
    }

    const f = await ai.formatProperty(item.rawText);
    if (!f.ai) {
      // الذكاء الاصطناعي ما اشتغل: نسيبه ونعيد المحاولة في التشغيل الجاي
      console.error(`⚠️ عقار رقم ${item.blockNo}: التنسيق فشل، هيتعاد في التشغيل الجاي`);
      stats.failed++;
      return;
    }

    const ins = await pool.query(
      `INSERT INTO properties
         (title, raw_text, formatted_text, broker_name, broker_phone, purpose, property_type, city, district, price)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [f.title, item.rawText, f.formatted_text, item.name, item.phone, f.purpose, f.property_type, f.city, f.district, f.price]
    );
    await pool.query(`INSERT INTO seed_imports (hash, property_id) VALUES ($1, $2)`, [hash, ins.rows[0].id]);
    stats.added++;
  }

  // عقارين في نفس الوقت كحد أقصى
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(2, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        try {
          await processItem(item);
        } catch (err) {
          stats.failed++;
          console.error(`⚠️ عقار رقم ${item.blockNo}: ${err.message}`);
        }
      }
    })
  );

  console.log(
    `🌱 العقارات من الملف: ${items.length} في الملف | جديد ${stats.added} | موجود ${stats.existing} | فشل ${stats.failed} | أخطاء في الملف ${errors.length}`
  );
}


// =====================================================
// استيراد مباشر من ملف properties.csv (من غير ذكاء اصطناعي)
// الأعمدة: رقم، العنوان، النوع، البيع/إيجار، المدينة، الحي، السعر، اسم الوسيط، جوال الوسيط، الوصف، الروابط
// =====================================================
const CSV_FILE = process.env.PROPERTIES_CSV || path.join(__dirname, 'properties.csv');

function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', inQ = false;
  const t = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQ) {
      if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); if (row.some((x) => x !== '')) rows.push(row); }
  return rows;
}

function cutNicely(text, max) {
  if (text.length <= max) return text;
  const cut = safeSlice(text, max);
  const i = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. '), cut.lastIndexOf(' '));
  return (i > max * 0.6 ? cut.slice(0, i) : cut).trim();
}

function buildCsvItems(csvText) {
  const rows = parseCsv(csvText);
  const errors = [];
  const items = [];
  if (rows.length < 2) return { items, errors };
  const head = rows[0].map((h) => h.trim());
  const col = (name) => head.indexOf(name);
  const C = {
    id: col('رقم'), title: col('العنوان'), type: col('النوع'), purpose: col('البيع/إيجار'),
    city: col('المدينة'), district: col('الحي'), price: col('السعر'), status: col('الحالة'),
    bname: col('اسم الوسيط'), bphone: col('جوال الوسيط'), desc: col('الوصف'), links: col('الروابط'),
  };
  if (C.desc < 0 || C.bphone < 0) { errors.push('ملف CSV: أعمدة الوصف أو جوال الوسيط مش موجودة'); return { items, errors }; }

  for (const r of rows.slice(1)) {
    const g = (i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
    const srcId = g(C.id);
    if (C.status >= 0 && g(C.status) && g(C.status) !== 'approved') continue;
    const phone = normalizePhone(g(C.bphone));
    const desc = g(C.desc).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (desc.length < 10) { errors.push(`CSV رقم ${srcId}: الوصف فاضي`); continue; }
    if (!/^9665\d{8}$/.test(phone)) { errors.push(`CSV رقم ${srcId}: رقم الوسيط غلط (${g(C.bphone)})`); continue; }

    const type = g(C.type).slice(0, 60);
    const purpose = g(C.purpose) === 'for_rent' ? 'rent' : g(C.purpose) === 'for_sale' ? 'sale' : '';
    const district = g(C.district).slice(0, 120);
    const city = g(C.city).slice(0, 80);
    const priceNum = Number(g(C.price).replace(/[^\d.]/g, ''));
    const price = Number.isFinite(priceNum) && priceNum > 0 ? priceNum : null;

    let links = '';
    try {
      const arr = JSON.parse(g(C.links) || '[]');
      const loc = Array.isArray(arr) ? arr.find((x) => x && /^https?:\/\//.test(x.url || '')) : null;
      if (loc) links = `📍 الموقع: ${loc.url}`;
    } catch (e) { /* تجاهل */ }

    const header = [
      `🏡 ${type || 'عقار'} ${purpose === 'rent' ? 'للإيجار' : purpose === 'sale' ? 'للبيع' : ''}${district ? ` - ${district}` : ''}`.trim(),
      price ? `💰 السعر: ${price.toLocaleString('en-US')} ريال` : '',
    ].filter(Boolean).join('\n');

    const body = cutNicely(stripPhones(desc), 800);
    const formatted = [header, '', body, links ? `\n${links}` : ''].join('\n').replace(/\n{3,}/g, '\n\n').trim();

    items.push({
      key: `csv:${srcId}`,
      rawText: desc,
      phone,
      name: g(C.bname).includes('@') ? '' : g(C.bname).slice(0, 80),
      row: { title: (g(C.title) || `${type} ${district}`).slice(0, 120), formatted, purpose, type, city, district, price },
    });
  }
  return { items, errors };
}

async function runCsvSeed() {
  if (!fs.existsSync(CSV_FILE)) return;
  const { items, errors } = buildCsvItems(fs.readFileSync(CSV_FILE, 'utf8'));
  errors.forEach((e) => console.error('⚠️', e));
  if (!items.length) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS seed_imports (
      hash VARCHAR(64) PRIMARY KEY,
      property_id INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const done = new Set((await pool.query(`SELECT hash FROM seed_imports WHERE hash LIKE 'csv:%'`)).rows.map((x) => x.hash));
  let added = 0, existing = 0, failed = 0;
  for (const it of items) {
    if (done.has(it.key)) { existing++; continue; }
    try {
      const f = it.row;
      const ins = await pool.query(
        `INSERT INTO properties
           (title, raw_text, formatted_text, broker_name, broker_phone, purpose, property_type, city, district, price)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [f.title, it.rawText, f.formatted, it.name, it.phone, f.purpose, f.type, f.city, f.district, f.price]
      );
      await pool.query(`INSERT INTO seed_imports (hash, property_id) VALUES ($1, $2)`, [it.key, ins.rows[0].id]);
      added++;
    } catch (err) {
      failed++;
      console.error(`⚠️ CSV ${it.key}: ${err.message}`);
    }
  }
  console.log(`🌱 العقارات من CSV: ${items.length} في الملف | جديد ${added} | موجود ${existing} | فشل ${failed} | أخطاء ${errors.length}`);
}

module.exports = { runSeed, parseSeedText, runCsvSeed, buildCsvItems, parseCsv };
