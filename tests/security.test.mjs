import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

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
const { saveAccount } = await import('../server/dist/password.js');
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
async function login(username) {
  const password = randomBytes(18).toString('hex');
  await saveAccount(username, password);
  const result = await api('auth/login', '', { username, password });
  assert.equal(result.status, 200);
  const setCookie = result.headers.get('set-cookie');
  for (const flag of ['__Host-debate=', 'HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(setCookie.includes(flag));
  return setCookie.split(';')[0];
}

test('所有业务请求在模型与上传处理前验证登录', async () => {
  for (const path of ['debate/stream', 'judge', 'judge/stream', 'tts', 'free-debate/choose-target', 'kb/upload', 'kb/docs/123/ocr/start']) {
    assert.equal((await api(path, '', {})).status, 401);
  }
  for (const path of ['debates', 'kb/docs', 'health']) assert.equal((await api(path)).status, 401);
  assert.equal(speechCalls + textCalls, 0);
});

test('登录、会话、同源校验、退出和重置', async () => {
  const cookie = await login('teacher');
  const status = await api('auth/session', cookie);
  assert.deepEqual(await status.json(), { username: 'teacher' });
  assert.equal((await api('health', cookie, undefined, { 'X-Debate-Request': '' })).status, 403);
  assert.equal((await api('health', cookie, undefined, { 'X-Forwarded-Proto': 'http' })).status, 403);
  assert.equal((await api('auth/logout', cookie, {})).status, 204);
  assert.equal((await api('auth/session', cookie)).status, 401);
  const second = await login('second');
  await saveAccount('second', randomBytes(20).toString('hex'), true);
  assert.equal((await api('auth/session', second)).status, 401);
});

test('相同语音合并并缓存，不同音色或不同账号隔离，失败会有限重试', async () => {
  const a = await login('voice');
  const b = await login('other');
  const speak = (text, speakerId = 'a1', cookie = a) => api('tts', cookie, { text, speakerId, lang: 'zh-CN' });
  const both = await Promise.all([speak('你好'), speak('你好')]);
  for (const res of both) assert.equal(await res.text(), 'audio');
  assert.equal((await speak('你好')).status, 200);
  assert.equal(speechCalls, 1);
  assert.equal(downloads, 1);
  assert.equal((await speak('你好', 'a2')).status, 200);
  assert.equal((await speak('你好', 'a1', b)).status, 200);
  assert.equal((await speak('fail')).status, 502);
  assert.equal(speechCalls, 6);
  assert.equal((await speak('x'.repeat(501))).status, 400);
  assert.equal((await speak('last')).status, 200);
  assert.equal((await speak('over quota')).status, 429);
  assert.equal(speechCalls, 7);
});

test('开启知识库预留三次额度，流式与普通文本共用限额，全站额度跨账号生效', async () => {
  const a = await login('author');
  const b = await login('writer');
  const c = await login('reader');
  const payload = { topic: '课堂', history: [], role: '1st', side: 'CON', candidates: ['teacher'] };
  const judge = await api('judge', a, { ...payload, kb: { enabled: true } });
  assert.equal(judge.status, 200);
  assert.equal(textCalls, 3);
  for (const route of ['debate/stream', 'judge/stream']) {
    const response = await api(route, a, payload);
    assert.match(await response.text(), /sample/);
  }
  const limited = await api('free-debate/choose-target', a, payload);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal(textCalls, 5);
  assert.equal((await api('free-debate/choose-target', b, payload)).status, 200);
  assert.equal((await api('judge', c, payload)).status, 200);
  assert.equal((await api('judge', b, payload)).status, 429);
  assert.equal(textCalls, 7);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import {runLimited,QuotaExceeded} from './server/dist/limits.js'; try {await runLimited('reader','text',1,async()=>{});process.exitCode=1} catch(e){if(!(e instanceof QuotaExceeded)) throw e}"],
    { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('并发控制覆盖异步等待，OCR 限额独立', async () => {
  let finish;
  const job = runLimited('student', 'ocr', 1, () => new Promise(resolve => { finish = resolve; }));
  await assert.rejects(runLimited('student', 'ocr', 1, async () => {}), e => e instanceof QuotaExceeded && e.retry === 3);
  finish();
  await job;
  await assert.rejects(runLimited('student', 'ocr', 1, async () => {}), /今日/);
});

test('登录频率限制', async () => {
  for (let i = 0; i < 8; i++) {
    assert.equal((await api('auth/login', '', {})).status, 401);
  }
  assert.equal((await api('auth/login', '', {})).status, 429);
});
