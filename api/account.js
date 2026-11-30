// POST /api/account  {action: register | login | load | save | delete, ...}
// Phone number + 6-digit PIN, with each account's data stored in Supabase. Only this server holds the database key.
const crypto = require('crypto');
const { phoneNumber } = require('../nlu');

const TABLE = 'stockbol_accounts';
const MAX_DATA = 1000000;
const SESSION_DAYS = 180;

class DbError extends Error {}

async function db(path, { method = 'GET', body, prefer } = {}) {
  const key = process.env.SUPABASE_SECRET_KEY;
  const headers = { apikey: key, 'content-type': 'application/json' };
  // Older service_role keys are tokens and also go here; new sb_secret_ keys must not.
  if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`;
  if (prefer) headers.prefer = prefer;
  const response = await fetch(`${process.env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/${path}`, {
    method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  if (response.status === 409) return null; // the phone number is already there
  if (!response.ok) throw new DbError(`Supabase ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : [];
}

const hmac = (value) => crypto.createHmac('sha256', process.env.APP_SECRET).update(value).digest('base64url');
// The PIN is mixed with the server secret first: a copy of the database alone cannot be used to try all PINs.
const hashPin = (pin, salt) => new Promise((resolve, reject) => {
  crypto.scrypt(hmac(`pin:${pin}`), salt, 32, (error, key) => (error ? reject(error) : resolve(key.toString('base64url'))));
});
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// A session names the phone and the account's salt, so it dies with the account.
function makeToken(phone, salt) {
  const body = Buffer.from(JSON.stringify({ p: phone, s: salt, e: Date.now() + SESSION_DAYS * 86400000 })).toString('base64url');
  return `${body}.${hmac(body)}`;
}
function readToken(token) {
  const [body, signature] = String(token || '').split('.');
  if (!body || !signature || !same(signature, hmac(body))) return null;
  const { p, s, e } = JSON.parse(Buffer.from(body, 'base64url').toString());
  return e > Date.now() ? { phone: p, salt: s } : null;
}

const isData = (data) => data && typeof data === 'object' && !Array.isArray(data) && JSON.stringify(data).length <= MAX_DATA;
const eq = (value) => `eq.${encodeURIComponent(value)}`;

const ACTIONS = {
  async register({ phone, pin, data }, fail) {
    if (!isData(data)) return fail(400, 'data missing or too large');
    const salt = crypto.randomBytes(16).toString('base64url');
    const rows = await db(TABLE, { method: 'POST', prefer: 'return=representation', body: { phone, salt, pin_hash: await hashPin(pin, salt), data } });
    if (!rows) return fail(409, 'Is number ka account pehle se hai. Login karein.');
    return { token: makeToken(phone, salt), version: rows[0].version };
  },

  async login({ phone, pin }, fail) {
    const [row] = await db('rpc/stockbol_attempt', { method: 'POST', body: { p_phone: phone } });
    if (!row) {
      const [exists] = await db(`${TABLE}?phone=${eq(phone)}&select=phone`);
      await hashPin(pin, 'no-such-account'); // answer an unknown number no faster than a known one
      return exists ? fail(429, 'Bahut baar galat PIN. 15 minute baad try karein.') : fail(401, 'Number ya PIN galat hai.');
    }
    if (!same(await hashPin(pin, row.salt), row.pin_hash)) return fail(401, 'Number ya PIN galat hai.');
    await db(`${TABLE}?phone=${eq(phone)}`, { method: 'PATCH', body: { attempts: 0, locked_until: null } });
    return { token: makeToken(phone, row.salt), version: row.version, data: row.data };
  },

  async load({ session, version }, fail) {
    const where = `${TABLE}?phone=${eq(session.phone)}&salt=${eq(session.salt)}`;
    const [row] = await db(`${where}&select=version`);
    if (!row) return fail(401, 'Dobara login karein.');
    if (row.version === version) return { version, unchanged: true };
    const [full] = await db(`${where}&select=version,data`);
    return full ? { version: full.version, data: full.data } : fail(401, 'Dobara login karein.');
  },

  // Saves only over the version the device started from; otherwise returns the newer copy to merge.
  async save({ session, data, version }, fail) {
    if (!isData(data) || !Number.isInteger(version)) return fail(400, 'data missing or too large');
    const where = `${TABLE}?phone=${eq(session.phone)}&salt=${eq(session.salt)}`;
    const rows = await db(`${where}&version=eq.${version}&select=version`, { method: 'PATCH', prefer: 'return=representation', body: { data, version: version + 1 } });
    if (rows.length) return { version: rows[0].version };
    const [row] = await db(`${where}&select=version,data`);
    return row ? { conflict: true, version: row.version, data: row.data } : fail(401, 'Dobara login karein.');
  },

  async delete({ session }) {
    await db(`${TABLE}?phone=${eq(session.phone)}&salt=${eq(session.salt)}`, { method: 'DELETE' });
    return { deleted: true };
  },
};

module.exports = async function account(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { SUPABASE_URL, SUPABASE_SECRET_KEY, APP_SECRET } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !APP_SECRET) return res.status(503).json({ error: 'Login band hai. Key not set: SUPABASE_URL, SUPABASE_SECRET_KEY, APP_SECRET.' });

  const body = req.body || {};
  const { action } = body;
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) return res.status(400).json({ error: 'unknown action' });
  const input = Object.assign({}, body);
  if (action === 'register' || action === 'login') {
    input.phone = phoneNumber(String(body.phone || ''));
    if (!input.phone) return res.status(400).json({ error: '10 ank ka phone number likhiye.' });
    if (!/^\d{6}$/.test(String(body.pin || ''))) return res.status(400).json({ error: 'PIN 6 ank ka hona chahiye.' });
    input.pin = String(body.pin);
  }
  let failed = null;
  const fail = (code, error) => { failed = { code, error }; };
  try {
    if (!['register', 'login'].includes(action)) {
      input.session = readToken(body.token);
      if (!input.session) return res.status(401).json({ error: 'Dobara login karein.' });
    }
    const result = await ACTIONS[action](input, fail);
    if (failed) return res.status(failed.code).json({ error: failed.error });
    return res.status(200).json(result);
  } catch (error) {
    console.error('account failed', error.message);
    return res.status(502).json({ error: 'Server se connect nahi ho paya. Dobara try karein.' });
  }
};
