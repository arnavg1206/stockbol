// The two functions, with Anthropic and Twilio replaced by stand-ins.
const test = require('node:test');
const assert = require('node:assert');
const parse = require('../api/parse');
const send = require('../api/send');

async function call(handler, body, method = 'POST') {
  const out = {};
  const res = { status(code) { out.code = code; return this; }, json(data) { out.body = data; return this; } };
  await handler({ method, body }, res);
  return out;
}
const reply = (data, status = 200) => ({ ok: status < 300, status, json: async () => data });

test.beforeEach(() => {
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'DEMO_SUPPLIER_NUMBER', 'SEND_MOCK', 'TWILIO_WHATSAPP_FROM']) delete process.env[key];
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

const twilio = () => Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', DEMO_SUPPLIER_NUMBER: '+91 98765 43210' });

test('send posts one WhatsApp per order to the demo number only', async (t) => {
  twilio();
  const posts = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (options.method === 'POST') { posts.push(options.body); return reply({ sid: 'SM1', status: 'queued' }, 201); }
    return reply({ status: 'sent' });
  });
  const out = await call(send, { orders: [{ id: 'a', text: 'one', to: '+15550000000' }, { id: 'b', text: 'two' }] });
  assert.deepStrictEqual(out.body.results, [{ id: 'a', ok: true }, { id: 'b', ok: true }]);
  assert.strictEqual(posts.length, 2);
  assert.ok(posts.every((p) => p.get('To') === 'whatsapp:+919876543210' && p.get('From') === 'whatsapp:+14155238886'));
});

test('a late sandbox failure returns the wa.me backup', async (t) => {
  twilio();
  t.mock.method(console, 'error', () => {});
  t.mock.method(global, 'fetch', async (url, options) => (options.method === 'POST' ? reply({ sid: 'SM1' }, 201) : reply({ status: 'failed', error_code: 63015 })));
  const [result] = (await call(send, { orders: [{ id: 'a', text: 'नमस्ते & hi' }] })).body.results;
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.link, `https://wa.me/919876543210?text=${encodeURIComponent('नमस्ते & hi')}`);
});

test('send rejects bad input and missing setup', async (t) => {
  t.mock.method(console, 'error', () => {});
  assert.strictEqual((await call(send, { orders: [] })).code, 400);
  assert.strictEqual((await call(send, { orders: [{ id: 'a' }] })).code, 400);
  assert.strictEqual((await call(send, { orders: [{ id: 'a', text: 'x' }] })).body.results[0].ok, false);
});
