import type { Request, Response, RequestHandler } from 'express';
import { db } from './database.js';

type Kind = 'text' | 'tts' | 'ocr';
function limit(key: string, fallback: number): number {
  const n = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(n) || n < 0) throw Error('无效的额度配置 ' + key);
  return n;
}
function rules(kind: Kind, minute: number, day: number, concurrent: number, siteDay: number) {
  const prefix = kind.toUpperCase() + '_';
  return {
    minute: limit(prefix + 'PER_MINUTE', minute),
    day: limit(prefix + 'PER_DAY', day),
    concurrent: limit(prefix + 'CONCURRENT', concurrent),
    siteMinute: limit(prefix + 'SITE_PER_MINUTE', minute * 4),
    siteDay: limit(prefix + 'SITE_PER_DAY', siteDay),
    siteConcurrent: limit(prefix + 'SITE_CONCURRENT', concurrent * 4),
  };
}
const limits = {
  text: rules('text', 12, 120, 2, 500),
  tts: rules('tts', 30, 300, 2, 1200),
  ocr: rules('ocr', 2, 5, 1, 20),
};

const active = new Map<string, number>();
const usage = db.prepare(`SELECT
  coalesce(sum(units) FILTER (WHERE at > ?1 AND name = ?2),0) AS minute,
  coalesce(sum(units) FILTER (WHERE at >= ?3 AND name = ?2),0) AS day,
  coalesce(sum(units) FILTER (WHERE at > ?1),0) AS siteMinute,
  coalesce(sum(units) FILTER (WHERE at >= ?3),0) AS siteDay
  FROM usage WHERE kind = ?4 AND at >= min(?1, ?3)`);
const insert = db.prepare('INSERT INTO usage(at,name,kind,units) VALUES(?,?,?,?)');
const expire = db.prepare('DELETE FROM usage WHERE at < ?');
const DAY = 86_400_000;

export class QuotaExceeded extends Error {
  constructor(public retry: number, message: string) { super(message); }
}

// 北京时间零点重置日额度。发送前预扣，超时或断开连接后也不退回。
function reserve(name: string, kind: Kind, units: number) {
  const now = Date.now();
  const start = Math.floor((now + 8 * 3600_000) / DAY) * DAY - 8 * 3600_000;
  const rule = limits[kind];
  db.exec('BEGIN IMMEDIATE');
  try {
    expire.run(now - 7 * DAY);
    const used = usage.get({ '?1': now - 60000, '?2': name, '?3': start, '?4': kind })!;
    if (Number(used.day) + units > rule.day || Number(used.siteDay) + units > rule.siteDay) {
      throw new QuotaExceeded(Math.ceil((start + DAY - now) / 1000), '今日调用额度已用完，北京时间零点恢复');
    }
    if (Number(used.minute) + units > rule.minute || Number(used.siteMinute) + units > rule.siteMinute) {
      throw new QuotaExceeded(60, '调用过于频繁，请一分钟后再试');
    }
    insert.run(now, name, kind, units);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export async function runLimited<T>(name: string, kind: Kind, units: number, run: () => Promise<T>) {
  const rule = limits[kind];
  const key = kind + ':' + name;
  const count = (key: string) => active.get(key) ?? 0;
  if (count(key) >= rule.concurrent || count(kind) >= rule.siteConcurrent) {
    throw new QuotaExceeded(3, '正在处理其他请求，请稍后再试');
  }
  reserve(name, kind, units);
  active.set(key, count(key) + 1);
  active.set(kind, count(kind) + 1);
  try {
    return await run();
  } finally {
    for (const k of [key, kind]) {
      if (count(k) === 1) active.delete(k);
      else active.set(k, count(k) - 1);
    }
  }
}

export function metered(kind: 'text' | 'ocr', handler: (req: Request, res: Response) => Promise<unknown>, usesKb = false): RequestHandler {
  return async (req, res) => {
    if (kind === 'text' && Buffer.byteLength(JSON.stringify(req.body ?? {})) > 96 * 1024) {
      return res.status(413).json({ error: '辩论内容过长，请缩短后再试' });
    }
    // 启用知识库时需要决策、提取关键词和生成回复，整组预留，避免半途耗尽。
    const units = usesKb && req.body?.kb?.enabled ? 3 : 1;
    await runLimited(res.locals.username, kind, units, () => handler(req, res));
  };
}
