import type { ImageBucketConfig } from '@/types';

export const LOCAL_STORAGE_ID = 'local';
export type BucketPreset = NonNullable<ImageBucketConfig['preset']>;
export const STORAGE_PRESETS = {
  r2: 'Cloudflare R2',
  aws: 'Amazon S3',
  custom: 'S3 兼容',
} as const;

export function awsEndpoint(region: string): string {
  return `https://s3.${region}.amazonaws.com${region.startsWith('cn-') ? '.cn' : ''}`;
}
