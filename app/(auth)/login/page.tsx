'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { signIn, useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Loader2, ArrowUpRight } from 'lucide-react';
import { Captcha } from '@/components/ui/captcha';
import { useSiteConfig } from '@/components/providers/site-config-provider';

export default function LoginPage() {
  const router = useRouter();
  const { data: session, status, update } = useSession();
  const siteConfig = useSiteConfig();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captchaId, setCaptchaId] = useState('');
  const [captchaCode, setCaptchaCode] = useState('');
  const [captchaKey, setCaptchaKey] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [loginSuccess, setLoginSuccess] = useState(false);
  const redirectingRef = useRef(false);

  // 已登录用户自动跳转
  useEffect(() => {
    if ((status === 'authenticated' && session) || loginSuccess) {
      if (redirectingRef.current) return;
      redirectingRef.current = true;
      router.replace('/create');
    }
  }, [status, session, loginSuccess, router]);

  const handleCaptchaChange = useCallback((id: string, code: string) => {
    setCaptchaId(id);
    setCaptchaCode(code);
  }, []);

  // 如果正在检查登录状态，显示加载中
  if (status === 'loading') {
    return (
      <div className="min-h-52 flex items-center justify-center">
        <div className="text-foreground/50">加载中...</div>
      </div>
    );
  }

  // 已登录则不渲染登录表单（等待跳转）
  if (status === 'authenticated') {
    return (
      <div className="min-h-52 flex items-center justify-center">
        <div className="text-foreground/50">正在跳转...</div>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || loginSuccess) return;
    setError('');

    // 验证码检查
    if (!captchaCode || captchaCode.length !== 4) {
      setError('请输入4位验证码');
      return;
    }

    setLoading(true);

    try {
      // 先验证验证码
      const captchaRes = await fetch('/api/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: captchaId, code: captchaCode }),
      });
      
      const captchaData = await captchaRes.json();
      if (!captchaData.success) {
        setError('验证码错误');
        handleCaptchaChange('', '');
        setCaptchaKey(k => k + 1);
        setLoading(false);
        return;
      }

      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
      });

      if (result?.error) {
        setError(result.error);
        handleCaptchaChange('', '');
        setCaptchaKey(k => k + 1);
      } else if (result?.ok) {
        // Refresh session to ensure it's established before redirect
        await update();
        setLoginSuccess(true);
      }
    } catch {
      setError('登录失败，请重试');
      setCaptchaKey(k => k + 1);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <header>
        <h1>欢迎回来</h1>
        <p className="app-muted mt-1">登录 {siteConfig.siteName}，继续创作</p>
      </header>
      <form onSubmit={handleSubmit}>
        <div className="space-y-1.5">
          <label htmlFor="login-email" className="app-label">邮箱</label>
          <input id="login-email" autoComplete="email"
            type="email"
            placeholder="your@email.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="app-field"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="login-password" className="app-label">密码</label>
          <input id="login-password" autoComplete="current-password"
            type="password"
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="app-field"
          />
        </div>

        <Captcha key={captchaKey} onCaptchaChange={handleCaptchaChange} />

        {error && (
          <div role="alert" className="p-3 bg-red-500/10 border border-red-500/30 rounded-lg">
            <p className="text-sm text-red-300">{error}</p>
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="app-primary app-submit"
        >
          {loading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              登录中...
            </>
          ) : (
            <>
              登录
              <ArrowUpRight className="w-4 h-4" />
            </>
          )}
        </button>
      </form>

      {siteConfig.registerEnabled && (
        <div className="text-center text-sm">
          <span className="text-muted-foreground">还没有账号？</span>{' '}
          <Link href="/register" className="font-medium text-foreground underline-offset-4 hover:underline">
            立即注册
          </Link>
        </div>
      )}
    </div>
  );
}
