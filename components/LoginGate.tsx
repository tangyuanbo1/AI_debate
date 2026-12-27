import React, { useEffect, useState } from 'react';
import { apiFetch } from '../services/api';

type Props = { children: (username: string, logout: () => void) => React.ReactNode };

export function LoginGate({ children }: Props) {
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const english = (localStorage.getItem('lang') || navigator.language).startsWith('en');
  const t = (zh: string, en: string) => english ? en : zh;

  useEffect(() => {
    const controller = new AbortController();
    apiFetch('/api/auth/session', { signal: controller.signal })
      .then(async r => r.ok ? (await r.json()).username : '')
      .catch(() => '')
      .then(value => { if (!controller.signal.aborted) setName(value); });
    const expired = () => {
      setName('');
      setError(t('登录已过期，请重新登录', 'Session expired. Please sign in again.'));
    };
    const showNotice = (e: Event) => setNotice((e as CustomEvent<string>).detail);
    window.addEventListener('debate:expired', expired);
    window.addEventListener('debate:notice', showNotice);
    return () => {
      controller.abort();
      window.removeEventListener('debate:expired', expired);
      window.removeEventListener('debate:notice', showNotice);
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 7000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: String(form.get('username')).trim(), password: form.get('password') }),
      });
      if (r.ok) {
        setNotice('');
        setName((await r.json()).username);
      } else if (r.status === 429) {
        setError(t('尝试次数过多，请稍后再试', 'Too many attempts. Try again later.'));
      } else if (r.status === 401) {
        setError(t('账号或密码错误', 'Incorrect username or password.'));
      } else throw Error();
    } catch {
      setError(t('登录服务暂不可用，请稍后再试', 'Sign-in is unavailable. Try again later.'));
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      const r = await apiFetch('/api/auth/logout', { method: 'POST' });
      if (!r.ok) throw Error();
      setName('');
      setError('');
    } catch {
      setNotice(t('退出失败，请检查网络后再试', 'Could not sign out. Check your connection.'));
    }
  }

  if (name === null) return <div className="login-page grid min-h-screen place-items-center text-slate-300" role="status">{t('正在验证登录…', 'Checking session…')}</div>;
  if (name) return <>
    {children(name, logout)}
    {notice && <div role="alert" className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[100] w-max max-w-[92vw] rounded-xl bg-amber-100 text-amber-950 shadow-xl px-5 py-3 text-sm">{notice}</div>}
  </>;

  const field = 'mt-2 w-full rounded-xl bg-slate-950/60 border border-slate-600 px-4 py-3 text-base text-white outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-500/30';
  return <main className="login-page min-h-screen grid place-items-center p-5 text-slate-100">
    <section className="w-full max-w-md rounded-3xl border border-slate-700 bg-slate-800/85 shadow-2xl p-7 sm:p-10">
      <div className="flex items-center gap-3 mb-8 text-sm tracking-wide font-semibold text-blue-200">
        <span aria-hidden className="grid h-10 w-10 place-items-center rounded-xl bg-blue-600 text-white font-bold text-xl italic">C</span>
        EVOVA ClassMate
      </div>
      <h1 className="text-2xl font-bold">{t('登录 AI 辩论课堂', 'Sign in to Debate Arena')}</h1>
      <form onSubmit={login} className="mt-7 space-y-5">
        <label className="block text-sm font-medium text-slate-300">{t('账号', 'Username')}
          <input className={field} name="username" autoComplete="username" maxLength={40} required />
        </label>
        <label className="block text-sm font-medium text-slate-300">{t('密码', 'Password')}
          <input className={field} name="password" type="password" autoComplete="current-password" maxLength={128} required />
        </label>
        {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
        <button type="submit" disabled={busy} className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white rounded-xl py-3 font-semibold">
          {busy ? t('正在登录…', 'Signing in…') : t('登录', 'Sign in')}
        </button>
      </form>
      <p className="text-sm mt-6 text-slate-400">{t('请使用管理员分配的账号。', 'Use the account provided by your administrator.')}</p>
    </section>
  </main>;
}
