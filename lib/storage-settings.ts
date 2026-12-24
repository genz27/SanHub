import type { ImageBucketConfig, ImageStorageConfig, SystemConfig } from '@/types';
import { sanitizeImageBucket } from './db/system-config-image-storage';
import { awsEndpoint, LOCAL_STORAGE_ID } from './storage-presets';

export class StorageSettingsError extends Error {}

// Only expose fields that the site, price and announcement forms actually use.
export function editableSettings(config: Partial<SystemConfig>) {
  return {
    siteConfig: config.siteConfig,
    rateLimit: config.rateLimit,
    promptProcessing: config.promptProcessing,
    registerEnabled: config.registerEnabled,
    defaultBalance: config.defaultBalance,
    featureFlags: config.featureFlags,
    inviteSettings: config.inviteSettings,
    announcement: config.announcement,
    pricing: config.pricing,
  };
}

function cleanEndpoint(raw?: string): string {
  if (!raw || !/^https?:\/\//i.test(raw) || /[?#\\]/.test(raw)) return '';
  try {
    const url = new URL(raw);
    if (url.username || url.password) return '';
    return url.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function settingsForAdmin(config: SystemConfig) {
  const imageStorage: ImageStorageConfig = {
    defaultBucketId: config.imageStorage.defaultBucketId,
    buckets: config.imageStorage.buckets.map((bucket) => ({
      ...bucket,
      baseUrl: cleanEndpoint(bucket.baseUrl),
      publicBaseUrl: cleanEndpoint(bucket.publicBaseUrl),
      apiKey: '',
      secretKey: '',
      credentialsSaved: Boolean(bucket.apiKey && (bucket.provider === 'picui' || bucket.secretKey)),
    })),
  };
  return { ...editableSettings(config), imageStorage };
}

function normalizeBucket(value: unknown, index: number, current: ImageStorageConfig): ImageBucketConfig {
  const raw = value as Partial<ImageBucketConfig> | null;
  const bucket = sanitizeImageBucket(raw, index);
  if (!bucket || typeof raw?.id !== 'string' || !/^[\w-]{1,64}$/.test(raw.id) || bucket.id === LOCAL_STORAGE_ID) {
    throw new StorageSettingsError('存储桶标识无效，请重新添加');
  }
  const saved = current.buckets.find((item) => item.id === bucket.id);
  if (saved?.provider === 'picui' && raw.provider === 'picui') {
    return { ...saved, enabled: bucket.enabled };
  }
  if (raw.provider !== 's3-compatible' || (saved && saved.provider !== raw.provider)) {
    throw new StorageSettingsError('仅支持新增 R2、Amazon S3 或 S3 兼容存储桶');
  }
  if (raw.preset !== undefined && raw.preset !== bucket.preset) {
    throw new StorageSettingsError('存储桶类型无效');
  }

  const baseUrl = cleanEndpoint(bucket.baseUrl);
  if (!baseUrl || (bucket.publicBaseUrl && !cleanEndpoint(bucket.publicBaseUrl))) {
    throw new StorageSettingsError('请输入有效的 HTTP 或 HTTPS 端点，地址中不能包含凭据、参数或片段');
  }
  bucket.baseUrl = baseUrl;
  bucket.publicBaseUrl = cleanEndpoint(bucket.publicBaseUrl) || undefined;
  if (!bucket.bucketName || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(bucket.bucketName)) {
    throw new StorageSettingsError('请输入有效的桶名，不能包含路径');
  }
  bucket.pathPrefix = (bucket.pathPrefix || '').replace(/^\/+|\/+$/g, '');
  if (bucket.pathPrefix && (bucket.pathPrefix.includes('\\') ||
    bucket.pathPrefix.split('/').some((part) => !part || part === '.' || part === '..'))) {
    throw new StorageSettingsError('存储路径前缀无效');
  }

  if (bucket.preset === 'r2') {
    if (!/^https:\/\/[a-f\d]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com$/.test(baseUrl) ||
      (bucket.region && bucket.region !== 'auto')) {
      throw new StorageSettingsError('请使用 Cloudflare R2 控制台中的 S3 API 端点，区域填写 auto');
    }
    bucket.region = 'auto';
    bucket.forcePathStyle = true;
  } else if (bucket.preset === 'aws') {
    if (!bucket.region || !/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(bucket.region) ||
      baseUrl !== awsEndpoint(bucket.region)) {
      throw new StorageSettingsError('请填写有效的 AWS 区域和对应的 S3 区域端点');
    }
    bucket.forcePathStyle = false;
  }
  if (bucket.preset !== 'custom') {
    const pattern = bucket.preset === 'r2'
      ? /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
      : /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
    if (!pattern.test(bucket.bucketName) || bucket.bucketName.includes('..') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(bucket.bucketName)) {
      throw new StorageSettingsError('桶名须为 3 至 63 个字符，并且符合所选服务的命名规则');
    }
  }

  // Never reuse a stored credential pair for a different destination.
  const unchanged = saved && saved.provider === bucket.provider &&
    cleanEndpoint(saved.baseUrl) === baseUrl && saved.bucketName === bucket.bucketName &&
    (saved.region || '') === (bucket.region || '') &&
    (saved.forcePathStyle !== false) === bucket.forcePathStyle;
  if (!bucket.apiKey && !bucket.secretKey && unchanged) {
    bucket.apiKey = saved.apiKey;
    bucket.secretKey = saved.secretKey;
  }
  if (!bucket.apiKey || !bucket.secretKey) {
    throw new StorageSettingsError('新增存储桶、更改连接或轮换密钥时，请同时填写 Access Key ID 和 Secret Access Key');
  }
  return bucket;
}

export function normalizeImageStorage(value: unknown, current: ImageStorageConfig): ImageStorageConfig {
  const raw = value as Partial<ImageStorageConfig> | null;
  if (!raw || typeof value !== 'object' || Array.isArray(value) ||
      (raw.buckets !== undefined && !Array.isArray(raw.buckets))) {
    throw new StorageSettingsError('存储桶配置无效');
  }
  const buckets = raw.buckets?.map((item, index) => normalizeBucket(item, index, current)) ?? current.buckets;
  if (new Set(buckets.map((bucket) => bucket.id)).size !== buckets.length) {
    throw new StorageSettingsError('存储桶标识重复');
  }
  const defaultBucketId = raw.defaultBucketId ?? current.defaultBucketId ?? LOCAL_STORAGE_ID;
  if (defaultBucketId !== LOCAL_STORAGE_ID && !buckets.some((item) => item.id === defaultBucketId && item.enabled)) {
    throw new StorageSettingsError('请选择本地存储或已启用的存储桶');
  }
  return { defaultBucketId, buckets };
}
