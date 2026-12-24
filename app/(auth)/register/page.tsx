'use client';

import { useState, useCallback, useEffect } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Loader2, ArrowUpRight, Gift } from 'lucide-react';
import { Captcha } from '@/components/ui/captcha';
import { useSiteConfig } from '@/components/providers/site-config-provider';

export default function RegisterPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const siteConfig = useSiteConfig();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [captchaKey, setCaptchaKey] = useState(0);
  const [captchaId, setCaptchaId] = useState('');
  const [captchaCode, setCaptchaCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // defaultBalance now comes from siteConfig
  const defaultBalance = siteConfig.defaultBalance;

  // 已登录用户自动跳转
  useEffect(() => {
    if (status === 'authenticated' && session) {
      router.replace('/create');
    }
  }, [status, session, router]);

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

  // 已登录则不渲染注册表单（等待跳转）
  if (status === 'authenticated') {
    return (
      <div className="min-h-52 flex items-center justify-center">
        <div className="text-foreground/50">正在跳转...</div>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || !siteConfig.registerEnabled) return;
    setError('');

    if (password !== confirmPassword) {
      setError('两次密码输入不一致');
      return;
    }

    if (password.length < 6) {
      setError('密码至少需要 6 个字符');
      return;
    }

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
        setCaptchaKey(key => key + 1);
        handleCaptchaChange('', '');
        return;
      }

      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || '注册失败');
      }

      router.push('/login?registered=true');
    } catch (err) {
      setCaptchaKey(key => key + 1);
      handleCaptchaChange('', '');
      setError(err instanceof Error ? err.message : '注册失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  if (!siteConfig.registerEnabled) {
    return (
      <div className="space-y-5">
        <h1>暂未开放注册</h1>
        <p className="app-muted">已有账号可以直接登录。</p>
        <Link href="/login" className="app-primary app-submit">登录<ArrowUpRight /></Link>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header>
        <h1>创建账号</h1>
        {defaultBalance > 0 && (
          <p className="app-muted mt-2 flex items-center gap-2">
            <Gift size={15} />新用户赠送 {defaultBalance} 积分
          </p>
        )}
      </header>
      <form onSubmit={handleSubmit}>
        <div className="space-y-1.5">
          <label htmlFor="register-name" className="app-label">昵称</label>
          <input id="register-name" autoComplete="nickname"
            type="text"
            placeholder="您的昵称"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="app-field"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="register-email" className="app-label">邮箱</label>
          <input id="register-email" autoComplete="email"
            type="email"
            placeholder="your@email.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="app-field"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="register-password" className="app-label">密码</label>
          <input id="register-password" autoComplete="new-password"
            type="password"
            placeholder="至少 6 个字符"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="app-field"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="register-confirm" className="app-label">确认密码</label>
          <input id="register-confirm" autoComplete="new-password"
            type="password"
            placeholder="再次输入密码"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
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
              注册中...
            </>
          ) : (
            <>
              创建账号
              <ArrowUpRight className="w-4 h-4" />
            </>
          )}
        </button>
      </form>

      <div className="text-center text-sm">
        <span className="text-muted-foreground">已有账号？</span>{' '}
        <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
          立即登录
        </Link>
      </div>
    </div>
  );
}
