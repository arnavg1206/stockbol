// The seven long-sentence cases against the real model. Costs a few API calls; run by hand.
//   node test/live-parse.js [path-to-env-file]
const path = require('path');
if (!process.env.ANTHROPIC_API_KEY) process.loadEnvFile(path.resolve(process.argv[2] || path.join(__dirname, '..', '.env')));
const parse = require('../api/parse');
const N = require('../nlu');
const catalog = require('../data/catalog.json');

const call = (text, context) => new Promise((done) => {
  const res = { status(code) { this.code = code; return this; }, json(body) { done({ code: this.code, ...body }); } };
  parse({ method: 'POST', body: { text, context: Object.assign({ today: '2026-11-30 (Monday)', list: [], mode: 'restaurant', language: 'hinglish' }, context) } }, res);
});
const standard = (name) => { const f = N.findItems(name, catalog).found[0]; return f ? f.item.name : name; };
const items = (r) => Object.fromEntries((r.items || []).map((i) => [standard(i.name), i.qty]));
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

const SEVEN = { Pyaaz: 5, Lehsun: null, 'Cherry Tamatar': 1, Cheeni: 5, Chawal: 2, 'Moong Dal': 2, 'Toor Dal': 2 };
const batch = Object.entries(SEVEN).map(([name, qty]) => ({ name, qty, unit: qty && 'kg', state: qty ? 'added' : 'noqty' }));
const CASES = [
  ['full example', 'रुको, रुको, अभी order नहीं करना: - 5 kg प्याज - garlic - cherry tomatoes, 1 kg - चीनी, 5 kg - rice, 2 kg - मूंग दाल - अरहर की दाल दोनों 2 kg। अभी order करना है', {},
    (r) => r.intent === 'add' && same(items(r), SEVEN) && r.order_now !== 'no' && !r.clarify],
  ['2 complete, 1 missing', '5 kg pyaaz, garlic, 1 kg cherry tomato', {}, (r) => r.intent === 'add' && r.order_now === 'no' && same(items(r), { Pyaaz: 5, Lehsun: null, 'Cherry Tamatar': 1 })],
  ['dono', 'moong aur arhar dono 2 kg', {}, (r) => r.intent === 'add' && same(items(r), { 'Moong Dal': 2, 'Toor Dal': 2 })],
  ['add, no order', 'pyaaz 5 kg aur chawal 2 kg, sab add karo, order mat karna', {}, (r) => r.intent === 'add' && r.order_now === 'no' && same(items(r), { Pyaaz: 5, Chawal: 2 })],
  // On the phone these two never reach the model; checked here in case they ever do.
  ['saare aath after a batch', 'saare aath kar do', { batch }, (r) => !(r.clarify && r.clarify.type === 'qty') && !(r.items || []).some((i) => i.qty === 8)],
  ['read back', 'jo bola padh ke sunao', { batch }, (r) => r.intent === 'list'],
  ['single item', '5 kilo tamatar kal tak', {}, (r) => r.intent === 'add' && same(items(r), { Tamatar: 5 }) && r.items[0].needed_by === '2026-12-01'],
];

(async () => {
  let failed = 0;
  for (const [name, text, context, ok] of CASES) {
    const started = Date.now();
    const r = await call(text, context);
    const pass = r.code === 200 && ok(r);
    if (!pass) failed++;
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name} (${((Date.now() - started) / 1000).toFixed(1)} s) intent=${r.intent} order_now=${r.order_now} confidence=${r.confidence} items=${JSON.stringify(items(r))}${pass ? '' : ` clarify=${JSON.stringify(r.clarify)} reply=${r.reply || r.error}`}`);
  }
  console.log(`${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
