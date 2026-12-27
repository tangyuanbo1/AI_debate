export async function apiFetch(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set('X-Debate-Request', '1');
  const response = await fetch(path, { ...options, headers, credentials: 'same-origin', mode: 'same-origin' });
  if (!path.startsWith('/api/auth/')) {
    if (response.status === 401) window.dispatchEvent(new Event('debate:expired'));
    if (response.status === 429 || response.status === 413) {
      const body = await response.clone().json().catch(() => null);
      const fallback = path === '/api/tts' ? '，已切换到浏览器朗读' : '';
      window.dispatchEvent(new CustomEvent('debate:notice', {
        detail: (body?.error || '请求受限，请稍后重试') + fallback,
      }));
    }
  }
  return response;
}
