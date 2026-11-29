// POST /api/parse  {text, context} -> intent JSON. The app decides what to do with it.
const baseCatalog = require('../data/catalog.json');
const sampleSuppliers = require('../data/suppliers.json');
const { askClaude, nullable, object } = require('./_claude');

const INTENTS = ['add', 'list', 'order_list', 'order_one', 'swap_supplier', 'confirm', 'cancel', 'received', 'remove', 'switch_tab', 'switch_mode', 'unclear'];

const str = { type: 'string' };

const SCHEMA = object({
  intent: { type: 'string', enum: INTENTS },
  items: {
    type: 'array',
    items: object({
      name: str, qty: nullable({ type: 'number' }), unit: nullable(str), strength: nullable(str), needed_by: nullable(str),
      category: nullable({ type: 'string', enum: ['vegetables', 'fruits', 'dairy', 'grocery', 'medicines'] }),
    }),
  },
  confidence: { type: 'number' },
  reply: str,
  supplier: nullable(str),
  tab: nullable({ type: 'string', enum: ['bolo', 'list', 'orders', 'suppliers', 'history'] }),
  mode: nullable({ type: 'string', enum: ['restaurant', 'clinic', 'shop'] }),
  clarify: nullable(object({ type: { type: 'string', enum: ['item', 'qty', 'unit', 'unknown_item'] }, options: { type: 'array', items: str } })),
});

// The app sends its own items and suppliers (set up by the user). Keep each word short and on one line.
const word = (value) => String(value || '').replace(/[\u0000-\u001f`]/g, ' ').slice(0, 40);
const REPLY_IN = { en: 'English', hi: 'Hindi in Devanagari', mr: 'Marathi in Devanagari' };
const words = (value, max) => (Array.isArray(value) ? value.slice(0, max).map(word).filter(Boolean) : []);

function systemPrompt(context) {
  const own = Array.isArray(context.catalog) && context.catalog.length;
  const catalog = own ? context.catalog.slice(0, 150).filter((c) => c && c.name) : baseCatalog;
  const suppliers = own ? words(context.suppliers, 40) : sampleSuppliers.map((s) => s.name);
  return `You turn one spoken sentence from shop, kitchen or clinic staff in India into JSON for a stock and ordering app.
The text comes from speech-to-text in a loud room. Speakers use Hindi, Marathi, English or Hinglish with regional accents, in Latin or Devanagari script, and say English item names the Indian way.

Known items (always output the standard name on the left):
${catalog.map((c) => `- ${word(c.name)} (unit ${word(c.unit)}): ${words(c.aliases, 20).join(', ')}`).join('\n')}

Suppliers: ${suppliers.join(', ') || 'none yet'}

Intents:
- add: put items on the stock list ("add 5 kg tomato", "paneer khatam ho raha hai")
- list: read the list ("kya kam hai?")
- order_list: order the whole list ("ab list order karo")
- order_one: one item is needed now ("tomato abhi chahiye", "paneer order karo")
- swap_supplier: change the supplier of an order being prepared ("tamatar Sharma se")
- confirm / cancel: yes or no
- received: goods arrived ("tomato aa gaya")
- remove: delete items from the list ("tamatar hata do", "delete paneer")
- switch_tab, switch_mode (restaurant, clinic or shop)
- unclear: anything else

Rules:
- The app has no prices or payments; those are settled with the supplier outside it.
- Never guess. A value that was not said is null. For empty or garbled text use intent "unclear" with confidence 0.
- strength is only for medicines ("500 mg"). A strength is never a quantity.
- unit is one of kg, g, litre, packet, strip, bottle, box, dozen, piece, or null if not said.
- needed_by is an ISO date (YYYY-MM-DD) worked out from today's date, or null.
- category says what kind of thing each item is, or null if none fits.
- An item that is not in the known list but is clearly a real product in a category: use its common name, set its category, and do not set clarify. If you cannot tell what it is: keep the spoken word as the name, category null, and set clarify {"type":"unknown_item","options":[]}.
- A misspelt or oddly pronounced word that is probably a known item but you are unsure: use the standard name and set clarify {"type":"item","options":[name]}.
- A number that could be either of two similar-sounding ones (paanch / pachaas, fifteen / fifty): set qty null and clarify {"type":"qty","options":["5","50"]}.
- A unit that could be either of two (kg / packet): set unit null and clarify {"type":"unit","options":["kg","packet"]}.
- confidence is 0 to 1. Below 0.7 the app will not act; then reply must be one short question.
- reply is one short sentence in the reply language given with the sentence, whatever language was spoken.
- Use the conversation context: a bare quantity answers the pending question, and "isko" or "wahi" means the last item mentioned.`;
}

module.exports = async function parse(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { text } = req.body || {};
  const context = (req.body && req.body.context) || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 500) return res.status(400).json({ error: 'text must be 1-500 characters' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'ANTHROPIC_API_KEY is not set' });

  const content = [
    `Today: ${String(context.today || new Date().toISOString().slice(0, 10)).slice(0, 40)}`,
    `Current list: ${JSON.stringify(context.list || []).slice(0, 3000)}`,
    `Last item mentioned: ${String(context.lastItem || 'none').slice(0, 60)}`,
    `Mode: ${['clinic', 'shop'].includes(context.mode) ? context.mode : 'restaurant'}`,
    `Pending question: ${JSON.stringify(context.pending || null).slice(0, 1000)}`,
    `Reply language: ${REPLY_IN[context.language] || 'Hinglish in Latin script'}`,
    `Spoken: ${JSON.stringify(text)}`,
  ].join('\n');

  try {
    return res.status(200).json(await askClaude({ system: systemPrompt(context), content, schema: SCHEMA }));
  } catch (error) {
    console.error('parse failed', error.message);
    return res.status(502).json({ error: 'could not parse' });
  }
};
