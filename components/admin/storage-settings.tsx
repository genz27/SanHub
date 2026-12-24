'use client';

import { Plus, Trash2 } from 'lucide-react';
import { CustomSelect } from '@/components/ui/select-custom';
import type { ImageBucketConfig, ImageStorageConfig } from '@/types';
import { awsEndpoint, LOCAL_STORAGE_ID, STORAGE_PRESETS, type BucketPreset } from '@/lib/storage-presets';

const inputClass = 'mt-1.5 w-full min-w-0 rounded-lg border border-border/70 bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:outline focus-visible:outline-1 focus-visible:outline-foreground/60 read-only:text-muted-foreground';

function newBucket(preset: BucketPreset): ImageBucketConfig {
  const region = preset === 'r2' ? 'auto' : 'us-east-1';
  return {
    id: `bucket-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: STORAGE_PRESETS[preset],
    provider: 's3-compatible',
    preset,
    baseUrl: preset === 'aws' ? awsEndpoint(region) : '',
    apiKey: '',
    secretKey: '',
    bucketName: '',
    region,
    forcePathStyle: preset !== 'aws',
    enabled: true,
  };
}

function ConnectionFields({
  bucket,
  update,
}: {
  bucket: ImageBucketConfig;
  update: (values: Partial<ImageBucketConfig>) => void;
}) {
  const aws = bucket.preset === 'aws';
  const r2 = bucket.preset === 'r2';
  const changeTarget = (values: Partial<ImageBucketConfig>) =>
    update({ ...values, apiKey: '', secretKey: '', credentialsSaved: false });

  return (
    <div className="grid min-w-0 gap-3 text-sm text-foreground/80 sm:grid-cols-2">
      <label className="min-w-0">
        显示名称
        <input className={inputClass} value={bucket.name} onChange={(e) => update({ name: e.target.value })} />
      </label>
      <label className="min-w-0">
        桶名
        <input className={inputClass} value={bucket.bucketName || ''} placeholder="sanhub-media"
          onChange={(e) => changeTarget({ bucketName: e.target.value })} />
      </label>
      <label className="min-w-0 sm:col-span-2">
        S3 API 端点
        <input className={inputClass} type="url" spellCheck={false} readOnly={aws}
          value={bucket.baseUrl} onChange={(e) => changeTarget({ baseUrl: e.target.value })}
          placeholder={r2 ? 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com' : 'https://s3.example.com'} />
      </label>
      <label className="min-w-0">
        区域
        <input className={inputClass} value={bucket.region || ''} placeholder="us-east-1" readOnly={r2}
          onChange={(e) => {
            const region = e.target.value;
            changeTarget(aws ? { region, baseUrl: awsEndpoint(region) } : { region });
          }} />
      </label>
      <label className="min-w-0">
        路径前缀（选填）
        <input className={inputClass} value={bucket.pathPrefix || ''} placeholder="media"
          onChange={(e) => update({ pathPrefix: e.target.value })} />
      </label>
      {!r2 && !aws && (
        <label className="flex items-center gap-2 sm:col-span-2">
          <input type="checkbox" checked={bucket.forcePathStyle !== false}
            onChange={(e) => changeTarget({ forcePathStyle: e.target.checked })} />
          使用路径式访问
        </label>
      )}
      {(['apiKey', 'secretKey'] as const).map((key) => (
        <label key={key} className="min-w-0">
          {key === 'apiKey' ? 'Access Key ID' : 'Secret Access Key'}
          <input className={inputClass} type="password" autoComplete="new-password" spellCheck={false}
            placeholder={bucket.credentialsSaved ? '已保存，留空保留' : '请输入'}
            value={bucket[key] || ''} onChange={(e) => update({ [key]: e.target.value })} />
        </label>
      ))}
      <p className="text-xs leading-5 text-muted-foreground sm:col-span-2">
        {r2 && '请使用 R2 的 S3 API 凭据，Cloudflare 全局密钥不可用。'}
        更改连接或轮换密钥时，需要同时填写两项凭据。更换桶或路径建议新增配置，以保留历史文件的访问权限。
      </p>
    </div>
  );
}

export function StorageSettings({
  value,
  disabled,
  onChange,
}: {
  value: ImageStorageConfig;
  disabled: boolean;
  onChange: (config: ImageStorageConfig) => void;
}) {
  const { buckets, defaultBucketId = LOCAL_STORAGE_ID } = value;
  const setBuckets = (next: ImageBucketConfig[]) => {
    const selected = next.some((item) => item.id === defaultBucketId && item.enabled);
    onChange({ buckets: next, defaultBucketId: selected ? defaultBucketId : LOCAL_STORAGE_ID });
  };
  const update = (id: string, fields: Partial<ImageBucketConfig>) =>
    setBuckets(buckets.map((item) => item.id === id ? { ...item, ...fields } : item));

  return (
    <fieldset className="min-w-0 space-y-4" disabled={disabled}>
      <div className="min-w-0 text-sm text-foreground/80">
        图片和视频保存位置
        <CustomSelect
          label="图片和视频保存位置"
          className="mt-1.5 min-h-[42px] w-full min-w-0"
          value={defaultBucketId}
          disabled={disabled}
          onValueChange={(id) => onChange({ ...value, defaultBucketId: id })}
          options={[
            { value: LOCAL_STORAGE_ID, label: '本地存储' },
            ...buckets.filter((bucket) => bucket.enabled).map((bucket) => ({
              value: bucket.id,
              label: (bucket.name || bucket.id) + (bucket.bucketName ? ` · ${bucket.bucketName}` : ''),
            })),
          ]}
        />
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {defaultBucketId === LOCAL_STORAGE_ID
          ? '新生成的文件只在本地保留原件，不再写入存储桶。已启用的存储桶仍可读取历史文件。'
          : '新生成的文件保存到所选存储桶。请为专用桶配置读写权限，无需公开访问。'}
      </p>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(STORAGE_PRESETS) as BucketPreset[]).map((preset) => (
          <button key={preset} type="button" className="app-secondary"
            onClick={() => setBuckets([...buckets, newBucket(preset)])}>
            <Plus className="h-4 w-4" />{STORAGE_PRESETS[preset]}
          </button>
        ))}
      </div>
      {buckets.map((bucket) => (
        <section key={bucket.id} className="min-w-0 space-y-3 rounded-xl border border-border/70 bg-card/50 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <h3 className="font-medium">
              {bucket.provider === 'picui' ? 'PicUI（旧配置，仅支持图片）' : STORAGE_PRESETS[bucket.preset || 'custom']}
              {bucket.id === defaultBucketId && <span className="ml-2 rounded border px-2 py-1 text-xs">当前使用</span>}
            </h3>
            <div className="flex flex-wrap items-center gap-3">
              {bucket.enabled && bucket.id !== defaultBucketId && (
                <button type="button" className="text-xs underline underline-offset-4"
                  onClick={() => onChange({ ...value, defaultBucketId: bucket.id })}>
                  设为保存位置
                </button>
              )}
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={bucket.enabled}
                  onChange={(e) => update(bucket.id, { enabled: e.target.checked })} />
                启用
              </label>
              <button type="button" aria-label={`移除 ${bucket.name || bucket.id}`}
                className="rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-destructive"
                onClick={() => {
                  if (bucket.credentialsSaved && !window.confirm('移除配置后，历史文件可能无法读取。仍要移除吗？')) return;
                  setBuckets(buckets.filter((item) => item.id !== bucket.id));
                }}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
          {bucket.provider === 's3-compatible' && (
            <ConnectionFields bucket={bucket} update={(values) => update(bucket.id, values)} />
          )}
        </section>
      ))}
    </fieldset>
  );
}
