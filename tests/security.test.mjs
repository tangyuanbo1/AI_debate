import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'debate-test-'));
Object.assign(process.env, {
  NODE_ENV: 'production',
  DEBATE_PRIVATE_DIR: path.join(root, 'private'),
  DEBATE_DATA_DIR: path.join(root, 'data'),
  DEBATE_SECRETS_FILE: path.join(root, 'none.json'),
  DASHSCOPE_API_KEY: 'mock', PADDLEOCR_TOKEN: 'mock',
  DASHSCOPE_BASE_URL: 'https://models.invalid',
  TEXT_PER_DAY: '6', TEXT_PER_MINUTE: '5', TEXT_SITE_PER_DAY: '7',
  TTS_PER_DAY: '4', TTS_CONCURRENT: '1', OCR_PER_DAY: '1',
});
const { app } = await import('../server/dist/index.js');
const { db } = await import('../server/dist/database.js');
const { runLimited, QuotaExceeded } = await import('../server/dist/limits.js');
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const realFetch = globalThis.fetch;
let speechCalls = 0, textCalls = 0, downloads = 0;
globalThis.fetch = async (url, init) => {
  if (String(url) === 'https://audio.invalid/file') {
    downloads++;
    return new Response('audio', { headers: { 'content-type': 'audio/wav' } });
  }
  assert.ok(String(url).startsWith('https://models.invalid/'));
  const body = JSON.parse(init.body);
  if (body.model === 'qwen3-tts-flash') {
    speechCalls++;
    await new Promise(resolve => setTimeout(resolve, 40));
    if (body.input.text === 'fail') return new Response('', { status: 503 });
    return Response.json({ output: { audio: { url: 'https://audio.invalid/file' } } });
  }
  textCalls++;
  assert.equal(body.parameters.max_tokens, 2048);
  const result = { output: { text: 'sample' } };
  return body.stream ? new Response('data: ' + JSON.stringify(result) + '\n\n') : Response.json(result);
};
after(async () => {
  globalThis.fetch = realFetch;
  await new Promise(resolve => server.close(resolve));
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function api(route, cookie = '', body, headers = {}) {
  return realFetch(base + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Forwarded-Proto': 'https', 'X-Debate-Request': '1', cookie, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}
test('业务请求无需应用账号，但仍受同源和 HTTPS 防护', async () => {
  for (const path of ['debates', 'kb/docs', 'health']) assert.notEqual((await api(path)).status, 401);
  assert.equal((await api('auth/session')).status, 404);
  assert.equal(speechCalls + textCalls, 0);
});

test('同源和 HTTPS 防护仍然生效', async () => {
  assert.equal((await api('health', '', undefined, { 'X-Debate-Request': '' })).status, 403);
  assert.equal((await api('health', '', undefined, { 'X-Forwarded-Proto': 'http' })).status, 403);
});

test('相同语音合并并缓存，不同音色隔离，失败会有限重试', async () => {
  const speak = (text, speakerId = 'a1') => api('tts', '', { text, speakerId, lang: 'zh-CN' });
  const both = await Promise.all([speak('你好'), speak('你好')]);
  for (const res of both) assert.equal(await res.text(), 'audio');
  assert.equal((await speak('你好')).status, 200);
  assert.equal(speechCalls, 1);
  assert.equal(downloads, 1);
  assert.equal((await speak('你好', 'a2')).status, 200);
  assert.equal((await speak('你好', 'a1')).status, 200);
  assert.equal((await speak('fail')).status, 502);
  assert.equal(speechCalls, 5);
  assert.equal((await speak('x'.repeat(501))).status, 400);
  assert.equal((await speak('last')).status, 200);
  assert.equal((await speak('over quota')).status, 429);
  assert.equal(speechCalls, 6);
});

test('开启知识库预留三次额度，流式与普通文本共用限额', async () => {
  const payload = { topic: '课堂', history: [], role: '1st', side: 'CON', candidates: ['teacher'] };
  const judge = await api('judge', '', { ...payload, kb: { enabled: true } });
  assert.equal(judge.status, 200);
  assert.equal(textCalls, 3);
  for (const route of ['debate/stream', 'judge/stream']) {
    const response = await api(route, '', payload);
    assert.match(await response.text(), /sample/);
  }
  const limited = await api('free-debate/choose-target', '', payload);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal(textCalls, 5);
  assert.equal((await api('judge', '', payload)).status, 429);
  assert.equal(textCalls, 5);
});

test('并发控制覆盖异步等待，OCR 限额独立', async () => {
  let finish;
  const job = runLimited('student', 'ocr', 1, () => new Promise(resolve => { finish = resolve; }));
  await assert.rejects(runLimited('student', 'ocr', 1, async () => {}), e => e instanceof QuotaExceeded && e.retry === 3);
  finish();
  await job;
  await assert.rejects(runLimited('student', 'ocr', 1, async () => {}), /今日/);
});

test('不提供应用账号登录接口', async () => {
  assert.equal((await api('auth/login', '', {})).status, 404);
});
