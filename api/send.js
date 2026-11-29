// POST /api/send  {orders:[{id, text}]} -> one WhatsApp per order through the Twilio sandbox.
// The destination always comes from DEMO_SUPPLIER_NUMBER, so a caller cannot choose who gets messaged.
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const digits = () => String(process.env.DEMO_SUPPLIER_NUMBER || '').replace(/\D/g, '');
const waLink = (text) => `https://wa.me/${digits()}?text=${encodeURIComponent(text)}`;

async function sendOne(text) {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token } = process.env;
  if (!sid || !token || !digits()) throw new Error('Twilio is not configured');
  const base = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages`;
  const headers = { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64') };

  const response = await fetch(`${base}.json`, {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      From: process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886',
      To: `whatsapp:+${digits()}`,
      Body: text,
    }),
    signal: AbortSignal.timeout(6000),
  });
  const message = await response.json();
  if (!response.ok) throw new Error(message.message || `Twilio HTTP ${response.status}`);

  // Sandbox problems (number not joined, 24-hour window closed) only show up after queuing.
  await wait(1500);
  const check = await fetch(`${base}/${message.sid}.json`, { headers, signal: AbortSignal.timeout(3000) })
    .then((r) => r.json())
    .catch(() => null);
  if (check && ['failed', 'undelivered'].includes(check.status)) throw new Error(`Twilio ${check.status} (code ${check.error_code})`);
}

module.exports = async function send(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const orders = req.body && req.body.orders;
  const valid = Array.isArray(orders) && orders.length > 0 && orders.length <= 10 &&
    orders.every((o) => o && typeof o.id === 'string' && typeof o.text === 'string' && o.text && o.text.length <= 1500);
  if (!valid) return res.status(400).json({ error: 'orders must be 1-10 items with id and text' });

  const mock = process.env.SEND_MOCK;
  const results = await Promise.all(orders.map(async ({ id, text }) => {
    try {
      if (mock === 'fail') throw new Error('forced failure (SEND_MOCK=fail)');
      if (mock !== '1') await sendOne(text);
      return { id, ok: true };
    } catch (error) {
      console.error('send failed', error.message);
      return { id, ok: false, error: error.message, link: waLink(text) };
    }
  }));
  return res.status(200).json({ results });
};
