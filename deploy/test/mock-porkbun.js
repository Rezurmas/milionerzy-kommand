'use strict';
// Atrapa API Porkbun do testów million-ddns (ping, retrieveByNameType, create, editByNameType).
// Użycie: node mock-porkbun.js <port>   ;  zmiana "publicznego IP": GET /__setip?ip=1.2.3.4 ; stan: GET /__state
const http = require('node:http');
const port = Number(process.argv[2] || 18080);
let yourIp = '203.0.113.7';
const records = []; // {id,name,type,content,ttl}
let nextId = 1;
const KEY = 'pk1_test', SECRET = 'sk1_test';

function send(res, obj, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__setip') { yourIp = url.searchParams.get('ip'); return send(res, { yourIp }); }
  if (url.pathname === '/__reset') { records.length = 0; nextId = 1; yourIp = '203.0.113.7'; return send(res, { reset: true }); }
  if (url.pathname === '/__state') return send(res, { yourIp, records });
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let j = {};
    try { j = body ? JSON.parse(body) : {}; } catch { return send(res, { status: 'ERROR', message: 'bad json' }, 400); }
    console.log(req.method, url.pathname, Object.keys(j).filter((k) => !/key/i.test(k)).join(','));
    if (j.apikey !== KEY || j.secretapikey !== SECRET) return send(res, { status: 'ERROR', message: 'Invalid API key. (001)' }, 403);
    const p = url.pathname.replace('/api/json/v3', '');
    let m;
    if (p === '/ping') return send(res, { status: 'SUCCESS', yourIp });
    if ((m = p.match(/^\/dns\/retrieveByNameType\/([^/]+)\/([^/]+)\/([^/]*)$/))) {
      const rs = records.filter((r) => r.type === m[2] && r.name === `${m[3]}.${m[1]}`);
      return send(res, { status: 'SUCCESS', records: rs });
    }
    if ((m = p.match(/^\/dns\/create\/([^/]+)$/))) {
      records.push({ id: String(nextId++), name: `${j.name}.${m[1]}`, type: j.type, content: j.content, ttl: j.ttl });
      return send(res, { status: 'SUCCESS', id: nextId - 1 });
    }
    if ((m = p.match(/^\/dns\/editByNameType\/([^/]+)\/([^/]+)\/([^/]*)$/))) {
      const r = records.find((x) => x.type === m[2] && x.name === `${m[3]}.${m[1]}`);
      if (!r) return send(res, { status: 'ERROR', message: 'no record' });
      r.content = j.content; r.ttl = j.ttl;
      return send(res, { status: 'SUCCESS' });
    }
    send(res, { status: 'ERROR', message: 'not found ' + p }, 404);
  });
}).listen(port, '0.0.0.0', () => console.log('mock porkbun on', port));
