export const languageProtocols = {
  chat: { label: 'OpenAI Chat Completions', path: '/chat/completions' },
  responses: { label: 'OpenAI Responses', path: '/responses' },
  messages: { label: 'Anthropic Messages', path: '/messages' },
} as const;
export type LanguageProtocol = keyof typeof languageProtocols;
export const languageModel = 'auto';
export const languageChannelId = 'sanhub:prompt-extraction';

export interface LanguageChannel {
  protocol: LanguageProtocol;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
}

export type SafeLanguageChannel = Omit<LanguageChannel, 'apiKey'> & { hasApiKey: boolean };

export function isProtocol(value: unknown): value is LanguageProtocol {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(languageProtocols, value);
}

// Store the complete endpoint so the protocol and destination are one atomic setting.
export function parseLanguageEndpoint(value: string, protocol?: LanguageProtocol) {
  if (!value || value.length > 500 || /[\r\n\\?#]/.test(value)) throw new Error('Invalid API URL');
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid API URL');
  const address = url.href.replace(/\/+$/, '');
  const pathname = url.pathname.replace(/\/+$/, '');
  const existing = (Object.keys(languageProtocols) as LanguageProtocol[])
    .find(key => pathname.endsWith(languageProtocols[key].path));
  if (existing && protocol && existing !== protocol) throw new Error('Protocol mismatch');
  const type = existing || protocol;
  if (!type) throw new Error('Unknown language protocol');
  const path = languageProtocols[type].path;
  if (existing && !address.endsWith('/v1' + path)) throw new Error('Expected a v1 endpoint');
  const baseUrl = existing ? address.slice(0, -path.length)
    : pathname.endsWith('/v1') ? address : address + '/v1';
  if (baseUrl.length + path.length > 500) throw new Error('API URL too long');
  return { protocol: type, baseUrl, endpoint: baseUrl + path };
}
