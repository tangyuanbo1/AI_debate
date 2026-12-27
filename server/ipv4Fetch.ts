import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';

type RequestInfo = string | Request;

/** 解析成功后的短期缓存，避免每句语音都再查一次域名 */
const CACHE_MS = 20_000;
/** 系统 DNS 抖动时最多等这么久，超时就用上次的 IPv4，避免把整个进程堵死 */
const LOOKUP_MS = 2_000;
const CONNECT_MS = 8_000;

dns.setDefaultResultOrder('ipv4first');

const cache = new Map<string, { ip: string; exp: number }>();
const lastGood = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

function lookup4(hostname: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(`解析 ${hostname} 超时`), { code: 'ETIMEOUT' }));
    }, LOOKUP_MS);
    // 只问 A 记录。这台机器没有 IPv6 出口，连到 AAAA 地址会直接失败。
    dns.lookup(hostname, { family: 4 }, (err, address) => {
      clearTimeout(timer);
      if (err || !address) {
        reject(err ?? Object.assign(new Error(`无法解析 ${hostname}`), { code: 'ENOTFOUND' }));
        return;
      }
      resolve(address);
    });
  });
}

export function resolveIpv4(hostname: string): Promise<string> {
  if (net.isIP(hostname) === 4) return Promise.resolve(hostname);
  const hit = cache.get(hostname);
  if (hit && hit.exp > Date.now()) return Promise.resolve(hit.ip);
  const pending = inflight.get(hostname);
  if (pending) return pending;

  const job = (async () => {
    try {
      const ip = await lookup4(hostname);
      cache.set(hostname, { ip, exp: Date.now() + CACHE_MS });
      if (lastGood.get(hostname) !== ip) console.log(`[dns] ${hostname} -> ${ip}`);
      lastGood.set(hostname, ip);
      return ip;
    } catch (err: any) {
      const stale = lastGood.get(hostname);
      if (stale) {
        console.warn(`[dns] ${hostname} 解析失败(${err?.code || err?.message})，改用上次的 IPv4 ${stale}`);
        return stale;
      }
      throw err;
    }
  })().finally(() => {
    inflight.delete(hostname);
  });

  inflight.set(hostname, job);
  return job;
}

function ipv4Lookup(
  hostname: string,
  options: { all?: boolean },
  callback: (err: NodeJS.ErrnoException | null, address: any, family?: number) => void,
) {
  resolveIpv4(hostname).then(
    (ip) => {
      if (options?.all) callback(null, [{ address: ip, family: 4 }]);
      else callback(null, ip, 4);
    },
    (err) => callback(err as NodeJS.ErrnoException, options?.all ? [] : '', 4),
  );
}

async function requestBody(input: RequestInfo | URL, init?: RequestInit): Promise<Buffer | undefined> {
  const raw = init?.body ?? null;
  if (raw == null) {
    if (typeof input !== 'string' && !(input instanceof URL) && input.body) {
      return Buffer.from(await input.arrayBuffer());
    }
    return undefined;
  }
  if (typeof raw === 'string') return Buffer.from(raw);
  if (raw instanceof Uint8Array) return Buffer.from(raw);
  return Buffer.from(await new Response(raw).arrayBuffer());
}

function ipv4Request(url: URL, input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
  const lib = url.protocol === 'https:' ? https : http;
  return requestBody(input, init).then(
    (body) =>
      new Promise<Response>((resolve, reject) => {
        const headers = new Headers(init?.headers);
        if (typeof input !== 'string' && !(input instanceof URL)) {
          input.headers.forEach((value, key) => {
            if (!headers.has(key)) headers.set(key, value);
          });
        }
        if (body) headers.set('content-length', String(body.length));
        const headerObj: Record<string, string> = {};
        headers.forEach((value, key) => {
          if (key === 'host') return;
          headerObj[key] = value;
        });

        const req = lib.request(
          {
            hostname: url.hostname,
            port: url.port || undefined,
            path: `${url.pathname}${url.search}`,
            method: (init?.method || (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET')).toUpperCase(),
            headers: headerObj,
            servername: url.hostname,
            lookup: ipv4Lookup,
            signal: init?.signal ?? undefined,
          },
          (incoming) => {
            req.socket?.setTimeout(0);
            const respHeaders = new Headers();
            for (const [key, value] of Object.entries(incoming.headers)) {
              if (value == null) continue;
              if (Array.isArray(value)) value.forEach((item) => respHeaders.append(key, item));
              else respHeaders.append(key, value);
            }
            resolve(new Response(Readable.toWeb(incoming) as ReadableStream, {
              status: incoming.statusCode || 0,
              headers: respHeaders,
            }));
          },
        );

        let connected = false;
        req.on('socket', (socket) => {
          socket.setTimeout(CONNECT_MS);
          socket.on('timeout', () => {
            if (connected) return;
            const err = new Error(`连接 ${url.hostname} 超时`);
            err.name = 'TimeoutError';
            req.destroy(err);
          });
        });
        const markConnected = () => {
          connected = true;
          req.socket?.setTimeout(0);
        };
        req.on('connect', markConnected);
        req.on('secureConnect' as any, markConnected);
        req.on('response', markConnected);
        req.on('error', reject);
        if (body && body.length) req.end(body);
        else req.end();
      }),
  );
}

/** 替换全局 fetch：只连 IPv4，解析失败时用上次成功的地址，不再把进程卡住 */
export function installIpv4Dispatcher(): void {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(href);
      // multipart 交给原生 fetch 生成表单边界和对应的 Content-Type。
      if (init?.body instanceof FormData) return nativeFetch(input, init);
      if (url.protocol === 'http:' || url.protocol === 'https:') return await ipv4Request(url, input, init);
    } catch (err) {
      if (err instanceof TypeError && String(err.message).includes('Invalid URL')) {
        return nativeFetch(input, init);
      }
      throw err;
    }
    return nativeFetch(input, init);
  }) as typeof fetch;
  console.log('[dns] 已固定走 IPv4；解析失败时使用上次成功的地址');
}
