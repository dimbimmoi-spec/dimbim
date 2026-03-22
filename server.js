const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'store.json');

const sessions = new Map();
const sseByUserId = new Map();

const normalize = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

const ensureDb = () => {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) {
    const initial = {
      users: [],
      contactsByUserId: {},
      messages: []
    };
    fs.writeFileSync(DB_PATH, JSON.stringify(initial, null, 2));
  }
};

const readDb = () => {
  ensureDb();
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
};

const writeDb = (db) => {
  ensureDb();
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2));
  fs.renameSync(tmpPath, DB_PATH);
};

const sendJson = (res, statusCode, payload) => {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  });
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

const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => {
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return { salt, hash };
};

const safeUser = (user) => ({
  id: user.id,
  displayName: user.displayName,
  email: user.email,
  phone: user.phone,
  createdAt: user.createdAt
});

const findUserByIdentifier = (db, identifier) => {
  const key = normalize(identifier);
  if (!key) return null;
  return db.users.find((u) => u.email === key || u.phone === key) || null;
};

const findUserByTarget = (db, target) => findUserByIdentifier(db, target);

const getAuthUser = (req, db) => {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice('Bearer '.length).trim();
  const userId = sessions.get(token);
  if (!userId) return null;
  return db.users.find((u) => u.id === userId) || null;
};

const emitToUser = (userId, event, data) => {
  const res = sseByUserId.get(userId);
  if (!res) return;
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
};

const connectedUsers = () => {
  const userIds = new Set(sessions.values());
  return userIds.size;
};

const broadcastPresence = (db) => {
  const payload = { connectedUsers: connectedUsers() };
  for (const user of db.users) {
    emitToUser(user.id, 'presence-update', payload);
  }
};

const parsePath = (req) => new URL(req.url, `http://${req.headers.host}`);

const getMimeType = (filePath) => {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
};

const serveStatic = (req, res) => {
  const pathname = parsePath(req).pathname;
  const relative = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(PUBLIC_DIR, path.normalize(relative));
  if (!filePath.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: 'forbidden' });

  fs.readFile(filePath, (err, data) => {
    if (err) return sendJson(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': getMimeType(filePath) });
    res.end(data);
  });
};

const server = http.createServer(async (req, res) => {
  const url = parsePath(req);
  const db = readDb();

  if (req.method === 'POST' && url.pathname === '/api/auth') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'JSON invalide' });

    const displayName = (body.displayName || '').trim() || 'Utilisateur';
    const email = normalize(body.email);
    const phone = normalize(body.phone);
    const password = String(body.password || '');

    if (!email && !phone) return sendJson(res, 400, { error: 'email ou téléphone requis' });
    if (password.length < 8) return sendJson(res, 400, { error: 'mot de passe min 8 caractères' });

    const identifier = email || phone;
    let user = findUserByIdentifier(db, identifier);

    if (!user) {
      const collision = (email && findUserByIdentifier(db, email)) || (phone && findUserByIdentifier(db, phone));
      if (collision) return sendJson(res, 409, { error: 'email ou téléphone déjà utilisé' });

      const { salt, hash } = hashPassword(password);
      user = {
        id: crypto.randomUUID(),
        displayName,
        email,
        phone,
        passwordSalt: salt,
        passwordHash: hash,
        createdAt: new Date().toISOString()
      };
      db.users.push(user);
      db.contactsByUserId[user.id] = [];
      writeDb(db);
    } else {
      const attempted = hashPassword(password, user.passwordSalt);
      if (attempted.hash !== user.passwordHash) {
        return sendJson(res, 401, { error: 'identifiants invalides' });
      }
      if (displayName && displayName !== user.displayName) {
        user.displayName = displayName;
        writeDb(db);
      }
    }

    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, user.id);
    sendJson(res, 200, { token, me: safeUser(user), connectedUsers: connectedUsers() });
    broadcastPresence(readDb());
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/logout') {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      const token = auth.slice('Bearer '.length).trim();
      sessions.delete(token);
    }
    sendJson(res, 200, { ok: true });
    broadcastPresence(db);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    const token = url.searchParams.get('token') || '';
    const userId = sessions.get(token);
    const user = db.users.find((u) => u.id === userId);
    if (!user) return sendJson(res, 401, { error: 'token invalide' });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });

    sseByUserId.set(user.id, res);
    emitToUser(user.id, 'register-success', { me: safeUser(user), connectedUsers: connectedUsers() });

    req.on('close', () => {
      if (sseByUserId.get(user.id) === res) sseByUserId.delete(user.id);
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/contacts') {
    const user = getAuthUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'non autorisé' });
    return sendJson(res, 200, { contacts: db.contactsByUserId[user.id] || [] });
  }

  if (req.method === 'POST' && url.pathname === '/api/contacts') {
    const user = getAuthUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'non autorisé' });
    const body = await readBody(req);
    if (!body?.name || !body?.target) return sendJson(res, 400, { error: 'name et target requis' });

    const contacts = db.contactsByUserId[user.id] || [];
    contacts.push({ id: crypto.randomUUID(), name: String(body.name).trim(), target: String(body.target).trim() });
    db.contactsByUserId[user.id] = contacts;
    writeDb(db);
    return sendJson(res, 201, { contacts });
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/contacts/')) {
    const user = getAuthUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'non autorisé' });
    const id = url.pathname.split('/').pop();
    const contacts = db.contactsByUserId[user.id] || [];
    db.contactsByUserId[user.id] = contacts.filter((c) => c.id !== id);
    writeDb(db);
    return sendJson(res, 200, { contacts: db.contactsByUserId[user.id] });
  }

  if (req.method === 'GET' && url.pathname === '/api/messages') {
    const user = getAuthUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'non autorisé' });
    const target = normalize(url.searchParams.get('target'));
    if (!target) return sendJson(res, 400, { error: 'target requis' });

    const history = db.messages.filter((m) => {
      const a = normalize(m.from);
      const b = normalize(m.to);
      const meIds = [user.email, user.phone].filter(Boolean);
      return (meIds.includes(a) && b === target) || (meIds.includes(b) && a === target);
    });
    return sendJson(res, 200, { messages: history.slice(-100) });
  }

  if (req.method === 'POST' && url.pathname === '/api/message') {
    const fromUser = getAuthUser(req, db);
    if (!fromUser) return sendJson(res, 401, { error: 'non autorisé' });
    const body = await readBody(req);
    const target = normalize(body?.target);
    const text = String(body?.text || '').trim();
    if (!target || !text) return sendJson(res, 400, { error: 'target et text requis' });

    const toUser = findUserByTarget(db, target);
    if (!toUser) return sendJson(res, 404, { error: 'contact indisponible' });

    const fromIdentifier = fromUser.email || fromUser.phone;
    const payload = {
      id: crypto.randomUUID(),
      from: fromIdentifier,
      to: target,
      fromDisplayName: fromUser.displayName,
      text,
      createdAt: new Date().toISOString()
    };

    db.messages.push(payload);
    writeDb(db);
    emitToUser(toUser.id, 'new-message', payload);
    return sendJson(res, 200, { delivered: true, message: payload });
  }

  const relayCallEvent = async (eventName, endpoint, requiredField) => {
    if (!(req.method === 'POST' && url.pathname === endpoint)) return false;
    const fromUser = getAuthUser(req, db);
    if (!fromUser) return sendJson(res, 401, { error: 'non autorisé' });

    const body = await readBody(req);
    const target = normalize(body?.target);
    if (!target || !body?.[requiredField]) {
      return sendJson(res, 400, { error: `target et ${requiredField} requis` });
    }

    const toUser = findUserByTarget(db, target);
    if (!toUser) return sendJson(res, 404, { error: 'contact indisponible' });

    emitToUser(toUser.id, eventName, {
      from: { displayName: fromUser.displayName, email: fromUser.email, phone: fromUser.phone },
      [requiredField]: body[requiredField]
    });
    sendJson(res, 200, { relayed: true });
    return true;
  };

  if (await relayCallEvent('incoming-call', '/api/call/start', 'offer')) return;
  if (await relayCallEvent('call-answered', '/api/call/answer', 'answer')) return;
  if (await relayCallEvent('ice-candidate', '/api/call/ice', 'candidate')) return;

  if (req.method === 'POST' && url.pathname === '/api/call/end') {
    const fromUser = getAuthUser(req, db);
    if (!fromUser) return sendJson(res, 401, { error: 'non autorisé' });

    const body = await readBody(req);
    const target = normalize(body?.target);
    if (!target) return sendJson(res, 400, { error: 'target requis' });

    const toUser = findUserByTarget(db, target);
    if (!toUser) return sendJson(res, 404, { error: 'contact indisponible' });

    emitToUser(toUser.id, 'call-ended', {
      from: { displayName: fromUser.displayName, email: fromUser.email, phone: fromUser.phone }
    });
    return sendJson(res, 200, { relayed: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      connectedUsers: connectedUsers(),
      usersPersisted: db.users.length,
      messagesPersisted: db.messages.length
    });
  }

  serveStatic(req, res);
});

server.listen(PORT, () => {
  ensureDb();
  console.log(`Serveur prêt: http://localhost:${PORT}`);
});
