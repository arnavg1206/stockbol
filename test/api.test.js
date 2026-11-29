// The API functions and parsing, with outside services replaced by stand-ins.
const test = require('node:test');
const assert = require('node:assert');
const parse = require('../api/parse');
const demo = require('../api/demo');
const items = require('../api/items');
const N = require('../nlu');
const base = require('../data/catalog.json');

async function call(handler, body, method = 'POST') {
  const out = {};
  const res = { status(code) { out.code = code; return this; }, json(data) { out.body = data; return this; } };
  await handler({ method, body }, res);
  return out;
}
const reply = (data, status = 200) => ({ ok: status < 300, status, json: async () => data });

test.beforeEach(() => {
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'DEMO_SUPPLIER_NUMBER', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID', 'ELEVENLABS_MODEL']) delete process.env[key];
});

test('parse sends date, list and last item to the model', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'test';
  let sent;
  t.mock.method(global, 'fetch', async (url, options) => {
    sent = JSON.parse(options.body);
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"intent":"list"}' }] });
  });
  const out = await call(parse, { text: 'kya kam hai', context: { today: '2026-11-29', list: [{ name: 'Tamatar' }], lastItem: 'Paneer' } });
  assert.deepStrictEqual(out, { code: 200, body: { intent: 'list' } });
  assert.strictEqual(sent.model, 'claude-haiku-5-5');
  const message = sent.messages[0].content;
  for (const piece of ['2026-11-29', 'Tamatar', 'Paneer', 'kya kam hai']) assert.ok(message.includes(piece), piece);
});

test('parse fails cleanly', async (t) => {
  assert.strictEqual((await call(parse, { text: 'x' })).code, 503);
  assert.strictEqual((await call(parse, { text: '' })).code, 400);
  assert.strictEqual((await call(parse, {}, 'GET')).code, 405);
  process.env.ANTHROPIC_API_KEY = 'test';
  t.mock.method(console, 'error', () => {});
  t.mock.method(global, 'fetch', async () => reply({ stop_reason: 'refusal', content: [] }));
  assert.strictEqual((await call(parse, { text: 'x' })).code, 502);
});

test('demo gives the sample suppliers a number, digits only', async () => {
  assert.deepStrictEqual((await call(demo, undefined, 'GET')).body, { number: '' });
  process.env.DEMO_SUPPLIER_NUMBER = '+91 98765 43210';
  assert.deepStrictEqual((await call(demo, undefined, 'GET')).body, { number: '919876543210' });
  assert.strictEqual((await call(demo, {})).code, 405);
});

const modelItems = (list) => reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ items: list, categories: [] }) }] });

test('parse uses the items and suppliers the app sends', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'test';
  let sent;
  t.mock.method(global, 'fetch', async (url, options) => {
    sent = JSON.parse(options.body);
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] });
  });
  await call(parse, { text: 'x', context: { catalog: [{ name: 'Surf Excel', unit: 'packet', aliases: ['surf excel'] }], suppliers: ['Gopal Stores'], mode: 'shop' } });
  assert.ok(sent.system.includes('Surf Excel') && sent.system.includes('Gopal Stores'));
  assert.ok(!sent.system.includes('Fresh Mandi'));
  assert.ok(sent.messages[0].content.includes('Mode: shop'));
  assert.ok(sent.messages[0].content.includes('Reply language: Hinglish'));
});

test('items reads a spoken list', async (t) => {
  assert.strictEqual((await call(items, { text: 'atta 42' })).code, 503);
  process.env.ANTHROPIC_API_KEY = 'test';
  t.mock.method(global, 'fetch', async () => modelItems([{ name: 'Atta', unit: 'kg' }]));
  assert.deepStrictEqual((await call(items, { text: 'atta 42 rupaye kilo' })).body.items, [{ name: 'Atta', unit: 'kg' }]);
  for (const body of [{}, { text: '' }, { text: 'a', url: 'https://example.com' }]) assert.strictEqual((await call(items, body)).code, 400);
});

test('items refuses addresses that are not public websites', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'test';
  t.mock.method(console, 'error', () => {});
  t.mock.method(global, 'fetch', async () => assert.fail('model must not be called'));
  for (const url of ['file:///etc/passwd', 'ftp://example.com', 'http://localhost', 'http://127.0.0.1', 'http://2130706433', 'http://169.254.169.254/latest',
    'http://10.0.0.1', 'http://192.168.1.1', 'http://[::1]', 'http://[::ffff:127.0.0.1]', 'http://example.com:8080', 'http://user:pw@example.com', 'not a url']) {
    assert.strictEqual((await call(items, { url })).code, 400, url);
  }
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '100.64.0.1', '0.0.0.0', 'fe80::1', 'fd00::1', '::', '2002:7f00:1::']) assert.ok(!items.isPublic(address), address);
  for (const address of ['93.184.216.34', '8.8.8.8', '2606:4700::1111']) assert.ok(items.isPublic(address), address);
});

test('a redirect to a private address is refused', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'test';
  t.mock.method(console, 'error', () => {});
  t.mock.method(items.web, 'request', async () => ({ redirect: 'http://127.0.0.1/admin' }));
  t.mock.method(global, 'fetch', async () => assert.fail('model must not be called'));
  assert.strictEqual((await call(items, { url: 'https://shop.example.com' })).code, 422);
});

test('a name that resolves to a private address is refused at connect time', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'test';
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
  t.mock.method(require('dns'), 'lookup', (host, options, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }]));
  assert.strictEqual((await call(items, { url: 'http://sneaky.example.com' })).code, 422);
  assert.ok(logged.some((l) => l.includes('not allowed')), String(logged));
});

test('items reads a website and passes only its text to the model', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'test';
  t.mock.method(items.web, 'request', async () => ({ body: '<html><script>secret()</script><ul><li>Basmati Rice &#8377;120/kg</li></ul></html>' }));
  let content;
  t.mock.method(global, 'fetch', async (url, options) => {
    content = JSON.parse(options.body).messages[0].content;
    return modelItems([{ name: 'Basmati Rice', unit: 'kg' }]);
  });
  const out = await call(items, { url: 'https://shop.example.com' });
  assert.strictEqual(out.code, 200);
  assert.ok(content.includes('Basmati Rice ₹120/kg') && !content.includes('secret') && content.includes('untrusted'));
});

test('spoken item lists are read on the phone too', () => {
  const read = (text) => N.parseItemsLocal(text, base).map((i) => [i.name, i.unit, i.strength]);
  assert.deepStrictEqual(read('tamatar, pyaaz kilo aur surf excel packet'), [['Tamatar', null, null], ['Pyaaz', 'kg', null], ['Surf Excel', 'packet', null]]);
  assert.deepStrictEqual(read('atta 42 rupaye kilo, pyaaz 30'), [['Atta', 'kg', null], ['Pyaaz', null, null]]);
  assert.deepStrictEqual(read('Maggi 70g packet. paracetamol 500 mg strip, 7 up bottle'), [['Maggi 70 g', 'packet', null], ['Paracetamol', 'strip', '500 mg'], ['7 Up', 'bottle', null]]);
  assert.deepStrictEqual(read('टमाटर किलो और दूध'), [['Tamatar', 'kg', null], ['Doodh', null, null]]);
});

test('a new supplier adds its new items to the catalog', () => {
  const { supplier, newItems } = N.buildSupplier({ name: 'Gopal Stores', items: [{ name: 'tomato' }, { name: 'aloo bhujia', unit: 'packet' }] }, base, 'shop');
  assert.deepStrictEqual(supplier.items.map((i) => [i.name, i.unit]), [['Tamatar', 'kg'], ['Aloo Bhujia', 'packet']]);
  assert.deepStrictEqual(newItems.map((i) => [i.name, i.max]), [['Aloo Bhujia', null]]);
  const catalog = base.concat(newItems);
  assert.deepStrictEqual(N.parseLocal('add 3 aloo bhujia', catalog, [supplier], new Date()).items.map((i) => [i.name, i.qty]), [['Aloo Bhujia', 3]]);
  assert.strictEqual(N.matchSupplier('gopal se', [supplier]).name, 'Gopal Stores');
});

test('speak returns ElevenLabs audio and keeps the key on the server', async (t) => {
  const speak = require('../api/speak');
  assert.strictEqual((await call(speak, { text: 'haan' })).code, 503);
  process.env.ELEVENLABS_API_KEY = 'secret';
  assert.strictEqual((await call(speak, { text: '' })).code, 400);
  assert.strictEqual((await call(speak, { text: 'x'.repeat(1501) })).code, 400);
  let asked;
  t.mock.method(global, 'fetch', async (url, options) => {
    asked = { url, options };
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  });
  const out = {};
  const res = { setHeader: (k, v) => { out[k] = v; }, status(code) { out.code = code; return this; }, end(body) { out.body = body; } };
  await speak({ method: 'POST', body: { text: 'Order karun?', lang: 'hinglish' } }, res);
  assert.deepStrictEqual([out.code, out['content-type'], [...out.body]], [200, 'audio/mpeg', [1, 2, 3]]);
  assert.ok(asked.url.startsWith('https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?'));
  assert.strictEqual(asked.options.headers['xi-api-key'], 'secret');
  assert.deepStrictEqual(JSON.parse(asked.options.body), { text: 'Order karun?', model_id: 'eleven_v4_turbo', language_code: 'hi' });
  t.mock.method(console, 'error', () => {});
  t.mock.method(global, 'fetch', async () => ({ ok: false, status: 401, text: async () => 'bad key' }));
  assert.strictEqual((await call(speak, { text: 'x' })).code, 502);
});

test('a supplier of whole categories is understood without listing items', () => {
  for (const said of ['supplier has all the vegetables and fruits', 'iske paas saari sabzi aur phal milte hain', 'सारी सब्ज़ियां और फल']) {
    assert.deepStrictEqual(N.parseCategories(said), ['vegetables', 'fruits'], said);
    assert.deepStrictEqual(N.parseItemsLocal(said, base), [], said);
  }
  assert.deepStrictEqual(N.parseCategories('saari sabziyan aur paneer'), ['vegetables']);
  assert.deepStrictEqual(N.parseCategories('vegetable oil, fruit cake packet'), []);
  for (const said of ['bhaiya jaldi karna', 'matlab shayad baad mein', 'saman wapas batao']) {
    assert.ok(N.findItems(said, base).found.every((f) => !['Dhaniya', 'Matar', 'Namak', 'Papita', 'Cheeni', 'Kaddu'].includes(f.item.name)), said);
  }
});

test('items returns categories on their own', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'test';
  t.mock.method(global, 'fetch', async () => reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"items":[],"categories":["vegetables","fruits"]}' }] }));
  const out = await call(items, { text: 'saari sabzi aur phal' });
  assert.deepStrictEqual(out, { code: 200, body: { items: [], categories: ['vegetables', 'fruits'] } });
});

test('a Marathi yes counts only in Marathi, and every language has every line', () => {
  assert.strictEqual(N.yesNo('हो', 'mr'), 'yes');
  assert.strictEqual(N.yesNo('ho', 'hinglish'), null);
  assert.strictEqual(N.yesNo('नाही', 'mr'), 'no');
  assert.strictEqual(N.yesNo('हो गया क्या', 'mr'), null);
  for (const [key, entry] of Object.entries(require('../i18n').WORDS)) assert.strictEqual(entry.filter(Boolean).length, 3, key);
});
