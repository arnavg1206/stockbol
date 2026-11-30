// A stand-in for the parts of Supabase's REST API that /api/account uses. Data lives in memory.
const http = require('http');

function handle(rows, method, url, body) {
  const { pathname, searchParams } = new URL(url, 'http://x');
  const where = [...searchParams].filter(([k]) => k !== 'select').map(([k, v]) => [k, v.replace(/^eq\./, '')]);
  const found = () => rows.filter((r) => where.every(([k, v]) => String(r[k]) === v));
  const copy = (list) => JSON.parse(JSON.stringify(list));
  if (pathname.endsWith('/rpc/stockbol_attempt')) {
    const open = rows.filter((r) => r.phone === body.p_phone && !(r.locked_until > Date.now()));
    open.forEach((r) => {
      if (r.attempts >= 4) Object.assign(r, { attempts: 0, locked_until: Date.now() + 900000 });
      else r.attempts++;
    });
    return [200, copy(open)];
  }
  if (method === 'POST') {
    if (rows.some((r) => r.phone === body.phone)) return [409, { code: '23505' }];
    const row = Object.assign({ version: 1, attempts: 0, locked_until: null }, body);
    rows.push(row);
    return [201, copy([row])];
  }
  const hits = found();
  if (method === 'PATCH') hits.forEach((r) => Object.assign(r, body));
  if (method === 'DELETE') hits.forEach((r) => rows.splice(rows.indexOf(r), 1));
  return [200, copy(hits)];
}

module.exports = handle;
if (require.main === module) {
  const rows = [];
  http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const [status, data] = handle(rows, req.method, req.url, raw ? JSON.parse(raw) : null);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  }).listen(process.env.PORT || 3499);
}
