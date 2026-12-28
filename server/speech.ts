import { createHash } from 'node:crypto';
import { runLimited } from './limits.js';
import { config, requireDashScopeApiKey } from './config.js';

type Audio = { body: Buffer; type: string };
const TTS_HOP_TIMEOUT_MS = 5_000;
const TTS_RETRY_BACKOFF_MS = 2_500;
const TTS_MAX_ATTEMPTS = 3;

class TtsError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
  }
}

function isTransientStatus(status: number) {
  return status === 429 || status >= 500;
}

const pending = new Map<string, Promise<Audio>>();
const cache = new Map<string, { expires: number; audio: Audio }>();
const maxBytes = 24 * 1024 * 1024;
let bytes = 0;
function prune(now: number, incoming = 0) {
  for (const [key, item] of cache) {
    if (item.expires > now && bytes + incoming <= maxBytes) break;
    cache.delete(key);
    bytes -= item.audio.body.length;
  }
}
setInterval(() => prune(Date.now()), 60_000).unref();

async function generate(payload: string): Promise<Audio> {
  let response: Response;
  try {
    response = await fetch(config.dashscopeBaseUrl + '/api/v1/services/aigc/multimodal-generation/generation', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + requireDashScopeApiKey(), 'Content-Type': 'application/json' },
      body: payload,
      signal: AbortSignal.timeout(TTS_HOP_TIMEOUT_MS),
    });
  } catch {
    throw new TtsError('TTS service unavailable', true);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new TtsError('TTS service unavailable', isTransientStatus(response.status));
  }
  let result: { output?: { audio?: { url?: string } } };
  try {
    result = await response.json() as { output?: { audio?: { url?: string } } };
  } catch {
    throw new TtsError('Invalid TTS response', false);
  }
  let url: URL;
  try {
    url = new URL(result.output?.audio?.url ?? '');
  } catch {
    throw new TtsError('Invalid audio URL', false);
  }
  if (url.protocol !== 'https:') throw new TtsError('Invalid audio URL', false);
  let audio: Response;
  try {
    // DashScope 的签名音频地址可能再跳转一次。初始地址和最终地址都必须保持 HTTPS。
    audio = await fetch(url, { signal: AbortSignal.timeout(TTS_HOP_TIMEOUT_MS), redirect: 'follow' });
  } catch {
    throw new TtsError('Audio download failed', true);
  }
  try {
    if (audio.url && new URL(audio.url).protocol !== 'https:') {
      await audio.body?.cancel();
      throw new TtsError('Audio download failed', false);
    }
  } catch (error) {
    if (error instanceof TtsError) throw error;
    await audio.body?.cancel();
    throw new TtsError('Audio download failed', false);
  }
  if (!audio.ok || !audio.body) {
    await audio.body?.cancel();
    throw new TtsError('Audio download failed', isTransientStatus(audio.status));
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = audio.body.getReader();
  try {
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      total += chunk.byteLength;
      if (total > 4 * 1024 * 1024) {
        await reader.cancel();
        throw new TtsError('Audio too large', false);
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    if (error instanceof TtsError) throw error;
    throw new TtsError('Audio download failed', true);
  }
  if (!total) throw new TtsError('Empty audio', false);
  const type = audio.headers.get('content-type') ?? '';
  return { body: Buffer.concat(chunks), type: type.startsWith('audio/') ? type : 'audio/wav' };
}

async function generateWithRetry(payload: string): Promise<Audio> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= TTS_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await generate(payload);
    } catch (error) {
      lastError = error;
      if (!(error instanceof TtsError) || !error.retryable || attempt === TTS_MAX_ATTEMPTS) throw error;
      await new Promise(resolve => setTimeout(resolve, TTS_RETRY_BACKOFF_MS));
    }
  }
  throw lastError instanceof Error ? lastError : Error('TTS failed');
}

export function synthesize(name: string, text: string, voice: string, language_type: string) {
  const payload = JSON.stringify({ model: 'qwen3-tts-flash', input: { text, voice, language_type } });
  const key = createHash('sha256').update(JSON.stringify([name, payload])).digest('hex');
  prune(Date.now());
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit.audio);
  const job = pending.get(key);
  if (job) return job;
  // 同一句在途只合成一次，短暂的上游失败会退避重试，成功后缓存音频。
  const work = runLimited(name, 'tts', 1, () => generateWithRetry(payload))
    .then(audio => {
      const now = Date.now();
      prune(now, audio.body.length);
      cache.set(key, { audio, expires: now + 10 * 60_000 });
      bytes += audio.body.length;
      return audio;
    })
    .finally(() => pending.delete(key));
  pending.set(key, work);
  return work;
}
