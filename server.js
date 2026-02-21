const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const usersByToken = new Map();
const tokenByIdentifier = new Map();
const sseByToken = new Map();

const normalize = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

const sendJson = (res, statusCode, payload) => {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
};

const readBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8') || '{}';
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const userIdentifiers = (user) => [normalize(user.email), normalize(user.phone)].filter(Boolean);

const connectedUsers = () => usersByToken.size;

const emitToToken = (token, event, data) => {
  const res = sseByToken.get(token);
  if (!res) return;
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
};

const broadcastPresence = () => {
  for (const token of sseByToken.keys()) {
    emitToToken(token, 'presence-update', { connectedUsers: connectedUsers() });
  }
};

const getUserByTarget = (target) => {
  const key = normalize(target);
  if (!key) return null;
  const token = tokenByIdentifier.get(key);
  if (!token) return null;
  return usersByToken.get(token) || null;
};

const registerUser = (profile) => {
  const displayName = (profile.displayName || '').trim() || 'Utilisateur';
  const email = normalize(profile.email);
  const phone = normalize(profile.phone);
  if (!email && !phone) return null;

  const token = crypto.randomUUID();
  const user = {
    token,
    displayName,
    email,
    phone,
    createdAt: new Date().toISOString()
  };

  usersByToken.set(token, user);
  userIdentifiers(user).forEach((id) => tokenByIdentifier.set(id, token));
  return user;
};

const unregisterUser = (token) => {
  const user = usersByToken.get(token);
  if (!user) return;
  userIdentifiers(user).forEach((id) => {
    if (tokenByIdentifier.get(id) === token) tokenByIdentifier.delete(id);
  });
  usersByToken.delete(token);
  const stream = sseByToken.get(token);
  if (stream) {
    stream.end();
    sseByToken.delete(token);
  }
  broadcastPresence();
};

const getMimeType = (filePath) => {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  return 'application/octet-stream';
};

const serveStatic = (req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
  const relative = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(PUBLIC_DIR, path.normalize(relative));

  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    res.writeHead(200, { 'Content-Type': getMimeType(filePath) });
    res.end(data);
  });
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'POST' && url.pathname === '/api/register') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'JSON invalide' });

    const user = registerUser(body);
    if (!user) return sendJson(res, 400, { error: 'email ou téléphone requis' });

    sendJson(res, 201, { me: user, connectedUsers: connectedUsers() });
    broadcastPresence();
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/logout') {
    const body = await readBody(req);
    if (!body?.token) return sendJson(res, 400, { error: 'token requis' });
    unregisterUser(body.token);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    const token = url.searchParams.get('token');
    if (!token || !usersByToken.has(token)) return sendJson(res, 401, { error: 'token invalide' });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });

    sseByToken.set(token, res);
    emitToToken(token, 'register-success', { me: usersByToken.get(token), connectedUsers: connectedUsers() });

    req.on('close', () => {
      if (sseByToken.get(token) === res) sseByToken.delete(token);
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/message') {
    const body = await readBody(req);
    const from = usersByToken.get(body?.token);
    if (!from) return sendJson(res, 401, { error: 'token invalide' });
    if (!body?.target || !body?.text?.trim()) return sendJson(res, 400, { error: 'target et text requis' });

    const to = getUserByTarget(body.target);
    if (!to) return sendJson(res, 404, { error: 'contact indisponible' });

    const payload = { from, text: body.text.trim(), createdAt: new Date().toISOString() };
    emitToToken(to.token, 'new-message', payload);
    return sendJson(res, 200, { delivered: true, target: body.target, text: payload.text, createdAt: payload.createdAt });
  }

  const relayCallEvent = async (eventName, urlPath, requiredField) => {
    if (!(req.method === 'POST' && url.pathname === urlPath)) return false;
    const body = await readBody(req);
    const from = usersByToken.get(body?.token);
    if (!from) return sendJson(res, 401, { error: 'token invalide' });
    if (!body?.target || !body?.[requiredField]) return sendJson(res, 400, { error: `target et ${requiredField} requis` });

    const to = getUserByTarget(body.target);
    if (!to) return sendJson(res, 404, { error: 'contact indisponible' });

    emitToToken(to.token, eventName, { from, [requiredField]: body[requiredField] });
    sendJson(res, 200, { relayed: true });
    return true;
  };

  if (await relayCallEvent('incoming-call', '/api/call/start', 'offer')) return;
  if (await relayCallEvent('call-answered', '/api/call/answer', 'answer')) return;
  if (await relayCallEvent('ice-candidate', '/api/call/ice', 'candidate')) return;

  if (req.method === 'POST' && url.pathname === '/api/call/end') {
    const body = await readBody(req);
    const from = usersByToken.get(body?.token);
    if (!from) return sendJson(res, 401, { error: 'token invalide' });
    if (!body?.target) return sendJson(res, 400, { error: 'target requis' });

    const to = getUserByTarget(body.target);
    if (!to) return sendJson(res, 404, { error: 'contact indisponible' });

    emitToToken(to.token, 'call-ended', { from });
    return sendJson(res, 200, { relayed: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, connectedUsers: connectedUsers() });
  }

  serveStatic(req, res);
});

server.listen(PORT, () => {
  console.log(`Serveur prêt: http://localhost:${PORT}`);
});
