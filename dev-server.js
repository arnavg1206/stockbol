// Local server with no dependencies: static files plus the two functions in api/.
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = __dirname;
if (fs.existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
// A placeholder copied from .env.example is not a key.
for (const [name, value] of Object.entries(process.env)) if (/^your-/.test(value)) delete process.env[name];

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };
const PUBLIC = new Set(['/index.html', '/styles.css', '/app.js', '/nlu.js', '/setup.js', '/i18n.js', '/sync.js', '/data/catalog.json', '/data/suppliers.json']);
const API = { '/api/parse': require('./api/parse'), '/api/items': require('./api/items'), '/api/account': require('./api/account'), '/api/demo': require('./api/demo'), '/api/speak': require('./api/speak') };

http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (data) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)); };

  if (API[pathname]) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 1500000) return res.status(413).json({ error: 'too large' });
    }
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { return res.status(400).json({ error: 'bad JSON' }); }
    return API[pathname](req, res);
  }
  const file = pathname === '/' ? '/index.html' : pathname;
  if (!PUBLIC.has(file)) return res.status(404).end('Not found');
  res.setHeader('content-type', `${TYPES[path.extname(file)]}; charset=utf-8`);
  fs.createReadStream(path.join(root, file)).pipe(res);
}).listen(process.env.PORT || 3000, () => console.log(`StockBol: http://localhost:${process.env.PORT || 3000}`));
