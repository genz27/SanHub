'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useSession } from 'next-auth/react';
import { Loader2, ScanText } from 'lucide-react';
import { CustomSelect } from '@/components/ui/select-custom';
import { toast } from '@/components/ui/toaster';
import { extractionRate } from '@/lib/extract-prompt';
import {
  isProtocol, languageModel, languageProtocols, parseLanguageEndpoint, type SafeLanguageChannel,
} from '@/lib/language-channel';

const path = '/api/admin/language-channels';
const empty: SafeLanguageChannel = { protocol: 'responses', baseUrl: '', enabled: false, hasApiKey: false };
const options = Object.entries(languageProtocols).map(([value, { label }]) => ({ value, label }));
const input = 'mt-2 w-full rounded-xl border bg-background/60 px-3 py-2.5 text-sm outline-none focus:border-foreground/60';

export default function LanguageChannelsPage() {
  const admin = useSession().data?.user.role === 'admin';
  const [form, setForm] = useState(empty);
  const [key, setKey] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    fetch(path, { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const data = (await response.json()).data;
      if (controller.signal.aborted) return;
      setForm(data || empty);
      setReady(true);
    }).catch(() => {
      if (!controller.signal.aborted) setError('渠道加载失败，请刷新页面');
    });
    return () => controller.abort();
  }, [admin]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setError('');
    setSaving(true);
    try {
      const { protocol, baseUrl, enabled } = form;
      const res = await fetch(path, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ protocol, baseUrl, enabled, apiKey: key.trim() }),
      });
      const result = await res.json();
      if (!res.ok) return setError(result.error || '保存失败');
      setForm(result.data);
      setKey('');
      toast({ title: result.data.enabled ? '已启用提示词反推' : '已保存渠道，反推已关闭' });
    } catch {
      setError('无法确认保存结果，请刷新后核对');
    } finally {
      setSaving(false);
    }
  }

  if (!admin) return <p className="text-sm text-muted-foreground">仅管理员可配置语言模型渠道</p>;
  let endpoint = '';
  try { endpoint = parseLanguageEndpoint(form.baseUrl, form.protocol).endpoint; } catch { /* Incomplete input */ }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">语言模型渠道</h1>
        <p className="text-sm text-muted-foreground">用于图片和视频提示词反推。用户免费，每个账号每分钟最多 {extractionRate} 次。</p>
      </header>
      <form className="surface rounded-2xl border p-5 sm:p-7" onSubmit={save}>
        <fieldset disabled={!ready || saving} className="min-w-0 space-y-5 disabled:opacity-60">
          <div className="flex items-center justify-between gap-3 border-b pb-4">
            <h2 className="flex items-center gap-2 font-medium"><ScanText className="h-4 w-4" />提示词反推</h2>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-white" checked={form.enabled}
                onChange={e => setForm({ ...form, enabled: e.target.checked })} />启用
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <div className="space-y-2 text-sm">
              <span>接口格式</span>
              <CustomSelect label="接口格式" value={form.protocol} options={options}
                onValueChange={protocol => {
                  if (isProtocol(protocol)) setForm({ ...form, protocol });
                }} />
            </div>
            <label className="block text-sm">模型<input className={input} readOnly value={languageModel} /></label>
          </div>
          <label className="block text-sm">API 地址
            <input required type="url" value={form.baseUrl} maxLength={500} className={input} autoComplete="off"
              placeholder="https://api.example.com/v1" onChange={e => setForm({ ...form, baseUrl: e.target.value })} />
            <span className="mt-2 block break-all font-mono text-xs text-muted-foreground">
              {endpoint || (form.baseUrl ? '请检查地址与协议是否匹配' : 'POST /v1' + languageProtocols[form.protocol].path)}
            </span>
          </label>
          {endpoint.startsWith('http:') && <p className="text-xs text-amber-300">HTTP 会明文传输密钥和图像，建议改用 HTTPS。</p>}
          <label className="block text-sm">API Key
            <input required={!form.hasApiKey} type="password" autoComplete="new-password" maxLength={500} value={key}
              className={input} onChange={e => setKey(e.target.value)}
              placeholder={form.hasApiKey ? '已配置，留空保留原密钥。更换地址需重新填写' : '填写渠道密钥'} />
          </label>
          <p className="text-xs leading-5 text-muted-foreground">请确认上游支持 auto 和多图识别。视频仅提交采样画面。保存不会调用上游，实际反推可能产生上游费用。</p>
          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
          <button type="submit" disabled={!endpoint} className="inline-flex items-center gap-2 rounded-xl bg-foreground px-5 py-2.5 text-sm font-medium text-background disabled:opacity-50">
            {saving && <Loader2 className="size-4 animate-spin" />}保存渠道
          </button>
        </fieldset>
      </form>
    </div>
  );
}
