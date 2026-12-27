import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { db } from './database.js';

export const validName = /^[a-zA-Z0-9_.-]{1,40}$/;
const dummySalt = randomBytes(16).toString('hex');

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (err, key) => err ? reject(err) : resolve(key));
  });
}

export async function saveAccount(name: string, password: string, reset = false) {
  if (!validName.test(name) || password.length < 16 || password.length > 128) throw Error('账号或密码格式错误');
  const salt = randomBytes(16).toString('hex');
  const digest = (await derive(password, salt)).toString('hex');
  const sql = reset
    ? 'UPDATE accounts SET salt=?, digest=? WHERE name=?'
    : 'INSERT OR IGNORE INTO accounts(salt,digest,name) VALUES(?,?,?)';
  if (!db.prepare(sql).run(salt, digest, name).changes) throw Error(reset ? '账号不存在' : '账号已存在');
}

export async function verifyPassword(name: string, password: string) {
  const row = db.prepare('SELECT salt,digest FROM accounts WHERE name=?').get(name);
  const key = await derive(password, String(row?.salt ?? dummySalt));
  if (!row || !timingSafeEqual(key, Buffer.from(String(row.digest), 'hex'))) return null;
  return String(row.salt);
}
