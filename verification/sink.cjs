// Local TLS sink: records only event names. node sink.cjs <key> <cert> <port> <out>
const https = require('node:https'), zlib = require('node:zlib'), fs = require('node:fs')
const [key, cert, port, out] = process.argv.slice(2)
https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
  const parts = []
  req.on('data', d => parts.push(d)).on('end', () => {
    let b = Buffer.concat(parts), names = null
    try { if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b); const v = JSON.parse(b); names = (v.batch ?? [v]).map(e => e.event) } catch {}
    fs.appendFileSync(out, JSON.stringify({ t: Date.now(), host: req.headers.host, path: req.url.split('?')[0], names }) + '\n')
    res.setHeader('content-type', 'application/json'); res.end('{"status":1}')
  })
}).listen(Number(port), '127.0.0.1')
