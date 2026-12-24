'use client';

import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Coins,
  Database,
  Globe,
  LayoutGrid,
  Loader2,
  Save,
  Shield,
  Zap,
} from 'lucide-react';
import type { SystemConfig } from '@/types';
import { StorageSettings } from '@/components/admin/storage-settings';
import { toast } from '@/components/ui/toaster';
import { useSiteConfigRefresh } from '@/components/providers/site-config-provider';
import { findBlockedWords } from '@/lib/prompt-blocklist-core';

function Card({
  icon: Icon,
  title,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="app-panel overflow-hidden">
      <div className="flex items-center gap-3 border-b border-border/70 p-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-card/80">
          <Icon className="h-4 w-4 text-foreground/70" />
        </div>
        <h2 className="font-medium text-foreground">{title}</h2>
      </div>
      <div className="space-y-4 p-4">{children}</div>
    </div>
  );
}

function Switch({
  checked,
  onClick,
}: {
  checked: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      onClick={onClick}
      className={`relative h-6 w-12 rounded-full transition-colors ${
        checked ? 'bg-white/50' : 'bg-white/10'
      }`}
    >
      <span
        className={`absolute top-1 h-4 w-4 rounded-full bg-foreground transition-transform ${
          checked ? 'left-7' : 'left-1'
        }`}
      />
    </button>
  );
}

const SITE_TABS = [
  { id: 'general', label: '基本信息' },
  { id: 'features', label: '功能' },
  { id: 'storage', label: '存储桶' },
  { id: 'moderation', label: '内容审核' },
  { id: 'runtime', label: '运行参数' },
] as const;

type SiteTab = (typeof SITE_TABS)[number]['id'];

const EDITABLE_FIELDS = [
  'siteConfig', 'rateLimit', 'promptProcessing', 'registerEnabled', 'defaultBalance',
  'inviteSettings', 'imageStorage',
] as const;
type SiteSettings = Pick<SystemConfig, (typeof EDITABLE_FIELDS)[number]>;

function parseSiteTab(value: string | null): SiteTab {
  return SITE_TABS.some((tab) => tab.id === value) ? (value as SiteTab) : 'general';
}

export default function SiteConfigPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-foreground/30" />
        </div>
      }
    >
      <SiteConfigPageInner />
    </Suspense>
  );
}

function SiteConfigPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = parseSiteTab(searchParams.get('tab'));
  const [config, setConfig] = useState<SiteSettings | null>(null);
  const [saved, setSaved] = useState<SiteSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [blocklistTestInput, setBlocklistTestInput] = useState('');
  const refreshSiteConfig = useSiteConfigRefresh();

  useEffect(() => {
    void loadConfig();
  }, []);

  async function loadConfig() {
    try {
      const settingsRes = await fetch('/api/admin/settings', { cache: 'no-store' });
      if (settingsRes.ok) {
        const data = await settingsRes.json();
        setConfig(data.data);
        setSaved(data.data);
      }
    } catch {
      setConfig(null);
    } finally {
      setLoading(false);
    }
  }

  async function saveConfig() {
    if (!config || !saved || saving) return;
    const changed = EDITABLE_FIELDS.filter((key) => config[key] !== saved[key]);
    if (!changed.length) return;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(changed.map((key) => [key, config[key]]))),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.data) throw new Error(data.error || '保存失败');
      setConfig(data.data);
      setSaved(data.data);
      await refreshSiteConfig();
      toast({ title: '配置已保存' });
    } catch (error) {
      toast({
        title: '保存失败',
        description: error instanceof Error ? error.message : '未知错误',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  }

  function patch(updater: (prev: SiteSettings) => SiteSettings) {
    if (saving) return;
    setConfig((prev) => (prev ? updater(prev) : prev));
  }

  const blocklistMatches = config?.promptProcessing.blocklistEnabled
    ? findBlockedWords(blocklistTestInput, config.promptProcessing.blocklistWords)
    : [];

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-foreground/30" />
      </div>
    );
  }

  if (!config) {
    return <button className="app-secondary" onClick={() => void loadConfig()}>加载配置失败，点击重试</button>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="app-heading"><h1>网站配置</h1><em>Settings</em></div>
          <p className="mt-1 text-sm text-foreground/50">后台统一管理全局站点与上传配置。</p>
        </div>
        <button
          type="button"
          onClick={saveConfig}
          disabled={saving || !EDITABLE_FIELDS.some((key) => config[key] !== saved?.[key])}
          className="app-primary"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          保存
        </button>
      </div>

      <div className="flex w-fit flex-wrap gap-1 rounded-2xl border bg-card p-1">
        {SITE_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              const params = new URLSearchParams(searchParams.toString());
              params.set('tab', item.id);
              router.replace(`/admin/site?${params.toString()}`, { scroll: false });
            }}
            className={`rounded-xl px-3 py-2 text-sm transition-colors ${
              tab === item.id
                ? 'bg-foreground text-background'
                : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'general' && (
      <Card icon={Globe} title="基本信息">
        <div className="grid gap-4 sm:grid-cols-2">
          <input
            value={config.siteConfig.siteName}
            onChange={(event) =>
              patch((prev) => ({
                ...prev,
                siteConfig: { ...prev.siteConfig, siteName: event.target.value },
              }))
            }
            placeholder="网站名称"
            className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
          />
          <input
            value={config.siteConfig.siteTagline}
            onChange={(event) =>
              patch((prev) => ({
                ...prev,
                siteConfig: { ...prev.siteConfig, siteTagline: event.target.value },
              }))
            }
            placeholder="英文标语"
            className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
          />
          <input
            value={config.siteConfig.contactEmail}
            onChange={(event) =>
              patch((prev) => ({
                ...prev,
                siteConfig: { ...prev.siteConfig, contactEmail: event.target.value },
              }))
            }
            placeholder="联系邮箱"
            className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
          />
          <input
            value={config.siteConfig.copyright}
            onChange={(event) =>
              patch((prev) => ({
                ...prev,
                siteConfig: { ...prev.siteConfig, copyright: event.target.value },
              }))
            }
            placeholder="版权信息"
            className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
          />
        </div>
        <input
          value={config.siteConfig.siteDescription}
          onChange={(event) =>
            patch((prev) => ({
              ...prev,
              siteConfig: { ...prev.siteConfig, siteDescription: event.target.value },
            }))
          }
          placeholder="中文描述"
          className="w-full rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
        />
        <textarea
          value={config.siteConfig.siteSubDescription}
          onChange={(event) =>
            patch((prev) => ({
              ...prev,
              siteConfig: { ...prev.siteConfig, siteSubDescription: event.target.value },
            }))
          }
          rows={3}
          placeholder="中文副描述"
          className="w-full resize-none rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
        />
        <input
          value={config.siteConfig.poweredBy}
          onChange={(event) =>
            patch((prev) => ({
              ...prev,
              siteConfig: { ...prev.siteConfig, poweredBy: event.target.value },
            }))
          }
          placeholder="技术支持信息"
          className="w-full rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
        />
      </Card>
      )}

      {tab === 'features' && (
      <Card icon={LayoutGrid} title="邀请码">
        <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/50 p-4">
          <div>
            <p className="text-sm text-foreground">启用邀请码</p>
            <p className="mt-1 text-xs text-foreground/30">关闭后用户页不再显示邀请码入口。</p>
          </div>
          <Switch
            checked={config.inviteSettings.enabled}
            onClick={() =>
              patch((prev) => ({
                ...prev,
                inviteSettings: {
                  ...prev.inviteSettings,
                  enabled: !prev.inviteSettings.enabled,
                },
              }))
            }
          />
        </div>

        <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/50 p-4">
          <div>
            <p className="text-sm text-foreground">邀请奖励</p>
            <p className="mt-1 text-xs text-foreground/30">关闭后仍绑定邀请关系，但不发积分。</p>
          </div>
          <Switch
            checked={config.inviteSettings.rewardEnabled}
            onClick={() =>
              patch((prev) => ({
                ...prev,
                inviteSettings: {
                  ...prev.inviteSettings,
                  rewardEnabled: !prev.inviteSettings.rewardEnabled,
                },
              }))
            }
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/60 p-3">
            <p className="text-sm text-foreground/75">被邀请人奖励</p>
            <div className="flex w-40 max-w-full items-center gap-2 rounded-lg border px-2.5 py-2 focus-within:border-white/40">
              <Coins className="h-4 w-4 shrink-0 text-amber-400" />
              <input
                type="number"
                min="0"
                value={config.inviteSettings.inviteeBonusPoints}
                disabled={!config.inviteSettings.rewardEnabled}
                onChange={(event) =>
                  patch((prev) => ({
                    ...prev,
                    inviteSettings: {
                      ...prev.inviteSettings,
                      inviteeBonusPoints: Math.max(0, Number(event.target.value) || 0),
                    },
                  }))
                }
                className="min-w-0 flex-1 bg-transparent text-sm tabular-nums text-foreground focus:outline-none disabled:opacity-50"
              />
              <span className="shrink-0 whitespace-nowrap text-sm text-foreground/50">积分</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/60 p-3">
            <p className="text-sm text-foreground/75">邀请人奖励</p>
            <div className="flex w-40 max-w-full items-center gap-2 rounded-lg border px-2.5 py-2 focus-within:border-white/40">
              <Coins className="h-4 w-4 shrink-0 text-amber-400" />
              <input
                type="number"
                min="0"
                value={config.inviteSettings.inviterBonusPoints}
                disabled={!config.inviteSettings.rewardEnabled}
                onChange={(event) =>
                  patch((prev) => ({
                    ...prev,
                    inviteSettings: {
                      ...prev.inviteSettings,
                      inviterBonusPoints: Math.max(0, Number(event.target.value) || 0),
                    },
                  }))
                }
                className="min-w-0 flex-1 bg-transparent text-sm tabular-nums text-foreground focus:outline-none disabled:opacity-50"
              />
              <span className="shrink-0 whitespace-nowrap text-sm text-foreground/50">积分</span>
            </div>
          </div>
        </div>
      </Card>
      )}

      {tab === 'storage' && (
        <Card icon={Database} title="存储桶">
          <StorageSettings
            value={config.imageStorage}
            disabled={saving}
            onChange={(imageStorage) => patch((prev) => ({ ...prev, imageStorage }))}
          />
        </Card>
      )}

      {tab === 'moderation' && (
      <Card icon={Shield} title="提示词黑名单">
        <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/50 p-4">
          <div>
            <p className="text-sm text-foreground">启用黑名单</p>
            <p className="mt-1 text-xs text-foreground/30">命中规则后直接拦截。</p>
          </div>
          <Switch
            checked={config.promptProcessing.blocklistEnabled}
            onClick={() =>
              patch((prev) => ({
                ...prev,
                promptProcessing: {
                  ...prev.promptProcessing,
                  blocklistEnabled: !prev.promptProcessing.blocklistEnabled,
                },
              }))
            }
          />
        </div>
        <textarea
          value={config.promptProcessing.blocklistWords}
          onChange={(event) =>
            patch((prev) => ({
              ...prev,
              promptProcessing: { ...prev.promptProcessing, blocklistWords: event.target.value },
            }))
          }
          rows={5}
          placeholder="黑名单规则，每行一条"
          className="w-full resize-none rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
        />
        <textarea
          value={blocklistTestInput}
          onChange={(event) => setBlocklistTestInput(event.target.value)}
          rows={3}
          placeholder="黑名单测试器"
          className="w-full resize-none rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
        />
        <p className={`text-xs ${blocklistMatches.length > 0 ? 'text-red-400' : 'text-foreground/40'}`}>
          {config.promptProcessing.blocklistEnabled
            ? blocklistMatches.length > 0
              ? `命中规则：${blocklistMatches.join('，')}`
              : '未命中任何规则'
            : '黑名单当前未启用'}
        </p>
      </Card>
      )}

      {tab === 'runtime' && (
      <Card icon={Zap} title="运行参数">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <label className="text-sm text-foreground/50">图片请求上限 / 窗口秒数</label>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                min="1"
                value={config.rateLimit.imageMaxRequests}
                onChange={(event) =>
                  patch((prev) => ({
                    ...prev,
                    rateLimit: {
                      ...prev.rateLimit,
                      imageMaxRequests: Math.max(1, Number(event.target.value) || 1),
                    },
                  }))
                }
                className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
              />
              <input
                type="number"
                min="1"
                value={config.rateLimit.imageWindowSeconds}
                onChange={(event) =>
                  patch((prev) => ({
                    ...prev,
                    rateLimit: {
                      ...prev.rateLimit,
                      imageWindowSeconds: Math.max(1, Number(event.target.value) || 1),
                    },
                  }))
                }
                className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
              />
            </div>
          </div>
          <div className="space-y-2">
            <label className="text-sm text-foreground/50">视频请求上限 / 窗口秒数</label>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                min="1"
                value={config.rateLimit.videoMaxRequests}
                onChange={(event) =>
                  patch((prev) => ({
                    ...prev,
                    rateLimit: {
                      ...prev.rateLimit,
                      videoMaxRequests: Math.max(1, Number(event.target.value) || 1),
                    },
                  }))
                }
                className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
              />
              <input
                type="number"
                min="1"
                value={config.rateLimit.videoWindowSeconds}
                onChange={(event) =>
                  patch((prev) => ({
                    ...prev,
                    rateLimit: {
                      ...prev.rateLimit,
                      videoWindowSeconds: Math.max(1, Number(event.target.value) || 1),
                    },
                  }))
                }
                className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-foreground focus:outline-none"
              />
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/50 p-4">
          <div>
            <p className="text-sm text-foreground">开放注册</p>
            <p className="mt-1 text-xs text-foreground/30">控制新用户是否可以注册。</p>
          </div>
          <Switch
            checked={config.registerEnabled}
            onClick={() =>
              patch((prev) => ({
                ...prev,
                registerEnabled: !prev.registerEnabled,
              }))
            }
          />
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-card/60 px-4 py-3">
          <Coins className="h-4 w-4 text-white" />
          <input
            type="number"
            min="0"
            value={config.defaultBalance}
            onChange={(event) =>
              patch((prev) => ({
                ...prev,
                defaultBalance: Math.max(0, Number(event.target.value) || 0),
              }))
            }
            className="w-full bg-transparent text-foreground focus:outline-none"
          />
          <span className="text-sm text-foreground/50">注册送积分</span>
        </div>
      </Card>
      )}
    </div>
  );
}
