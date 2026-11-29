// POST /api/parse  {text, context} -> intent JSON. The app decides what to do with it.
const catalog = require('../data/catalog.json');
const suppliers = require('../data/suppliers.json');

const INTENTS = ['add', 'list', 'order_list', 'order_one', 'swap_supplier', 'pick_supplier', 'pay', 'confirm', 'cancel', 'received', 'switch_tab', 'switch_mode', 'unclear'];

const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const str = { type: 'string' };
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

const SCHEMA = object({
  intent: { type: 'string', enum: INTENTS },
  items: {
    type: 'array',
    items: object({ name: str, qty: nullable({ type: 'number' }), unit: nullable(str), strength: nullable(str), needed_by: nullable(str) }),
  },
  confidence: { type: 'number' },
  reply: str,
  supplier: nullable(str),
  payment: nullable({ type: 'string', enum: ['upi', 'udhaar'] }),
  tab: nullable({ type: 'string', enum: ['bolo', 'list', 'orders', 'history'] }),
  mode: nullable({ type: 'string', enum: ['restaurant', 'clinic'] }),
  clarify: nullable(object({ type: { type: 'string', enum: ['item', 'qty', 'unit', 'unknown_item'] }, options: { type: 'array', items: str } })),
});

const SYSTEM = `You turn one spoken sentence from kitchen or clinic staff in India into JSON for a stock and ordering app.
The text comes from speech-to-text in a loud room. Speakers use Hindi, English or Hinglish with regional accents, in Latin or Devanagari script, and say English item names the Indian way.

Known items (always output the standard name on the left):
${catalog.map((c) => `- ${c.name} (${c.domain}, unit ${c.unit}): ${c.aliases.join(', ')}`).join('\n')}

Suppliers: ${suppliers.map((s) => s.name).join(', ')}

Intents:
- add: put items on the stock list ("add 5 kg tomato", "paneer khatam ho raha hai")
- list: read the list ("kya kam hai?")
- order_list: order the whole list ("ab list order karo")
- order_one: one item is needed now ("tomato abhi chahiye", "paneer order karo")
- swap_supplier: change the supplier of an order being prepared ("tamatar Sharma se")
- pick_supplier: choose among offered suppliers
- pay: UPI or udhaar (credit)
- confirm / cancel: yes or no
- received: goods arrived ("tomato aa gaya")
- switch_tab, switch_mode (restaurant or clinic)
- unclear: anything else

Rules:
- Never guess. A value that was not said is null. For empty or garbled text use intent "unclear" with confidence 0.
- strength is only for medicines ("500 mg"). A strength is never a quantity.
- unit is one of kg, g, litre, packet, strip, bottle, box, dozen, piece, or null if not said.
- needed_by is an ISO date (YYYY-MM-DD) worked out from today's date, or null.
- An item that is not in the known list: keep the spoken word as the name and set clarify {"type":"unknown_item","options":[]}.
- A misspelt or oddly pronounced word that is probably a known item but you are unsure: use the standard name and set clarify {"type":"item","options":[name]}.
- A number that could be either of two similar-sounding ones (paanch / pachaas, fifteen / fifty): set qty null and clarify {"type":"qty","options":["5","50"]}.
- A unit that could be either of two (kg / packet): set unit null and clarify {"type":"unit","options":["kg","packet"]}.
- confidence is 0 to 1. Below 0.7 the app will not act; then reply must be one short question.
- reply is one short sentence in the speaker's language. Hinglish input gets Hinglish in Latin script.
- Use the conversation context: a bare quantity answers the pending question, and "isko" or "wahi" means the last item mentioned.`;

module.exports = async function parse(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { text, context = {} } = req.body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 500) return res.status(400).json({ error: 'text must be 1-500 characters' });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(503).json({ error: 'ANTHROPIC_API_KEY is not set' });

  const content = [
    `Today: ${String(context.today || new Date().toISOString().slice(0, 10)).slice(0, 40)}`,
    `Current list: ${JSON.stringify(context.list || []).slice(0, 3000)}`,
    `Last item mentioned: ${String(context.lastItem || 'none').slice(0, 60)}`,
    `Mode: ${context.mode === 'clinic' ? 'clinic' : 'restaurant'}`,
    `Pending question: ${JSON.stringify(context.pending || null).slice(0, 1000)}`,
    `Spoken: ${JSON.stringify(text)}`,
  ].join('\n');

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
        max_tokens: 1000,
        thinking: { type: 'disabled' }, // speed matters more than deliberation here
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content }],
      }),
      signal: AbortSignal.timeout(5500),
    });
    const data = await response.json();
    if (!response.ok) {
      console.error('Anthropic error', response.status, data.error && data.error.message);
      return res.status(502).json({ error: 'language model request failed' });
    }
    if (data.stop_reason !== 'end_turn') return res.status(502).json({ error: `stopped: ${data.stop_reason}` });
    const block = data.content.find((b) => b.type === 'text');
    return res.status(200).json(JSON.parse(block.text));
  } catch (error) {
    console.error('parse failed', error.message);
    return res.status(502).json({ error: 'could not parse' });
  }
};
