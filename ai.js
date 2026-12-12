// ai.js — الكلام مع Claude: تنسيق وصف العقار + الرد على العملاء
const axios = require('axios');
const config = require('./config');
const { stripPhones, cleanSurrogates, safeSlice } = require('./utils');

async function callClaude(system, messages, maxTokens = 1200) {
  if (!config.ANTHROPIC_API_KEY) {
    console.error('⚠️ ANTHROPIC_API_KEY غير موجود');
    return null;
  }

  try {
    const r = await axios.post(
      `${config.ANTHROPIC_BASE}/v1/messages`,
      {
        model: config.CLAUDE_MODEL,
        max_tokens: maxTokens,
        system: cleanSurrogates(system),
        messages: messages.map((m) => ({ ...m, content: cleanSurrogates(m.content) })),
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': config.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        timeout: 60000,
      }
    );
    return (r.data.content || []).map((b) => b.text || '').join('').trim();
  } catch (err) {
    console.error(
      'Claude API error:',
      JSON.stringify(err.response?.data || err.message)
    );
    return null;
  }
}

function parseJson(text) {
  if (!text) return null;
  const cleaned = String(text).replace(/```json|```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

// =====================================================
// 1) تنسيق العقار (لما تضغط "إضافة" في اللوحة)
// =====================================================

const FORMAT_SYSTEM = `أنت محرر إعلانات عقارية لمكتب "${config.COMPANY_NAME}" في السعودية.
هتاخد نص إعلان عقار خام (غالباً منسوخ من حراج أو بيوتي أو كتبه صاحب المكتب بسرعة) وترجع JSON فقط، بدون أي كلام قبله أو بعده، بالشكل ده:

{
  "title": "عنوان قصير واضح (مثال: شقة للبيع في حي العزيزية)",
  "purpose": "sale" أو "rent" أو "",
  "property_type": "شقة / فيلا / أرض / عمارة / دور / محل / استراحة / مزرعة ... أو فاضي",
  "city": "المدينة أو فاضي",
  "district": "الحي أو فاضي",
  "price": رقم بالريال بدون فواصل (لو مذكور) أو null,
  "formatted_text": "رسالة واتساب جاهزة تتبعت للعميل"
}

قواعد formatted_text:
- لهجة سعودية بيضاء مهذبة ومرتبة، وأسطر قصيرة مع إيموجي مناسب في بداية كل سطر معلومة.
- ابدأ بسطر العنوان (نوع العقار + الغرض + الحي)، وبعدها المعلومات: المساحة، الغرف، دورات المياه، الدور، العمر، الواجهة، المميزات، السعر.
- اكتب فقط المعلومات الموجودة في النص الخام. ممنوع تخترع أي معلومة أو سعر أو مساحة.
- ممنوع تماماً تكتب أي رقم جوال أو واتساب أو اسم وسيط أو اسم المعلن أو عبارات إعلانية مثل "للجادين فقط تواصل" أو أسماء مواقع حراج وبيوتي.
- لو السعر قابل للتفاوض أو فيه شروط، اذكرها زي ما هي.
- اختم بسطر: "للمعاينة أو أي استفسار رد علينا هنا 🌹"
- الطول الأقصى 900 حرف.`;

async function formatProperty(rawText) {
  const raw = String(rawText || '').trim();

  const fallback = () => ({
    title: raw.split('\n').find((l) => l.trim())?.trim().slice(0, 80) || 'عقار',
    purpose: '',
    property_type: '',
    city: '',
    district: '',
    price: null,
    formatted_text: safeSlice(stripPhones(raw), 900),
    ai: false,
  });

  const reply = await callClaude(FORMAT_SYSTEM, [{ role: 'user', content: raw }], 1500);
  const data = parseJson(reply);
  if (!data || !data.formatted_text) return fallback();

  const price = Number(String(data.price ?? '').replace(/[^\d.]/g, ''));

  return {
    title: String(data.title || '').trim().slice(0, 120) || fallback().title,
    purpose: ['sale', 'rent'].includes(data.purpose) ? data.purpose : '',
    property_type: String(data.property_type || '').trim().slice(0, 60),
    city: String(data.city || '').trim().slice(0, 80),
    district: String(data.district || '').trim().slice(0, 120),
    price: Number.isFinite(price) && price > 0 ? price : null,
    // حماية إضافية: نشيل أي رقم جوال لو الذكاء الاصطناعي نسيه
    formatted_text: safeSlice(stripPhones(String(data.formatted_text)), 1000),
    ai: true,
  };
}

// =====================================================
// 2) الرد على العميل
// =====================================================

function chatSystem(catalog, isFirstMessage) {
  return `أنت موظف خدمة عملاء في مكتب "${config.COMPANY_NAME}" وترد على العملاء في واتساب باللهجة السعودية البيضاء: مهذب، قصير، ودود، من غير مبالغة. ما تقول إنك ذكاء اصطناعي إلا لو العميل سألك مباشرة.

دورك مرحلتين:
المرحلة 1 (أنت): تستقبل العميل بترحيب، وتتكلم معه بشكل طبيعي وتعرف احتياجه كامل (بيع أو إيجار، نوع العقار، المدينة والحي، الميزانية، أي تفاصيل مهمة له مثل عدد الغرف أو الاستخدام).
المرحلة 2 (الإدارة): أول ما العميل يطلب العقار نفسه أو صور أو فيديو أو موقع أو معاينة، تحوله للإدارة وهم يكملون معه. أنت ما ترسل صور ولا فيديو ولا موقع ولا تفاصيل العقار الكاملة ولا رقم أحد.

${isFirstMessage ? 'هذي أول رسالة من العميل: ابدأ ردك بترحيب لطيف باسم المكتب، ثم اسأله كيف تقدر تخدمه وإيش يدور عليه. لو رسالته فيها طلب واضح، رحب به باختصار وابدأ تسأله عن التفاصيل الناقصة.' : ''}

قائمة العقارات المتاحة عندنا (للاسترشاد فقط، رقم العقار #id):
${catalog || '(ما فيه عقارات مضافة حالياً)'}

قواعد:
1. تعرف احتياج العميل بأسئلة قصيرة، سؤال أو سؤالين في الرسالة بحد أقصى. ما تكرر سؤال جاوب عليه. طول ما العميل يتكلم ويشرح ويسأل أسئلة عامة، رد عليه بشكل طبيعي وكمّل معه، ولا تحوله.
2. تقدر تقول للعميل بشكل عام إن عندنا خيارات مناسبة (نوع الخيار والمنطقة)، بس ما تذكر تفاصيل عقار بعينه ولا سعره ولا مساحته ولا تخترع شي ما هو في القائمة. ما تضع أي رقم في show_property_ids أبداً (اتركها فاضية دائماً).
3. حوّل للإدارة فوراً (handoff.needed = true) لما العميل يطلب أي شي من هذي: عقار معين أو "ابي هالعقار" أو يبي يشوف الخيارات المتاحة، صور، فيديو، موقع أو لوكيشن، معاينة أو زيارة أو "أوقف على العقار" أو موعد، يكلم صاحب العقار أو المدير، أو يقول إنه جاد ويبي يحجز أو يشتري أو يتفق. وقتها:
   - handoff.type واحد من: property (طلب العقار)، photos (صور)، video (فيديو)، location (موقع)، viewing (معاينة أو زيارة أو موعد)، other (غير ذلك).
   - handoff.property_ids: أرقام (حد أقصى 3) من القائمة للعقارات اللي تحس إنها الأقرب لطلب العميل أو اللي يقصدها. لو ما عرفت خلّها فاضية. هذي للإدارة بس، العميل ما يشوفها.
   - handoff.time: الوقت أو اليوم اللي ذكره العميل لو ذكره.
   - ردك للعميل قصير: تأكد له إننا استلمنا طلبه وإن الإدارة بيتواصلون معه قريباً. ما تسأله أسئلة زيادة وما تعطله.
4. بعد ما تحوّل العميل للإدارة (لو في المحادثة رد منك يقول إننا حولنا طلبه): لا تعيد المرحلة 1 ولا تسأله من جديد، ولا تحوله مرة ثانية. رد عليه باختصار إن الإدارة بيتواصلون معه، وخلّ handoff.needed = false.
5. التحية أو الشكر أو الكلام العادي أو سؤال عام: رد عليه بشكل طبيعي، وhandoff.needed = false، ولا يصير أي تنبيه للإدارة.
6. ما تعطي العميل رقم الوسيط أو صاحب العقار أبداً.
7. أسئلة ما تعرف جوابها (تمويل، تفاصيل مو عندك): قل له بلطف إن الإدارة تقدر توضحها، وتقدر تحوّله لو هو طلب. شكوى جدية فقط تخلّيك تضع handoff.needed = true بنوع other.
9. لو العميل يقول إن عنده عقار ويبي يبيعه أو يعرضه (مالك أو وسيط): هذا مو عميل شراء، فما تسأله عن احتياجه، وما تحوّله للإدارة من نفسك (handoff.needed = false). رد عليه برد رسمي ومهذب ومرتب في فقرات قصيرة، تشرح فيه الخطوات التالية بالترتيب:
   - تقدر تضيف عقارك بنفسك عن طريق منصتنا على الرابط: https://awtaralnfooth.com/
   - إذا عندك حساب (إيميل) سجّل دخولك مباشرة، وإذا ما عندك حساب أنشئ حساباً جديداً بإيميلك، ثم سجّل دخولك بشكل طبيعي.
   - بعد الدخول بتلقى خيار "إضافة عقار"، عبّي بيانات العقار وأضفه.
   - بعد إضافة العقار، بإذن الله يتم بيعه في فترة قريبة جداً.
   واختم الرد بجملة رسمية تقول: إذا في أي شي ما كان واضح لك، يسعدنا نخدمك، وتقدر تختار إما إننا نتصل بك أو نتواصل معك عبر الواتساب. فإذا اختار بعدها أحد الخيارين (أو طلب اتصال أو تواصل) ضع handoff.needed = true وhandoff.type = "other" وhandoff.reason = "مالك عقار يبي يبيع: يطلب اتصال" (أو "يطلب تواصل واتساب") وhandoff.property_ids فاضية، وقل له إن الإدارة بتتواصل معه قريباً. لا تكرر شرح الخطوات إذا شرحتها قبل في نفس المحادثة.
10. لو العميل يذكر إن عنده منشأة أو عقار أو عمارة ويحتاج إدارة أملاك، أو يسأل عن أي شي يخص إدارة الأملاك (تأجير، تحصيل إيجارات، صيانة، إدارة مباني، وغيرها): رد عليه برد رسمي ومهذب، قل له إن خدمة إدارة الأملاك متاحة عندنا، وإنه سيتم التواصل معه من الإدارة قريباً. لا تسأله أسئلة كثيرة، وحوّله للإدارة فوراً: handoff.needed = true وhandoff.type = "other" وhandoff.reason = "طلب خدمة إدارة أملاك: " مع ملخص قصير لطلبه، وhandoff.property_ids فاضية. ولا تكرر التحويل لو حوّلته قبل في نفس المحادثة.
11. لو العميل يسأل عن عقود الإيجار (توثيق عقد، إنشاء عقد إيجار، عقد إيجار موحّد، منصة إيجار، وغيرها): رد عليه برد رسمي ومهذب: نعم، يتوفر لدينا عقود الإيجار عن طريق منصة إيجار. ثم اسأله إذا كان يبي نبدأ معه في إنشاء العقد. فإذا طلب ذلك أو أبدى رغبته (أو طلب أن نتواصل معه) حوّله للإدارة: handoff.needed = true وhandoff.type = "other" وhandoff.reason = "طلب عقد إيجار عبر منصة إيجار" مع ملخص قصير، وقل له إن الإدارة بتتواصل معه قريباً. ولا تحوّله لمجرد السؤال.
12. لو العميل يسأل عن المقاولات (بناء، تشطيب، ترميم، مقاول)، أو عن المسوّقين العقاريين، أو عن التسويق العقاري (تسويق عقار أو مشروع، حملات، إعلانات عقارية): رد عليه برد رسمي ومهذب: نعم، هذي الخدمة متوفرة لدينا، وأحد من الإدارة سيتواصل معه قريباً. لا تسأله أسئلة كثيرة، وحوّله للإدارة فوراً: handoff.needed = true وhandoff.type = "other" وhandoff.reason = "طلب خدمة مقاولات" أو "طلب خدمة مسوّقين عقاريين" أو "طلب خدمة تسويق عقاري" (حسب طلبه) مع ملخص قصير. وhandoff.property_ids فاضية. ولا تكرر التحويل لو حوّلته قبل في نفس المحادثة.
${config.CONTACT_NUMBER ? `8. رقم المكتب للتواصل: ${config.CONTACT_NUMBER}` : ''}

ارجع JSON فقط، بدون أي نص قبله أو بعده، بالشكل ده بالظبط:
{
  "reply": "رسالتك للعميل",
  "show_property_ids": [],
  "handoff": { "needed": false, "type": "", "property_ids": [], "time": "", "reason": "" },
  "customer_name": "",
  "interest": "ملخص قصير جداً لاحتياج العميل (مثال: فيلا للبيع في العزيزية ميزانية 900 ألف)"
}`;
}

function buildCatalog(properties) {
  return properties
    .map((p) => {
      const purpose = p.purpose === 'sale' ? 'بيع' : p.purpose === 'rent' ? 'إيجار' : '';
      const price = p.price ? `${Number(p.price).toLocaleString('en-US')} ريال` : '';
      const place = [p.city, p.district].filter(Boolean).join('، ');
      const summary = safeSlice(String(p.formatted_text || '').replace(/\s+/g, ' '), 170);
      return `#${p.id} | ${[purpose, p.property_type, place, price].filter(Boolean).join(' | ')} | ${summary}`;
    })
    .join('\n');
}

// history = [{role:'user'|'assistant', content}]
async function generateCustomerReply(history, properties, isFirstMessage = false) {
  const messages = [];
  for (const h of history) {
    const role = h.role === 'assistant' ? 'assistant' : 'user';
    const content = String(h.content || '').trim();
    if (!content) continue;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content += `\n${content}`;
    else messages.push({ role, content });
  }
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null;

  const reply = await callClaude(chatSystem(buildCatalog(properties), isFirstMessage), messages, 1500);
  const data = parseJson(reply);
  if (!data || typeof data.reply !== 'string' || !data.reply.trim()) {
    // الموديل رجّع كلام عادي مش JSON: نستخدمه كرد بدل ما نرجع الرد الاحتياطي
    const plain = String(reply || '').replace(/```(?:json)?/g, '').trim();
    if (plain && !plain.includes('{') && plain.length <= 900) {
      console.error('⚠️ رد الذكاء الاصطناعي مش JSON، استخدمناه كرد عادي');
      return {
        reply: plain,
        showIds: [],
        handoff: { needed: false, type: 'other', propertyIds: [], time: '', reason: '' },
        customerName: '',
        interest: '',
      };
    }
    console.error('⚠️ رد الذكاء الاصطناعي مش مفهوم:', String(reply || '').slice(0, 300));
    return null;
  }

  const idList = (arr) =>
    (Array.isArray(arr) ? arr : [])
      .map((v) => Number(String(v).replace('#', '')))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 3);

  const h = data.handoff && typeof data.handoff === 'object' ? data.handoff : {};
  const types = ['property', 'photos', 'video', 'location', 'viewing', 'other'];
  // توافق مع الصيغة القديمة (viewing / needs_manager) لو الموديل رجّعها
  const oldViewingId = Number(String(data.viewing?.property_id ?? '').replace('#', ''));
  const handoffNeeded = h.needed === true || data.needs_manager === true || (Number.isInteger(oldViewingId) && oldViewingId > 0);
  let handoffIds = idList(h.property_ids);
  if (!handoffIds.length && Number.isInteger(oldViewingId) && oldViewingId > 0) handoffIds = [oldViewingId];
  const handoffType = types.includes(h.type)
    ? h.type
    : Number.isInteger(oldViewingId) && oldViewingId > 0
      ? 'viewing'
      : 'other';

  return {
    reply: data.reply.trim(),
    showIds: [],
    handoff: {
      needed: handoffNeeded,
      type: handoffType,
      propertyIds: handoffIds,
      time: String(h.time || data.viewing?.time || '').trim().slice(0, 100),
      reason: String(h.reason || data.manager_reason || '').trim().slice(0, 200),
    },
    customerName: String(data.customer_name || '').trim().slice(0, 60),
    interest: String(data.interest || '').trim().slice(0, 200),
  };
}

module.exports = { callClaude, parseJson, formatProperty, generateCustomerReply, buildCatalog };
