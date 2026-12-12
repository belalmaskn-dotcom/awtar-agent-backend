// utils.js — أدوات صغيرة مشتركة

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function toEnglishDigits(text = '') {
  return String(text ?? '')
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
}

// يحوّل أي رقم سعودي للصيغة الدولية بدون + (مثال: 966512345678)
function normalizePhone(phone) {
  let d = toEnglishDigits(phone).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('05') && d.length === 10) d = '966' + d.slice(1);
  else if (d.startsWith('5') && d.length === 9) d = '966' + d;
  return d;
}

// 966512345678 -> 0512345678 (للعرض)
function localPhone(phone) {
  const d = normalizePhone(phone);
  if (d.startsWith('966') && d.length === 12) return '0' + d.slice(3);
  return d;
}

// يشيل أي أرقام جوال من النص (عشان رقم الوسيط ما يوصل للعميل بالغلط)
function stripPhones(text = '') {
  const labelOnly = /^[\s\-–—:：،.•*📞📱☎️✆🤙]*(?:للتواصل|للاتصال|للاستفسار|للتواصل والاستفسار|تواصل|اتصل|اتصال|واتساب|واتس اب|واتس|وتساب|جوال|جوالي|موبايل|هاتف|الرقم|رقم|call|whatsapp|tel|phone)?[\s\-–—:：،.•*📞📱☎️✆🤙]*$/i;

  return String(text || '')
    .replace(/(?:\+?\s?966|00966|0)?[\s-]?5(?:[\s-]?\d){8}/g, '')
    .split('\n')
    .filter((line) => !(line.trim() && labelOnly.test(line.trim()) && /[^\s\-–—:：،.•*]/.test(line) && /[؀-ۿa-z]/i.test(line)))
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// تاريخ اليوم بتوقيت السعودية بصيغة YYYY-MM-DD
function riyadhDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function riyadhHour(date = new Date()) {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Riyadh',
      hour: '2-digit',
      hour12: false,
    }).format(date)
  ) % 24;
}

function shiftDate(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function arabicDateLabel(dateStr) {
  try {
    return new Intl.DateTimeFormat('ar-SA-u-nu-latn', {
      timeZone: 'UTC',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(new Date(`${dateStr}T12:00:00Z`));
  } catch {
    return dateStr;
  }
}

// نص آمن لمعاملات قوالب واتساب (ممنوع أسطر جديدة)
function cleanTemplateParam(value, max = 300) {
  return (
    String(value || '')
      .replace(/[\r\n\t]+/g, ' — ')
      .replace(/ {2,}/g, ' ')
      .trim()
      .slice(0, max) || '-'
  );
}

// لف أي دالة async في طابور لكل رقم عشان رسايل نفس العميل ما تتداخل
const queues = new Map();
function runInQueue(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(key, next);
  next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
  return next;
}

// يشيل أي نصف إيموجي مقطوع (surrogate يتيم) لأنه بيعمل JSON غير صالح ويرفضه Claude وواتساب
function cleanSurrogates(text) {
  return String(text == null ? '' : text).replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    ''
  );
}

// قص نص بطول معين من غير ما نقطع إيموجي من النص
function safeSlice(text, max) {
  return cleanSurrogates(String(text == null ? '' : text).slice(0, max));
}

module.exports = {
  cleanSurrogates,
  safeSlice,
  toEnglishDigits,
  normalizePhone,
  localPhone,
  stripPhones,
  sleep,
  riyadhDateString,
  riyadhHour,
  shiftDate,
  arabicDateLabel,
  cleanTemplateParam,
  runInQueue,
};
