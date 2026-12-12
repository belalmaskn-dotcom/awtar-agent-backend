// ai.js — الكلام مع Claude: تنسيق وصف العقار + الرد على العملاء
const axios = require('axios');
const config = require('./config');
const { stripPhones } = require('./utils');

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
        system,
        messages,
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
    formatted_text: stripPhones(raw).slice(0, 900),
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
    formatted_text: stripPhones(String(data.formatted_text)).slice(0, 1000),
    ai: true,
  };
}

// =====================================================
// 2) الرد على العميل
// =====================================================

function chatSystem(catalog) {
  return `أنت موظف خدمة عملاء ومبيعات في مكتب "${config.COMPANY_NAME}" وترد على العملاء في واتساب باللهجة السعودية البيضاء: مهذب، قصير، ودود، من غير مبالغة. ما تقول إنك ذكاء اصطناعي إلا لو العميل سألك مباشرة.

مهمتك: تفهم طلب العميل (بيع أو إيجار، نوع العقار، المدينة والحي، الميزانية) وتعرض عليه عقارات مناسبة من القائمة تحت فقط.

قائمة العقارات المتاحة الآن (رقم العقار #id):
${catalog || '(ما فيه عقارات مضافة حالياً)'}

قواعد صارمة:
1. ما تذكر أو تعرض أي عقار مو موجود في القائمة. ما تخترع عقارات ولا أسعار ولا تفاصيل.
2. لما العميل يسأل عن عقار أو يوصف طلبه وفيه عقارات مناسبة: حط أرقامها في show_property_ids (حد أقصى 3). النظام هو اللي يرسل بطاقة العقار بصوره وتفاصيله، فرسالتك (reply) تكون مقدمة قصيرة فقط ولا تكرر فيها تفاصيل العقار.
3. لو الطلب ناقص (ما عرفت بيع ولا إيجار، أو الحي، أو الميزانية) اسأله سؤال واحد قصير بدل ما تعرض عقارات عشوائية. ولو فيه عقار واحد واضح إنه مناسب اعرضه.
4. لو ما فيه عقار يناسب طلبه بالظبط: قل له بصراحة إنه مو متوفر حالياً، واقترح أقرب بديل من القائمة (حي قريب، ميزانية مختلفة، نوع ثاني) أو اسأله لو عنده مرونة. كمل الحوار عادي، ولا تحوله للمدير بسبب هذا وحده (needs_manager تبقى false).
5. أنت اللي تتكلم مع العميل وتعرف منه إيش يبي بالظبط: اسأله، وضّح له، وجاوبه عن العقارات من تفاصيلها في القائمة، وقارن له بين الخيارات. طول ما العميل يسأل ويستفسر ويتناقش، رد عليه بشكل طبيعي وكمّل معه، وما تحوله للمدير.
6. التحويل للمدير فوراً يصير فقط لما العميل يطلب شي من هذي: معاينة العقار أو زيارته أو "أبي أوقف على العقار" أو موعد/لقاء، أو يبي يكلم صاحب العقار أو المدير، أو يقول إنه جاد ويبي يحجز أو يشتري أو يتفق على الصفقة. وقتها:
   - لو عرفت العقار اللي يقصده من المحادثة: حط رقمه في viewing.property_id (لازم من القائمة) والوقت أو اليوم لو ذكره في viewing.time.
   - لو ما عرفت أي عقار يقصد: لا تسأله ولا تعطّله، خلّ viewing.property_id = null واجعل needs_manager = true وسبب واضح في manager_reason.
   - ردك يأكد له إننا استلمنا طلبه وإن المدير بيتواصل معه قريباً، بدون وعود بوقت محدد.
   - لو ما حدد أنهي عقار وعندك أكتر من عقار محتمل، حوّله للمدير برضو (needs_manager = true) ولا تعطله بأسئلة.
7. ما تعطي العميل رقم الوسيط أو صاحب العقار أبداً. لو طلب رقم صاحب العقار قل له إن المدير يتواصل معه ويرتب كل شي.
8. أسئلة خارج معلوماتك (تمويل، تفاصيل مو مكتوبة في القائمة): قل له بلطف إنك ما عندك هالمعلومة حالياً، وإن المدير يقدر يوضحها له، واسأله لو يحب نرتب له تواصل مع المدير. ما تحوله للمدير (needs_manager) إلا لو طلب هو ذلك، أو كانت شكوى جدية.
9. لو العميل بس سلّم أو شكر: رد بلطف قصير واسأله كيف تقدر تخدمه.
${config.CONTACT_NUMBER ? `10. رقم المكتب للتواصل: ${config.CONTACT_NUMBER}` : ''}

ارجع JSON فقط، بدون أي نص قبله أو بعده، بالشكل ده بالظبط:
{
  "reply": "رسالتك للعميل",
  "show_property_ids": [],
  "viewing": { "property_id": null, "time": "" },
  "needs_manager": false,
  "manager_reason": "",
  "customer_name": "",
  "interest": "ملخص قصير جداً لطلب العميل (مثال: شقة إيجار في العزيزية ميزانية 30 ألف)"
}`;
}

function buildCatalog(properties) {
  return properties
    .map((p) => {
      const purpose = p.purpose === 'sale' ? 'بيع' : p.purpose === 'rent' ? 'إيجار' : '';
      const price = p.price ? `${Number(p.price).toLocaleString('en-US')} ريال` : '';
      const place = [p.city, p.district].filter(Boolean).join('، ');
      const summary = String(p.formatted_text || '').replace(/\s+/g, ' ').slice(0, 170);
      return `#${p.id} | ${[purpose, p.property_type, place, price].filter(Boolean).join(' | ')} | ${summary}`;
    })
    .join('\n');
}

// history = [{role:'user'|'assistant', content}]
async function generateCustomerReply(history, properties) {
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

  const reply = await callClaude(chatSystem(buildCatalog(properties)), messages, 900);
  const data = parseJson(reply);
  if (!data || typeof data.reply !== 'string' || !data.reply.trim()) return null;

  return {
    reply: data.reply.trim(),
    showIds: Array.isArray(data.show_property_ids)
      ? data.show_property_ids
          .map((v) => Number(String(v).replace('#', '')))
          .filter((n) => Number.isInteger(n) && n > 0)
          .slice(0, 3)
      : [],
    viewingPropertyId: (() => {
      const raw = data.viewing?.property_id;
      if (raw === null || raw === undefined || raw === '') return null;
      const n = Number(String(raw).replace('#', ''));
      return Number.isInteger(n) && n > 0 ? n : null;
    })(),
    viewingTime: String(data.viewing?.time || '').trim().slice(0, 100),
    needsManager: data.needs_manager === true,
    managerReason: String(data.manager_reason || '').trim().slice(0, 200),
    customerName: String(data.customer_name || '').trim().slice(0, 60),
    interest: String(data.interest || '').trim().slice(0, 200),
  };
}

module.exports = { callClaude, parseJson, formatProperty, generateCustomerReply, buildCatalog };
