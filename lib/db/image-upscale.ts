import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { WriteStep } from '../db-adapter';
import { getAdapter } from './connection';

export type UpscaleSettings = { upscale2k: boolean; upscale4k: boolean; upscaleApiKey?: string; clearUpscaleKey?: boolean };

export class UpscaleSettingsError extends Error {}

export function upscaleSettings(body: Record<string, unknown>, hasKey = false): UpscaleSettings | undefined {
  const { upscale2k, upscale4k, upscaleApiKey, clearUpscaleKey } = body;
  if ([upscale2k, upscale4k, upscaleApiKey, clearUpscaleKey].every(v => v === undefined)) return;
  if (typeof upscale2k !== 'boolean' || typeof upscale4k !== 'boolean' ||
      (clearUpscaleKey !== undefined && typeof clearUpscaleKey !== 'boolean') ||
      (upscaleApiKey !== undefined && typeof upscaleApiKey !== 'string')) {
    throw new UpscaleSettingsError('Invalid image channel settings');
  }
  const key = upscaleApiKey?.trim();
  if (key && (!/^rw_[A-Za-z0-9_-]{20,128}$/.test(key) || clearUpscaleKey)) {
    throw new UpscaleSettingsError('Invalid Runware API key');
  }
  if ((upscale2k || upscale4k) && (clearUpscaleKey || (!key && !hasKey))) {
    throw new UpscaleSettingsError('Runware API key required');
  }
  return { upscale2k, upscale4k, upscaleApiKey: key, clearUpscaleKey };
}

function channelKey(channelId: string) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new UpscaleSettingsError('Missing server secret');
  return Buffer.from(hkdfSync('sha256', secret, channelId, 'sanhub/runware/v1', 32));
}

function seal(channelId: string, key: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', channelKey(channelId), nonce);
  const encrypted = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64');
}

export function upscaleWrites(id: string, settings?: UpscaleSettings): WriteStep[] {
  if (!settings) return [];
  const { upscale2k, upscale4k, upscaleApiKey, clearUpscaleKey } = settings;
  const remove = { sql: 'DELETE FROM image_channel_upscale WHERE channel_id = ?', params: [id] };
  if (clearUpscaleKey) return [remove];
  if (upscaleApiKey) return [remove, {
    sql: 'INSERT INTO image_channel_upscale (channel_id, tier_2k, tier_4k, sealed_key) VALUES (?, ?, ?, ?)',
    params: [id, Number(upscale2k), Number(upscale4k), seal(id, upscaleApiKey)],
  }];
  return [{
    sql: 'UPDATE image_channel_upscale SET tier_2k = ?, tier_4k = ? WHERE channel_id = ?',
    params: [Number(upscale2k), Number(upscale4k), id],
    requireChange: upscale2k || upscale4k ? 'Missing image channel key' : undefined,
  }];
}

// Fetch only for a selected, enabled tier. Never put the Runware credential in the catalog cache.
export async function readUpscaleKey(id: string, tier: '2K' | '4K') {
  const [rows] = await getAdapter().execute(
    `SELECT u.sealed_key FROM image_channel_upscale u JOIN image_channels c ON c.id = u.channel_id
     WHERE u.channel_id = ? AND c.enabled = 1 AND u.${tier === '2K' ? 'tier_2k' : 'tier_4k'} = 1`, [id]
  );
  const value = (rows as { sealed_key: string }[])[0]?.sealed_key;
  if (!value) throw new Error('Unavailable image size');
  const buf = Buffer.from(value, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', channelKey(id), buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}
