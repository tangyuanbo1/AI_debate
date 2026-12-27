import express from 'express';
import { randomBytes } from 'node:crypto';
import { db } from './database.js';
import { validName, verifyPassword } from './password.js';

const lifetime = 8 * 60 * 60 * 1000;
// 仅本地开发命令显式允许 HTTP。生产入口默认要求 HTTPS。
const production = process.env.NODE_ENV === 'production' || !process.argv.includes('--local-http');
const cookie = production ? '__Host-debate' : 'debate';
const options = { httpOnly: true, secure: production, sameSite: 'strict', path: '/' } as const;
const sessions = new Map<string, { name: string; salt: string; expires: number }>();
const loginAttempts = new Map<string, number[]>();
let checking = 0;

function sessionId(req: express.Request) {
  const entry = req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(cookie + '='));
  return entry?.slice(cookie.length + 1) || '';
}

function cleanup(now: number) {
  for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
  for (const [ip, times] of loginAttempts) if (times[times.length - 1] <= now - 600_000) loginAttempts.delete(ip);
}
setInterval(() => cleanup(Date.now()), 60_000).unref();

export function installAuth(app: express.Express) {
  app.disable('x-powered-by');
  if (production) app.set('trust proxy', 'loopback');
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    if (production && !req.secure) return res.status(403).json({ error: '请使用 HTTPS 登录' });
    // 浏览器跨站表单不能携带此请求头。服务不允许跨域预检。
    if (req.get('X-Debate-Request') !== '1' || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: '请从本站页面访问' });
    }
    next();
  });

  app.post('/api/auth/login', express.json({ limit: '2kb' }), async (req, res) => {
    const now = Date.now();
    const ip = req.ip || 'local';
    const times = (loginAttempts.get(ip) || []).filter(t => t > now - 600_000);
    if (times.length >= 8 || checking >= 3 || (loginAttempts.size >= 10_000 && !loginAttempts.has(ip))) {
      return res.set('Retry-After', '600').status(429).json({ error: '登录尝试过多，请稍后再试' });
    }
    times.push(now);
    loginAttempts.set(ip, times);
    const { username, password } = req.body ?? {};
    if (typeof username !== 'string' || !validName.test(username) || typeof password !== 'string' || password.length > 128) {
      return res.status(401).json({ error: '账号或密码错误' });
    }
    checking++;
    try {
      const salt = await verifyPassword(username, password);
      if (!salt) return res.status(401).json({ error: '账号或密码错误' });
      // 成功的请求不占用共享出口的失败次数。
      const active = loginAttempts.get(ip);
      const index = active?.indexOf(now) ?? -1;
      if (active && index !== -1) active.splice(index, 1);
      if (!active?.length) loginAttempts.delete(ip);
      sessions.delete(sessionId(req));
      const existing = [...sessions].filter(([, s]) => s.name === username);
      if (existing.length >= 5) sessions.delete(existing[0][0]);
      const id = randomBytes(32).toString('base64url');
      sessions.set(id, { name: username, salt, expires: now + lifetime });
      res.cookie(cookie, id, { ...options, maxAge: lifetime });
      res.json({ username });
    } finally {
      checking--;
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    sessions.delete(sessionId(req));
    res.clearCookie(cookie, options).sendStatus(204);
  });

  // 密码重置、删除账号后，旧会话从下一次请求起失效。
  const current = db.prepare('SELECT 1 FROM accounts WHERE name=? AND salt=?');
  app.use('/api', (req, res, next) => {
    const id = sessionId(req);
    const session = sessions.get(id);
    if (!session || session.expires <= Date.now() || !current.get(session.name, session.salt)) {
      sessions.delete(id);
      return res.status(401).json({ error: '请重新登录' });
    }
    res.locals.username = session.name;
    next();
  });
  app.get('/api/auth/session', (_req, res) => res.json({ username: res.locals.username }));
}
