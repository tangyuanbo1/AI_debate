import type { SpeakerRole, DebateSide, Argument } from "../types";

type StreamChunk = { text?: string; done?: boolean; error?: string; debug?: any };

async function* sseToChunks(resp: Response): AsyncGenerator<StreamChunk> {
  const reader = resp.body?.getReader();
  if (!reader) return;

  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop() ?? "";

    for (const evt of events) {
      const lines = evt.split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const raw = trimmed.replace(/^data:\s*/, "");
        if (!raw || raw === "[DONE]") continue;
        try {
          const payload = JSON.parse(raw) as StreamChunk;
          yield payload;
        } catch {
          // ignore
        }
      }
    }
  }
}

export async function generateDebateResponseStream(
  topic: string,
  role: SpeakerRole,
  side: DebateSide,
  history: Argument[],
  lang: 'zh-CN' | 'en-US' | 'auto',
  kb?: { enabled?: boolean; selectedDocIds?: string[]; topK?: number; debug?: boolean },
  extra?: {
    freeDebate?: {
      kind: 'ai_attack' | 'ai_rebut' | 'ai_reply';
      attackerName?: string;
      targetSpeakerName?: string;
      targetSide?: 'PRO' | 'CON';
    };
  },
  signal?: AbortSignal
) {
  const resp = await apiFetch("/api/debate/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      topic,
      role,
      side,
      history,
      lang,
      kb,
      ...extra,
    }),
    signal,
  });

  if (!resp.ok) {
    if (resp.status === 429 || resp.status === 413) {
      const data = await resp.json().catch(() => null);
      throw new Error(data?.error || '请求受限，请稍后再试');
    }
    const detail = await resp.text().catch(() => "");
    throw new Error(`API error: ${resp.status} ${detail}`);
  }

  // 返回一个 async iterable，兼容 App.tsx 里 `for await`
  return (async function* () {
    for await (const chunk of sseToChunks(resp)) {
      if (chunk?.debug) yield { debug: chunk.debug };
      if (chunk?.text) yield { text: chunk.text };
      if (chunk?.error) throw new Error(chunk.error);
    }
  })();
}

export async function generateJudgeVerdict(
  topic: string,
  history: Argument[],
  lang: 'zh-CN' | 'en-US' | 'auto',
  kb?: { enabled?: boolean; selectedDocIds?: string[]; topK?: number }
) {
  const resp = await apiFetch("/api/judge", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ topic, history, lang, kb }),
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`Judge API error: ${resp.status} ${detail}`);
  }

  const json = (await resp.json()) as { text?: string };
  return json.text ?? "";
}

/** 裁判判词流式 SSE，与辩论流相同 data 格式 */
export async function* generateJudgeVerdictStream(
  topic: string,
  history: Argument[],
  lang: 'zh-CN' | 'en-US' | 'auto',
  kb?: { enabled?: boolean; selectedDocIds?: string[]; topK?: number; debug?: boolean }
): AsyncGenerator<StreamChunk> {
  const resp = await apiFetch("/api/judge/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ topic, history, lang, kb }),
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`Judge API error: ${resp.status} ${detail}`);
  }

  for await (const chunk of sseToChunks(resp)) {
    yield chunk;
  }
}

export async function transcribeAudio(_base64Audio: string, _mimeType: string): Promise<string> {
  // 这里的原实现依赖 Gemini 多模态；DashScope 的语音识别需要单独接入语音服务。
  // 先返回空字符串，避免前端弹“失败”提示。
  return "";
}

const TTS_MAX_CONCURRENT = 2;
const TTS_CLIENT_MAX_ATTEMPTS = 3;
const TTS_CLIENT_TIMEOUT_MS = 30_000;
let ttsInFlight = 0;
type TtsWaiter = {
  signal: AbortSignal;
  resolve: (acquired: boolean) => void;
  settled: boolean;
  onAbort?: () => void;
};
const ttsWaitQueue: TtsWaiter[] = [];

function pumpTtsSlots() {
  while (ttsInFlight < TTS_MAX_CONCURRENT && ttsWaitQueue.length > 0) {
    const waiter = ttsWaitQueue.shift()!;
    if (waiter.settled || waiter.signal.aborted) continue;
    waiter.settled = true;
    if (waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
    ttsInFlight += 1;
    waiter.resolve(true);
  }
}

function acquireTtsSlot(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ttsInFlight < TTS_MAX_CONCURRENT) {
    ttsInFlight += 1;
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    const waiter: TtsWaiter = { signal, resolve, settled: false };
    waiter.onAbort = () => {
      if (waiter.settled) return;
      waiter.settled = true;
      const index = ttsWaitQueue.indexOf(waiter);
      if (index >= 0) ttsWaitQueue.splice(index, 1);
      resolve(false);
    };
    signal.addEventListener('abort', waiter.onAbort, { once: true });
    ttsWaitQueue.push(waiter);
  });
}

function releaseTtsSlot() {
  ttsInFlight = Math.max(0, ttsInFlight - 1);
  pumpTtsSlots();
}

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function retryableTtsStatus(status: number) {
  return status === 429 || (status >= 500 && status < 600);
}

// 每句最多请求三轮。预取保存 Blob，真正播放时才分配并回收对象 URL。
export async function synthesizeSpeech(
  text: string,
  lang: 'zh-CN' | 'en-US',
  opts: { speakerId?: string; signal: AbortSignal },
): Promise<Blob | null> {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 500 || opts.signal.aborted) return null;
  const acquired = await acquireTtsSlot(opts.signal);
  if (!acquired) return null;
  try {
    for (let attempt = 0; attempt < TTS_CLIENT_MAX_ATTEMPTS; attempt += 1) {
      if (opts.signal.aborted) return null;
      let status = 0;
      try {
        const response = await apiFetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: trimmed, lang, speakerId: opts.speakerId ?? null }),
          signal: AbortSignal.any([opts.signal, AbortSignal.timeout(TTS_CLIENT_TIMEOUT_MS)]),
        });
        status = response.status;
        if (response.ok) return await response.blob();
        if (!retryableTtsStatus(response.status) || attempt === TTS_CLIENT_MAX_ATTEMPTS - 1) return null;
      } catch {
        if (opts.signal.aborted || attempt === TTS_CLIENT_MAX_ATTEMPTS - 1) return null;
      }
      const backoff = status === 429 ? 500 * 2 ** attempt + Math.random() * 200 : 400 + attempt * 300;
      await delay(backoff);
    }
    return null;
  } finally {
    releaseTtsSlot();
  }
}


import { apiFetch } from './api';
