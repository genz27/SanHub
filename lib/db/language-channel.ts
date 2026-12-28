import { getAdapter } from './connection';
import { ensureDatabase } from './ready';
import { invalidateChatModelsCache } from '../cache';
import { languageChannelId, languageModel, parseLanguageEndpoint, type LanguageChannel } from '../language-channel';

export async function isExtractionEnabled() {
  await ensureDatabase();
  const [rows] = await getAdapter().execute(
    "SELECT id FROM chat_models WHERE id = ? AND model_id = ? AND enabled = 1 AND supports_vision = 1 AND api_key <> ''",
    [languageChannelId, languageModel]
  );
  return Array.isArray(rows) && rows.length === 1;
}

export async function getLanguageChannel(): Promise<LanguageChannel | null> {
  await ensureDatabase();
  const [rows] = await getAdapter().execute(
    'SELECT api_url, api_key, enabled FROM chat_models WHERE id = ? AND model_id = ? AND supports_vision = 1',
    [languageChannelId, languageModel]
  );
  const row = (rows as { api_url: string; api_key: string; enabled: number }[])[0];
  if (!row) return null;
  const { protocol, baseUrl } = parseLanguageEndpoint(row.api_url);
  return { protocol, baseUrl, apiKey: row.api_key, enabled: !!row.enabled };
}

export async function saveLanguageChannel(channel: LanguageChannel, previous: LanguageChannel | null) {
  await ensureDatabase();
  const db = getAdapter();
  const { endpoint } = parseLanguageEndpoint(channel.baseUrl, channel.protocol);
  if (previous) {
    // A concurrent destination/key change must never be rolled back by a stale toggle.
    const old = parseLanguageEndpoint(previous.baseUrl, previous.protocol).endpoint;
    const [result] = await db.execute(
      'UPDATE chat_models SET api_url = ?, api_key = ?, enabled = ? WHERE id = ? AND api_url = ? AND api_key = ? AND enabled = ?',
      [endpoint, channel.apiKey, channel.enabled, languageChannelId, old, previous.apiKey, previous.enabled]
    );
    if (!(result as { affectedRows: number }).affectedRows) return false;
  } else {
    await db.execute(
      `INSERT INTO chat_models (id, name, api_url, api_key, model_id, supports_vision, max_tokens, enabled, cost_per_message, created_at)
       VALUES (?, ?, ?, ?, ?, 1, 1536, ?, 0, ?)`,
      [languageChannelId, 'Prompt extraction', endpoint, channel.apiKey, languageModel, channel.enabled, Date.now()]
    );
  }
  invalidateChatModelsCache();
  return true;
}
