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
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'DEMO_SUPPLIER_NUMBER', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID', 'ELEVENLABS_MODEL', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'APP_SECRET']) delete process.env[key];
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

test('parse sends the conversation, orders and suppliers, trimmed', async (t) => {
  process.env.ANTHROPIC_API_KEY = 'test';
  let sent;
  t.mock.method(global, 'fetch', async (url, options) => {
    sent = JSON.parse(options.body);
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] });
  });
  const chat = Array.from({ length: 12 }, (_, i) => ({ user: `turn${i}`, app: 'x'.repeat(900) }));
  await call(parse, { text: 'uska ek aur', context: { chat, orders: [{ supplier: 'Gupta Dairy' }], supplies: [{ name: 'Shree Dairy', items: ['Paneer'] }] } });
  const message = sent.messages[0].content;
  assert.ok(message.includes('turn11') && message.includes('turn4') && !message.includes('turn3"'));
  assert.ok(message.includes('Gupta Dairy') && message.includes('Shree Dairy') && !message.includes('x'.repeat(401)));
  assert.ok(sent.output_config.format.schema.properties.intent.enum.includes('answer'));
});

/* ---------- login and sync ---------- */
const account = require('../api/account');
const fakeDb = require('./fake-supabase');
const Sync = require('../sync');

function withDb(t) {
  Object.assign(process.env, { SUPABASE_URL: 'https://db.example', SUPABASE_SECRET_KEY: 'sb_secret_test', APP_SECRET: 'test-secret' });
  const rows = [];
  const sent = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    sent.push(options.headers);
    const [status, data] = fakeDb(rows, options.method, url, options.body ? JSON.parse(options.body) : null);
    return { ok: status < 300, status, text: async () => JSON.stringify(data) };
  });
  return { rows, sent, post: (body) => call(account, body) };
}

test('an account can be created, opened elsewhere and saved without overwriting newer data', async (t) => {
  assert.strictEqual((await call(account, { action: 'login' })).code, 503);
  const { rows, sent, post } = withDb(t);
  const made = await post({ action: 'register', phone: '98765 43210', pin: '482915', data: { list: [1] } });
  assert.strictEqual(made.code, 200);
  assert.strictEqual(rows[0].phone, '919876543210');
  assert.ok(!JSON.stringify(rows).includes('482915'), 'the PIN is never stored');
  assert.ok(sent.every((h) => h.apikey === 'sb_secret_test' && !h.authorization));
  assert.strictEqual((await post({ action: 'register', phone: '+919876543210', pin: '111111', data: {} })).code, 409);

  const login = await post({ action: 'login', phone: '9876543210', pin: '482915' });
  assert.deepStrictEqual([login.code, login.body.data, login.body.version], [200, { list: [1] }, 1]);
  const { token } = login.body;
  assert.deepStrictEqual((await post({ action: 'load', token, version: 1 })).body, { version: 1, unchanged: true });
  assert.deepStrictEqual((await post({ action: 'save', token, version: 1, data: { list: [1, 2] } })).body, { version: 2 });
  assert.deepStrictEqual((await post({ action: 'save', token: made.body.token, version: 1, data: { list: [9] } })).body, { conflict: true, version: 2, data: { list: [1, 2] } });

  assert.strictEqual((await post({ action: 'load', token: `${token}x`, version: 2 })).code, 401);
  assert.strictEqual((await post({ action: 'save', token, version: 2, data: { big: 'x'.repeat(1000001) } })).code, 400);
  await post({ action: 'delete', token });
  assert.strictEqual(rows.length, 0);
  await post({ action: 'register', phone: '9876543210', pin: '222222', data: {} });
  assert.strictEqual((await post({ action: 'load', token, version: 1 })).code, 401, 'an old login does not open a new account');
});

test('needed-soon phrases are recognised, and a time is never a quantity', () => {
  const N = require('../nlu');
  const kind = (text) => (N.urgency(text) || {}).kind || null;
  assert.deepStrictEqual(N.urgency('paneer 2 ghante mein chahiye'), { kind: 'hours', n: 2 });
  assert.deepStrictEqual(N.urgency('I need milk within an hour'), { kind: 'hours', n: 1 });
  assert.strictEqual(kind('tamatar jaldi chahiye'), 'asap');
  assert.strictEqual(kind('send paneer as soon as possible'), 'asap');
  assert.strictEqual(kind('5 kilo pyaaz aaj chahiye'), 'today');
  assert.strictEqual(kind('पनीर आज चाहिए'), 'today');
  assert.strictEqual(kind('tomato abhi chahiye'), 'asap');
  for (const text of ['add 5 kg tomato by Friday', 'tamatar aa gaya aaj', 'aaj kya order kiya tha?', 'abhi order mat karna', 'अभी order करना है']) assert.strictEqual(kind(text), null, text);
  const catalog = require('../data/catalog.json');
  assert.strictEqual(N.parseLocal('paneer 2 ghante mein chahiye', catalog, [], new Date()).items[0].qty, null);
});

test('five wrong PINs lock the number, even for the right PIN', async (t) => {
  const { rows, post } = withDb(t);
  await post({ action: 'register', phone: '9876543210', pin: '482915', data: {} });
  for (let i = 0; i < 4; i++) assert.strictEqual((await post({ action: 'login', phone: '9876543210', pin: '000000' })).code, 401);
  assert.strictEqual((await post({ action: 'login', phone: '9876543210', pin: '482915' })).code, 200, 'the fifth try still counts');
  for (let i = 0; i < 5; i++) await post({ action: 'login', phone: '9876543210', pin: '000000' });
  assert.strictEqual((await post({ action: 'login', phone: '9876543210', pin: '482915' })).code, 429);
  rows[0].locked_until = Date.now() - 1;
  assert.strictEqual((await post({ action: 'login', phone: '9876543210', pin: '482915' })).code, 200);
  assert.strictEqual((await post({ action: 'login', phone: '9123456789', pin: '482915' })).code, 401);
  for (const bad of [{ phone: '123', pin: '482915' }, { phone: '9876543210', pin: '1234' }]) assert.strictEqual((await post({ action: 'login', ...bad })).code, 400);
  assert.strictEqual((await post({ action: 'toString' })).code, 400);
});

test('changes made on two devices are both kept', () => {
  const start = { list: [{ id: 'a', qty: 1 }, { id: 'b', qty: 2 }], orders: [], mode: 'restaurant', chat: [] };
  const phone = { ...start, list: [{ id: 'a', qty: 5 }, { id: 'b', qty: 2 }, { id: 'c', qty: 3 }] };
  const laptop = { ...start, list: [{ id: 'a', qty: 1 }], mode: 'clinic', orders: [{ id: 'o', at: 2 }] };
  const merged = Sync.merge(start, phone, laptop);
  assert.deepStrictEqual(merged.list, [{ id: 'a', qty: 5 }, { id: 'c', qty: 3 }]); // b deleted on the laptop, a edited on the phone
  assert.deepStrictEqual([merged.mode, merged.orders.length], ['clinic', 1]);
  assert.ok(Sync.equal({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 }));
});

test('long-sentence helpers: order words, proceed, read back, "saare aath"', () => {
  const N = require('../nlu');
  const catalog = require('../data/catalog.json');
  assert.strictEqual(N.parseAmount('saare aath kar do').qty, null);
  assert.strictEqual(N.parseAmount('सारे आठ कर दो').qty, null);
  assert.strictEqual(N.parseAmount('sab 8 kg').qty, 8);
  assert.strictEqual(N.orderNow('abhi order nahi karna').value, 'no');
  assert.strictEqual(N.orderNow('अभी order नहीं करना ... अभी order करना है').value, 'unclear');
  assert.strictEqual(N.orderNow('ab order karo').value, 'yes');
  assert.strictEqual(N.orderNow('tamatar nahi hai').value, 'no');
  for (const text of ['saare aath kar do', 'सारे आठ कर दो', 'sab add karo, order mat karna', 'jo bola wo karo',
    'पता नहीं, जो भी मैंने बोला, वो सबको एक-एक करके add कर दो']) assert.ok(N.isProceed(text, catalog), text);
  for (const text of ['haan', 'sab order karo', 'haan sab add karo', 'sab 2 kg', 'tamatar add karo', 'jo bola padh ke sunao', 'sab hata do', 'kya kya add karu']) {
    assert.ok(!N.isProceed(text, catalog), text);
  }
  assert.ok(N.isReadBack('jo bola padh ke sunao') && N.isReadBack('अरे जो पहले था वो पढ़ के बोलो'));
  const name = (n) => N.findItems(n, catalog).found.map((f) => f.item.name);
  assert.deepStrictEqual(name('cherry tomatoes aur moong dal aur अरहर की दाल'), ['Cherry Tamatar', 'Moong Dal', 'Toor Dal']);
  assert.deepStrictEqual(name('daal do'), []);
});
