'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { readApiJson } from '@/lib/client-network';
import { Plus, RefreshCw, Settings2 } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { CustomSelect } from '@/components/ui/select-custom';
import { toast } from '@/components/ui/toaster';
import {
  apiBase, imageDefaults, matchesMeaiccProtocol, modelKind, providers, supportsProvider, videoDefaults, type MediaKind,
} from '@/lib/media-providers';
import type { ImageModel, VideoModel } from '@/types';
import { meaiccDescription, meaiccModels } from '@/lib/meaicc-models';

type Channel = {
  id: string; type: string; name: string; baseUrl: string; hasApiKey: boolean; enabled: boolean;
  upscale2k?: boolean; upscale4k?: boolean; hasUpscaleKey?: boolean;
};
type Model = (ImageModel | VideoModel) & { hasApiKey: boolean };
type Save = (url: string, method: string, body?: object) => void;
const input = 'app-field mt-1.5';
const action = 'app-secondary !min-h-9 !px-3 !text-xs';
const primary = 'app-primary';

function report(error: unknown) {
  toast({ title: error instanceof Error ? error.message : '请求失败', variant: 'destructive' });
}

async function request<T>(url: string, method = 'GET', body?: object): Promise<T> {
  if (method === 'GET') return (await readApiJson<{ data: T }>(url)).data;
  const response = await fetch(url, {
    method, cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data.data;
}

function Credentials({ record, provider, override = false }: {
  record?: { baseUrl?: string; hasApiKey: boolean }; provider: string; override?: boolean;
}) {
  const [clear, setClear] = useState(false);
  const cloud = provider === 'vertex';
  return <>
    <label className="block">API Base URL
      <input className={input} type="url" name="baseUrl" required={!override}
        defaultValue={record?.baseUrl || (override ? '' : providers[provider].baseUrl)}
        placeholder={override ? '留空使用渠道地址' : 'https://api.example.com'} />
    </label>
    {provider === 'minimax' && !override && <p className="text-xs leading-5 text-muted-foreground">
      使用 H3 V2 原生协议。可填写自定义服务地址，系统会自动补全 /v2。
    </p>}
    {provider === 'meaicc' && !override && <p className="text-xs leading-5 text-muted-foreground">
      Meaicc 视频接口自动补全 /v1，支持 Seedance、HappyWan、Kling、Magi 和 Muse。参考素材需要默认 R2 / S3 桶支持 HTTPS 签名读取。
    </p>}
    {cloud && <p className="text-xs leading-5 text-muted-foreground">
      替换 PROJECT_ID。Nano Banana 3 使用 global，Veo 使用支持该模型的区域与对应域名。
    </p>}
    <label className="block">{cloud ? 'Google Cloud Access Token' : 'API Key'}
      <input className={input} type="password" name="apiKey" autoComplete="new-password" disabled={clear}
        required={!override && !record?.hasApiKey}
        placeholder={record?.hasApiKey ? '已配置，留空保留原值' : override ? '留空使用渠道密钥' : '多个密钥用英文逗号分隔'} />
    </label>
    {override && record?.hasApiKey && <label className="flex items-center gap-2">
      <input type="checkbox" name="clear" checked={clear} onChange={e => setClear(e.target.checked)} />
      移除模型专用密钥，使用渠道密钥
    </label>}
  </>;
}

function endpointFields(form: FormData, type: string) {
  const baseUrl = String(form.get('baseUrl') || '').trim();
  if (baseUrl) apiBase(type, baseUrl);
  const apiKey = String(form.get('apiKey') || '').trim();
  return { baseUrl, apiKey: form.has('clear') ? '' : apiKey || undefined };
}

function Actions({ existing, remove, busy }: { existing?: string; remove: () => void; busy: boolean }) {
  return <div className="flex items-center justify-between gap-3 pt-2">
    <label className="flex items-center gap-2"><input type="checkbox" name="enabled" defaultChecked={existing !== 'off'} />启用</label>
    {existing && <button className="ml-auto text-xs text-red-400" type="button" disabled={busy} onClick={remove}>删除</button>}
    <button className={primary} disabled={busy}>{busy ? '正在保存…' : '保存'}</button>
  </div>;
}

function UpscaleFields({ channel }: { channel?: Channel }) {
  const [two, setTwo] = useState(!!channel?.upscale2k);
  const [four, setFour] = useState(!!channel?.upscale4k);
  const [clear, setClear] = useState(false);
  return <fieldset className="space-y-3 rounded-xl border border-border/70 p-4">
    <legend className="px-1 font-medium">自动超分</legend>
    <div className="flex items-center gap-5">
      <label className="flex items-center gap-2">
        <input type="checkbox" name="upscale2k" disabled={clear} checked={two} onChange={e => setTwo(e.target.checked)} />2K
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" name="upscale4k" disabled={clear} checked={four} onChange={e => setFour(e.target.checked)} />4K
      </label>
      <span className="ml-auto text-xs text-muted-foreground">PNG</span>
    </div>
    <p className="text-xs leading-5 text-muted-foreground">仅补充 1K 模型的尺寸选项。选择高清时将生成图交给 Runware 处理，按实际用量付费。</p>
    <label className="block">Runware API Key
      <input className={input} name="upscaleApiKey" type="password" autoComplete="new-password" disabled={clear}
        required={(two || four) && !channel?.hasUpscaleKey} maxLength={131}
        placeholder={channel?.hasUpscaleKey ? '已配置，留空保留原值' : 'rw_…'} />
    </label>
    {channel?.hasUpscaleKey && <label className="flex items-center gap-2 text-xs">
      <input type="checkbox" name="clearUpscaleKey" checked={clear}
        onChange={e => setClear(e.target.checked)} />清除超分密钥并关闭两个档位
    </label>}
  </fieldset>;
}

function ChannelEditor({ kind, channel, save, busy }: {
  kind: MediaKind; channel?: Channel; save: Save; busy: boolean;
}) {
  const [type, setType] = useState(channel?.type || 'meta');
  const path = '/api/admin/' + kind + '-channels';
  return <form className="space-y-4 text-sm" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const fields = endpointFields(form, type);
      if (channel?.hasApiKey && channel.baseUrl !== fields.baseUrl && !fields.apiKey &&
          !confirm('地址已更改。确认允许新地址接收原有密钥？')) return;
      save(path, channel ? 'PUT' : 'POST', {
        ...fields, type, id: channel?.id, name: String(form.get('name')).trim(), enabled: form.has('enabled'),
        ...(kind === 'image' && {
          upscale2k: form.has('upscale2k'), upscale4k: form.has('upscale4k'),
          upscaleApiKey: String(form.get('upscaleApiKey') || '').trim() || undefined,
          clearUpscaleKey: form.has('clearUpscaleKey'),
        }),
      });
    } catch (error) { report(error); }
  }}>
    <div>
      厂商协议
      <CustomSelect
        label="厂商协议"
        className="mt-1.5 min-h-[46px] w-full px-4"
        value={type}
        disabled={!!channel}
        onValueChange={setType}
        options={Object.entries(providers)
          .filter(([, provider]) => provider[kind])
          .map(([value, provider]) => ({ value, label: provider.label }))}
      />
    </div>
    <label className="block">渠道名称
      <input name="name" className={input} required defaultValue={channel?.name} placeholder={providers[type].label} />
    </label>
    <Credentials key={type} record={channel} provider={type} />
    {kind === 'image' && <UpscaleFields key={'upscale-' + type} channel={channel} />}
    <Actions existing={channel && (channel.enabled ? 'on' : 'off')} busy={busy} remove={() => {
      if (confirm('确认删除此渠道及其所有模型？')) save(path + '?id=' + channel?.id, 'DELETE');
    }} />
  </form>;
}

function ModelEditor({ channel, kind, model, save, busy }: {
  channel: Channel; kind: MediaKind; model?: Model; save: Save; busy: boolean;
}) {
  const meaicc = channel.type === 'meaicc';
  const [id, setId] = useState(model?.apiModel || (meaicc ? meaiccModels[0] : ''));
  const path = '/api/admin/' + kind + '-models';
  const defaults = kind === 'image' ? imageDefaults(channel.type, id) : videoDefaults(channel.type, id);
  const spec = model || defaults;
  const missingTiers = 'durations' in spec && 'durations' in defaults
    ? defaults.durations.filter(d => !spec.durations.some(current => parseInt(current.value, 10) === parseInt(d.value, 10)))
    : [];
  return <form className="space-y-4 text-sm" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const fields = endpointFields(form, channel.type);
      if (fields.baseUrl && fields.baseUrl !== model?.baseUrl && !fields.apiKey &&
          !confirm('确认允许此模型地址接收当前密钥？')) return;
      const pricing = 'durations' in spec
        ? { durations: [...spec.durations, ...missingTiers.filter(d => !!form.get(d.value))]
          .map(d => ({ ...d, cost: Number(form.get(d.value)) }))
          .sort((a, b) => parseInt(a.value, 10) - parseInt(b.value, 10)) }
        : { costPerGeneration: Number(form.get('cost')) };
      save(path, model ? 'PUT' : 'POST', {
        ...(model ? {} : defaults), ...fields, ...pricing, id: model?.id, channelId: channel.id,
        apiModel: id.trim(), name: String(form.get('name') || '').trim() || id.trim(),
        enabled: form.has('enabled'),
      });
    } catch (error) { report(error); }
  }}>
    {meaicc && !model ? <div>Meaicc 模型 ID
      <CustomSelect label="Meaicc 模型 ID" className="mt-1.5 w-full" value={id} onValueChange={setId}
        options={meaiccModels.map(value => ({ value, label: value, description: meaiccDescription(value) }))} />
    </div> : <label className="block">{meaicc ? 'Meaicc 模型 ID' : '官方模型 ID'}
      <input className={input} required value={id} readOnly={!!model} maxLength={200} onChange={e => setId(e.target.value)} />
    </label>}
    {meaicc && <p className="text-xs text-muted-foreground">{meaiccDescription(id)}</p>}
    <label className="block">显示名称
      <input name="name" className={input} defaultValue={model?.name} placeholder={id} />
    </label>
    {'durations' in defaults && defaults.features.videoToVideo && (
      <p className="text-xs text-muted-foreground">支持参考视频，格式和时长限制会在创作页显示。</p>
    )}
    <Credentials record={model} provider={channel.type} override />
    {!!missingTiers.length && <details className="space-y-2 rounded-lg border p-3">
      <summary className="cursor-pointer">添加时长档位</summary>
      <p className="text-xs text-muted-foreground">填写积分后启用对应时长，留空保留现有配置。0 表示免费。</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{missingTiers.map(d =>
        <label key={d.value}>{d.label} 积分
          <input type="number" min="0" name={d.value} className={input} placeholder="未启用" />
        </label>)}</div>
    </details>}
    {'durations' in spec ? <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{spec.durations.map(d =>
      <label key={id + d.value}>{d.label} 积分
        <input type="number" min="0" required name={d.value} className={input} defaultValue={d.cost} />
      </label>)}</div> : <label className="block">每张积分
      <input type="number" required min="0" className={input} name="cost" defaultValue={spec.costPerGeneration} />
    </label>}
    <Actions existing={model && (model.enabled ? 'on' : 'off')} busy={busy} remove={() => {
      if (confirm('确认删除模型 ' + id + '？')) save(path + '?id=' + model?.id, 'DELETE');
    }} />
  </form>;
}

function ModelPicker({ channel, kind, models, save, busy }: {
  channel: Channel; kind: MediaKind; models: Model[]; save: Save; busy: boolean;
}) {
  const [remote, setRemote] = useState<string[]>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [fetching, setFetching] = useState(false);
  const [limit, setLimit] = useState(60);
  const path = '/api/admin/' + kind + '-channels/models';
  const minimax = channel.type === 'minimax';
  const meaicc = channel.type === 'meaicc';
  const protocolMatches = (id: string) => matchesMeaiccProtocol(channel.type, id);
  const available = remote ?? providers[channel.type][kind] ?? [];
  const existing = useMemo(() => new Set(models.map(m => m.apiModel)), [models]);
  const filtered = available.filter(id => id.toLowerCase().includes(query.trim().toLowerCase()));
  const toggleSource = (ids?: string[]) => {
    setRemote(ids);
    setSelected([]);
    setLimit(60);
    setQuery('');
  };
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <button className={action} disabled={fetching} onClick={() => {
        setFetching(true);
        request<string[]>(path + '?channelId=' + encodeURIComponent(channel.id))
          .then(toggleSource).catch(report).finally(() => setFetching(false));
      }}><RefreshCw className="mr-2 inline h-4 w-4" />{fetching ? '正在核验…' : minimax ? '核验 V2 渠道' : '拉取完整模型列表'}</button>
      {remote && <button className={action} onClick={() => toggleSource()}>查看模型示例</button>}
    </div>
    <p className="text-xs text-muted-foreground">{meaicc
      ? (remote ? 'API 返回 ' + remote.length + ' 项。' : '模型示例，实际权限以接口返回为准。') +
        '按原模型 ID 提交，分辨率、时长和素材限制随模型切换。导入后请核对各档积分。'
      : minimax
      ? remote ? '任务查询鉴权通过，当前协议使用 MiniMax-H3。' : 'V2 仅提供 MiniMax-H3，通过只读任务查询核验密钥。'
      : remote ? 'API 实际返回 ' + remote.length + ' 项。请核对所选模型的生成能力。'
      : '官方模型示例，实际权限以 API 返回为准。也可以手动添加模型 ID。'}</p>
    <input className={input} value={query} placeholder="搜索模型 ID" onChange={e => { setQuery(e.target.value); setLimit(60); }} />
    <div className="flex items-center justify-between text-xs text-muted-foreground">
      <button className={action} disabled={fetching} onClick={() => setSelected(filtered.filter(id =>
        !existing.has(id) && protocolMatches(id) && modelKind(id, channel.type) === kind).slice(0, 200))}>选择匹配的{kind === 'image' ? '图片' : '视频'}模型（最多 200 项）</button>
      <button className={action} onClick={() => setSelected([])}>清空</button>
    </div>
    <div className="max-h-[40vh] divide-y divide-white/5 overflow-y-auto">
      {filtered.slice(0, limit).map(id => {
        const known = modelKind(id, channel.type);
        const disabled = existing.has(id) || !protocolMatches(id) || !!known && known !== kind;
        return <label key={id} className="flex items-center gap-3 py-3 text-sm">
          <input type="checkbox" checked={selected.includes(id)} disabled={disabled}
            onChange={e => setSelected(e.target.checked ? [...selected, id] : selected.filter(item => item !== id))} />
          <span className="min-w-0 flex-1 break-all font-mono text-xs">{id}</span>
          <span className="max-w-[48%] shrink-0 text-right text-xs text-muted-foreground">{existing.has(id) ? '已添加'
            : meaicc ? meaiccDescription(id) ?? '参数待核对'
            : !protocolMatches(id) ? '协议不匹配' : known === 'video' ? '视频' : known === 'image' ? '图片' : known === 'other' ? '非媒体' : '待核对'}</span>
        </label>;
      })}
      {filtered.length > limit && <button className={action} onClick={() => setLimit(limit + 60)}>加载更多</button>}
    </div>
    <button className={primary} disabled={busy || fetching || !selected.length || selected.length > 200}
      onClick={() => save(path, 'POST', { channelId: channel.id, modelIds: selected })}>添加所选模型 ({selected.length})</button>
  </div>;
}

export function MediaChannels({ kind }: { kind: MediaKind }) {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [dialog, setDialog] = useState<{ title: string; view: 'channel' | 'list' | 'model'; channel?: Channel; model?: Model }>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const load = useCallback(async () => {
    const path = '/api/admin/' + kind;
    const [channels, models] = await Promise.all([
      request<Channel[]>(path + '-channels'), request<Model[]>(path + '-models'),
    ]);
    setChannels(channels);
    setModels(models);
  }, [kind]);
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) void load().catch(report).finally(() => setLoading(false));
    });
    return () => { disposed = true; };
  }, [load]);
  const grouped = useMemo(() => {
    const map = new Map<string, Model[]>();
    for (const m of models) {
      if (!map.has(m.channelId)) map.set(m.channelId, []);
      map.get(m.channelId)!.push(m);
    }
    return map;
  }, [models]);
  const save: Save = (url, method, body) => {
    if (busy) return;
    setBusy(true);
    void request(url, method, body).then(async () => {
      setDialog(undefined);
      toast({ title: '已更新' });
      await load();
    }).catch(report).finally(() => setBusy(false));
  };
  return <div className="mx-auto max-w-6xl space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="app-heading"><h1>{kind === 'image' ? '图片' : '视频'}渠道</h1><em>{kind === 'image' ? 'Images' : 'Video'}</em></div>
      <button className={primary} onClick={() => setDialog({ title: '添加渠道', view: 'channel' })}><Plus size={16} />添加渠道</button>
    </div>
    {loading ? <p>加载中…</p> : !channels.length
      ? <p className="app-panel p-10 text-center text-sm text-muted-foreground">添加渠道后，可按官方模型 ID 导入或手动配置。</p>
      : <input className={input} placeholder="搜索已配置的模型" value={search} onChange={e => setSearch(e.target.value)} />}
    {channels.map(channel => {
      const list = grouped.get(channel.id) || [];
      const supported = supportsProvider(channel.type, kind);
      return <section className="app-panel p-4 sm:p-6" key={channel.id}>
        <header className="flex flex-wrap items-center gap-2">
          <div className="mr-auto min-w-0">
            <h2 className="break-all font-medium">{channel.name} {!channel.enabled && '· 已停用'}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{supported ? providers[channel.type].label : '旧协议，已停止生成'} · {list.length} 个模型</p>
          </div>
          {supported && <>
            <button className={action} onClick={() => setDialog({ view: 'list', title: '导入模型', channel })}>导入模型</button>
            <button className={action} onClick={() => setDialog({ view: 'model', title: '手动添加', channel })}>手动添加</button>
            <button className={action} aria-label="编辑渠道" onClick={() => setDialog({ view: 'channel', title: '编辑渠道', channel })}><Settings2 size={16} /></button>
          </>}
        </header>
        {supported && list.filter(m => (m.name + ' ' + m.apiModel).toLowerCase().includes(search.trim().toLowerCase())).map(model =>
          <button key={model.id} className="mt-3 flex w-full items-center gap-3 border-t border-white/10 pt-3 hover:text-white text-left text-sm [content-visibility:auto]"
            onClick={() => setDialog({ title: '编辑模型', view: 'model', channel, model })}>
            <span className="min-w-0 flex-1 break-all">{model.name}
              <span className="mt-1 block font-mono text-xs text-muted-foreground">{model.apiModel}</span>
            </span>
            <span className="text-xs text-muted-foreground">{!model.enabled ? '已停用' : model.hasApiKey || model.baseUrl ? '专用配置' : '沿用渠道'}</span>
            <span>编辑</span>
          </button>)}
      </section>;
    })}
    <Modal open={!!dialog} title={dialog?.title || ''} onClose={() => { if (!busy) setDialog(undefined); }}>
      {dialog?.view === 'channel' && <ChannelEditor kind={kind} channel={dialog.channel} busy={busy} save={save} />}
      {dialog?.view === 'model' && dialog.channel && <ModelEditor kind={kind} channel={dialog.channel} model={dialog.model} busy={busy} save={save} />}
      {dialog?.view === 'list' && dialog.channel && <ModelPicker kind={kind} channel={dialog.channel} models={grouped.get(dialog.channel.id) || []} busy={busy} save={save} />}
    </Modal>
  </div>;
}
