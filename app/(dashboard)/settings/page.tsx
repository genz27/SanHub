'use client';

import { useState, useEffect } from 'react';
import { useSession, signOut } from 'next-auth/react';
import { Shield, Coins, UserPlus, Copy, Ticket, Lock, Wallet, User, LogOut, Loader2 } from 'lucide-react';
import { toast } from '@/components/ui/toaster';
import { formatBalance } from '@/lib/utils';
import { useSiteConfig } from '@/components/providers/site-config-provider';

export default function SettingsPage() {
  const { data: session, update: updateSession } = useSession();
  const siteConfig = useSiteConfig();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);

  // Redemption code
  const [redeemCode, setRedeemCode] = useState('');
  const [redeemLoading, setRedeemLoading] = useState(false);

  // Invite code
  const [inviteCode, setInviteCode] = useState('');
  const [inviteLoading, setInviteLoading] = useState(false);
  const [myInviteCode, setMyInviteCode] = useState<string | null>(null);
  const [inviteCodeLoading, setInviteCodeLoading] = useState(false);

  useEffect(() => {
    if (!siteConfig.inviteEnabled) {
      setMyInviteCode(null);
      return;
    }

    loadMyInviteCode();
  }, [siteConfig.inviteEnabled]);

  const loadMyInviteCode = async () => {
    try {
      setInviteCodeLoading(true);
      const res = await fetch('/api/user/invite-code');
      if (res.ok) {
        const data = await res.json();
        setMyInviteCode(data.code || null);
      }
    } catch {
      // ignore
    } finally {
      setInviteCodeLoading(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword) {
      toast({ title: '请先填写当前密码', variant: 'destructive' });
      return;
    }
    if (!newPassword || !confirmPassword) {
      toast({ title: '请填写新密码', variant: 'destructive' });
      return;
    }
    if (newPassword !== confirmPassword) {
      toast({ title: '两次密码不一致', variant: 'destructive' });
      return;
    }
    if (newPassword.length < 6) {
      toast({ title: '密码至少 6 个字符', variant: 'destructive' });
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/user/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      toast({ title: '密码修改成功' });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      toast({
        title: '修改失败',
        description: err instanceof Error ? err.message : '未知错误',
        variant: 'destructive'
      });
    } finally {
      setLoading(false);
    }
  };

  const handleRedeemCode = async () => {
    if (!redeemCode.trim()) {
      toast({ title: '请输入兑换码', variant: 'destructive' });
      return;
    }

    setRedeemLoading(true);
    try {
      const res = await fetch('/api/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: redeemCode.trim() }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      toast({ title: '兑换成功', description: `获得 ${formatBalance(data.points)} 积分` });
      setRedeemCode('');
      updateSession();
    } catch (err) {
      toast({
        title: '兑换失败',
        description: err instanceof Error ? err.message : '未知错误',
        variant: 'destructive'
      });
    } finally {
      setRedeemLoading(false);
    }
  };

  const handleUseInviteCode = async () => {
    if (!inviteCode.trim()) {
      toast({ title: '请输入邀请码', variant: 'destructive' });
      return;
    }

    setInviteLoading(true);
    try {
      const res = await fetch('/api/invite/use', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: inviteCode.trim() }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      toast({
        title: '使用成功',
        description:
          data.message ||
          (data.bonusPoints
            ? `获得 ${formatBalance(data.bonusPoints)} 积分`
            : '邀请码已绑定'),
      });
      setInviteCode('');
      updateSession();
    } catch (err) {
      toast({
        title: '使用失败',
        description: err instanceof Error ? err.message : '未知错误',
        variant: 'destructive'
      });
    } finally {
      setInviteLoading(false);
    }
  };

  const copyInviteCode = async () => {
    if (myInviteCode) {
      try {
        await navigator.clipboard.writeText(myInviteCode);
        toast({ title: '已复制邀请码' });
      } catch {
        toast({ title: '请手动复制邀请码', variant: 'destructive' });
      }
    }
  };

  if (!session?.user) {
    return null;
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5 pt-2">
      <div className="app-heading"><h1>账号设置</h1><em>Account</em></div>
      <div className="app-panel flex flex-wrap items-center gap-5 p-5 sm:p-7">
        <div className="flex min-w-0 flex-1 basis-56 items-center gap-4">
          <div className="app-avatar"><User size={18} /></div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-all font-medium">{session.user.name || session.user.email}</span>
              <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                {session.user.role === 'admin' ? '管理员' : session.user.role === 'moderator' ? '小管理员' : '普通用户'}
              </span>
            </div>
            <p className="app-muted break-all">{session.user.email}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-lg tabular-nums">
          <Coins size={18} />{formatBalance(session.user.balance)}<span className="app-muted">积分</span>
        </div>
        <button type="button" className="app-secondary" onClick={() => signOut({ callbackUrl: '/login' })}>
          <LogOut size={15} />退出登录
        </button>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <div className="app-panel space-y-4 p-5 sm:p-7">
          <div className="flex items-center gap-3">
            <Shield className="w-5 h-5 text-foreground" />
            <div>
              <h2 className="text-lg font-medium text-foreground">账号安全</h2>
              <p className="text-sm text-muted-foreground">更新您的登录密码</p>
            </div>
          </div>

          <form className="space-y-5 pt-2" onSubmit={event => { event.preventDefault(); void handleChangePassword(); }}>
            <div className="space-y-2">
              <label htmlFor="currentPassword" className="app-label">当前密码</label>
              <input
                type="password"
                id="currentPassword" autoComplete="current-password" value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="输入当前密码"
                className="app-field"
              />
            </div>
            <div className="space-y-2">
              <label htmlFor="newPassword" className="app-label">新密码</label>
              <input
                type="password"
                id="newPassword" autoComplete="new-password" value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="至少 6 个字符"
                className="app-field"
              />
            </div>
            <div className="space-y-2">
              <label htmlFor="confirmPassword" className="app-label">确认新密码</label>
              <input
                type="password"
                id="confirmPassword" autoComplete="new-password" value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入新密码"
                className="app-field"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="app-primary"
            >
              {loading ? (
                <><Loader2 className="w-4 h-4 animate-spin" /> 保存中...</>
              ) : (
                <><Lock className="w-4 h-4" /> 保存密码</>
              )}
            </button>
          </form>
        </div>

        <div className="app-panel space-y-4 p-5 sm:p-7">
          <div className="flex items-center gap-3">
            <Wallet className="w-5 h-5 text-foreground" />
            <div>
              <h2 className="text-lg font-medium text-foreground">积分与兑换</h2>
              <p className="text-sm text-muted-foreground">使用兑换码获取积分和管理邀请</p>
            </div>
          </div>

          {/* Redeem Code */}
          <div className="space-y-2 pt-2">
            <label htmlFor="redeemCode" className="app-label">兑换码</label>
            <div className="flex gap-3">
              <input
                type="text"
                id="redeemCode" autoComplete="off" value={redeemCode}
                onChange={(e) => setRedeemCode(e.target.value.toUpperCase())}
                placeholder="输入兑换码"
                className="app-field"
              />
              <button
                onClick={handleRedeemCode}
                disabled={redeemLoading}
                className="app-primary"
              >
                {redeemLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Ticket className="w-4 h-4" />}
                兑换
              </button>
            </div>
          </div>

          {/* Invite Code */}
          {siteConfig.inviteEnabled && (
            <div className="border-t border-border/70 pt-4 space-y-4">
              <div className="space-y-2">
                <label className="app-label">我的邀请码</label>
                <div className="flex gap-3">
                  <div className="flex-1 px-4 py-3 bg-card/60 border border-border/70 rounded-xl text-foreground font-mono tracking-wider flex items-center">
                    {inviteCodeLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                    ) : myInviteCode ? (
                      myInviteCode
                    ) : (
                      <span className="text-muted-foreground">暂无邀请码</span>
                    )}
                  </div>
                  {myInviteCode && (
                    <button
                      aria-label="复制邀请码" onClick={copyInviteCode}
                      className="flex items-center gap-2 px-4 py-3 bg-card/60 border border-border/70 text-foreground/60 rounded-xl hover:bg-card/80 hover:text-foreground transition-colors"
                    >
                      <Copy className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {siteConfig.inviteRewardEnabled
                    ? `分享给好友后，双方将分别获得 ${formatBalance(siteConfig.inviterBonusPoints)} / ${formatBalance(siteConfig.inviteeBonusPoints)} 积分`
                    : '分享邀请码可建立邀请关系，但不会发放积分奖励'}
                </p>
              </div>

              <div className="space-y-2">
                <label htmlFor="inviteCode" className="app-label">使用邀请码</label>
                <div className="flex gap-3">
                  <input
                    type="text"
                    id="inviteCode" autoComplete="off" value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                    placeholder="输入他人的邀请码"
                    className="app-field"
                  />
                  <button
                    onClick={handleUseInviteCode}
                    disabled={inviteLoading}
                    className="app-primary"
                  >
                    {inviteLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
                    使用
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
