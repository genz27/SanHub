import type { DatabaseAdapter } from '../db-adapter';

// Keep JSON payloads as text so historical rows round-trip byte-for-byte.
// The integer flags are compared to 0/1 by the shared application queries.
const tables = `
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  password VARCHAR(255) NOT NULL,
  name VARCHAR(100) NOT NULL,
  role TEXT DEFAULT 'user' CHECK (role IN ('user', 'admin', 'moderator')),
  balance INTEGER DEFAULT 100,
  disabled SMALLINT DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS generations (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('sora-video', 'sora-image', 'gemini-image', 'zimage-image', 'gitee-image', 'extract-prompt')),
  prompt TEXT,
  params TEXT,
  result_url TEXT,
  cost INTEGER DEFAULT 0,
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
  error_message TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  balance_precharged SMALLINT DEFAULT 0,
  balance_refunded SMALLINT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS generation_reference_assets (
  generation_id VARCHAR(36) NOT NULL,
  asset_index SMALLINT NOT NULL,
  mime_type VARCHAR(100) NOT NULL DEFAULT 'image/jpeg',
  body BYTEA NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (generation_id, asset_index)
);

CREATE TABLE IF NOT EXISTS system_config (
  id INTEGER PRIMARY KEY DEFAULT 1,
  sora_api_key VARCHAR(500) DEFAULT '',
  sora_base_url VARCHAR(500) DEFAULT 'http://localhost:8000',
  gemini_api_key VARCHAR(500) DEFAULT '',
  gemini_base_url VARCHAR(500) DEFAULT 'https://generativelanguage.googleapis.com',
  zimage_api_key VARCHAR(500) DEFAULT '',
  zimage_base_url VARCHAR(500) DEFAULT 'https://api-inference.modelscope.cn/',
  gitee_api_key TEXT DEFAULT '',
  gitee_base_url VARCHAR(500) DEFAULT 'https://ai.gitee.com/',
  pricing_sora_video_10s INTEGER DEFAULT 100,
  pricing_sora_video_15s INTEGER DEFAULT 150,
  pricing_sora_image INTEGER DEFAULT 50,
  pricing_gemini_nano INTEGER DEFAULT 10,
  pricing_gemini_pro INTEGER DEFAULT 30,
  pricing_zimage_image INTEGER DEFAULT 30,
  pricing_gitee_image INTEGER DEFAULT 30,
  pricing_chat INTEGER DEFAULT 1,
  register_enabled SMALLINT DEFAULT 1,
  default_balance INTEGER DEFAULT 100,
  sora_backend_url VARCHAR(500) DEFAULT '',
  sora_backend_username VARCHAR(100) DEFAULT '',
  sora_backend_password VARCHAR(100) DEFAULT '',
  sora_backend_token VARCHAR(500) DEFAULT '',
  announcement_title VARCHAR(200) DEFAULT '',
  announcement_content TEXT,
  announcement_enabled SMALLINT DEFAULT 0,
  announcement_updated_at BIGINT DEFAULT 0,
  picui_api_key VARCHAR(500) DEFAULT '',
  picui_base_url VARCHAR(500) DEFAULT 'https://picui.cn/api/v1',
  gitee_free_api_key TEXT DEFAULT '',
  channel_sora_enabled SMALLINT DEFAULT 1,
  channel_gemini_enabled SMALLINT DEFAULT 1,
  channel_zimage_enabled SMALLINT DEFAULT 1,
  channel_gitee_enabled SMALLINT DEFAULT 1,
  daily_limit_image INTEGER DEFAULT 0,
  daily_limit_video INTEGER DEFAULT 0,
  daily_limit_character_card INTEGER DEFAULT 0,
  pricing_sora_video_25s INTEGER DEFAULT 200,
  site_name VARCHAR(100) DEFAULT 'SANHUB',
  site_tagline VARCHAR(200) DEFAULT 'Let Imagination Come Alive',
  site_description TEXT,
  site_sub_description TEXT,
  contact_email VARCHAR(200) DEFAULT 'support@sanhub.com',
  site_copyright VARCHAR(200) DEFAULT 'Copyright \u00a9 2025 SANHUB',
  site_powered_by VARCHAR(200) DEFAULT 'Powered by OpenAI Sora & Google Gemini',
  disabled_image_models TEXT,
  disabled_video_models TEXT,
  video_proxy_enabled SMALLINT DEFAULT 0,
  video_proxy_base_url VARCHAR(500) DEFAULT '',
  prompt_filter_enabled SMALLINT DEFAULT 0,
  prompt_filter_model_id VARCHAR(36) DEFAULT '',
  prompt_filter_prompt TEXT,
  prompt_translate_enabled SMALLINT DEFAULT 0,
  prompt_translate_model_id VARCHAR(36) DEFAULT '',
  prompt_translate_prompt TEXT,
  prompt_blocklist_enabled SMALLINT DEFAULT 0,
  prompt_blocklist_words TEXT,
  rate_limit_image_max_requests INTEGER DEFAULT 30,
  rate_limit_image_window_seconds INTEGER DEFAULT 60,
  rate_limit_video_max_requests INTEGER DEFAULT 30,
  rate_limit_video_window_seconds INTEGER DEFAULT 60,
  square_enabled SMALLINT DEFAULT 1,
  invite_enabled SMALLINT DEFAULT 1,
  invite_reward_enabled SMALLINT DEFAULT 1,
  invite_invitee_bonus INTEGER DEFAULT 100,
  invite_inviter_bonus INTEGER DEFAULT 50,
  image_storage_buckets TEXT,
  image_storage_default_bucket_id VARCHAR(64) DEFAULT '',
  gacha_enabled SMALLINT DEFAULT 1,
  character_card_enabled SMALLINT DEFAULT 1
);

CREATE TABLE IF NOT EXISTS image_channels (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  type VARCHAR(50) NOT NULL,
  base_url VARCHAR(500) DEFAULT '',
  api_key TEXT DEFAULT '',
  enabled SMALLINT DEFAULT 1,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS image_models (
  id VARCHAR(36) PRIMARY KEY,
  channel_id VARCHAR(36) NOT NULL,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(500) DEFAULT '',
  api_model VARCHAR(200) NOT NULL,
  base_url VARCHAR(500) DEFAULT '',
  api_key TEXT DEFAULT '',
  features TEXT NOT NULL,
  aspect_ratios TEXT NOT NULL,
  resolutions TEXT NOT NULL,
  image_sizes TEXT,
  default_aspect_ratio VARCHAR(20) DEFAULT '1:1',
  default_image_size VARCHAR(20),
  requires_reference_image SMALLINT DEFAULT 0,
  allow_empty_prompt SMALLINT DEFAULT 0,
  highlight SMALLINT DEFAULT 0,
  enabled SMALLINT DEFAULT 1,
  cost_per_generation INTEGER DEFAULT 10,
  sort_order INTEGER DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS video_channels (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  type VARCHAR(50) NOT NULL,
  base_url VARCHAR(500) DEFAULT '',
  api_key TEXT DEFAULT '',
  enabled SMALLINT DEFAULT 1,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS video_models (
  id VARCHAR(36) PRIMARY KEY,
  channel_id VARCHAR(36) NOT NULL,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(500) DEFAULT '',
  api_model VARCHAR(200) NOT NULL,
  base_url VARCHAR(500) DEFAULT '',
  api_key TEXT DEFAULT '',
  features TEXT NOT NULL,
  aspect_ratios TEXT NOT NULL,
  durations TEXT NOT NULL,
  default_aspect_ratio VARCHAR(20) DEFAULT 'landscape',
  default_duration VARCHAR(20) DEFAULT '10s',
  highlight SMALLINT DEFAULT 0,
  enabled SMALLINT DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  video_config_object TEXT
);

CREATE TABLE IF NOT EXISTS invite_codes (
  id VARCHAR(36) PRIMARY KEY,
  code VARCHAR(20) NOT NULL UNIQUE,
  creator_id VARCHAR(36) NOT NULL,
  used_by VARCHAR(36),
  used_at BIGINT,
  bonus_points INTEGER DEFAULT 0,
  creator_bonus INTEGER DEFAULT 0,
  expires_at BIGINT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS redemption_codes (
  id VARCHAR(36) PRIMARY KEY,
  code VARCHAR(32) NOT NULL UNIQUE,
  points INTEGER NOT NULL,
  used_by VARCHAR(36),
  used_at BIGINT,
  expires_at BIGINT,
  batch_id VARCHAR(36),
  note VARCHAR(200),
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  name VARCHAR(200) NOT NULL,
  data TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS character_cards (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  character_name VARCHAR(200) DEFAULT '',
  avatar_url TEXT,
  source_video_url TEXT,
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  error_message TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_models (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  api_url VARCHAR(500) NOT NULL,
  api_key VARCHAR(500) NOT NULL,
  model_id VARCHAR(100) NOT NULL,
  supports_vision SMALLINT DEFAULT 0,
  max_tokens INTEGER DEFAULT 128000,
  enabled SMALLINT DEFAULT 1,
  cost_per_message INTEGER DEFAULT 1,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  title VARCHAR(200) DEFAULT '\u65b0\u5bf9\u8bdd',
  model_id VARCHAR(36) NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  agent_context TEXT
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id VARCHAR(36) PRIMARY KEY,
  session_id VARCHAR(36) NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  images TEXT,
  token_count INTEGER DEFAULT 0,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  name VARCHAR(200) NOT NULL,
  description TEXT DEFAULT '',
  system_prompt TEXT NOT NULL,
  model_id VARCHAR(36) NOT NULL,
  tools TEXT NOT NULL,
  temperature DOUBLE PRECISION DEFAULT 0.7,
  max_tokens INTEGER DEFAULT 4096,
  max_tool_roundtrips INTEGER DEFAULT 10,
  enabled SMALLINT DEFAULT 1,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_sessions (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  agent_id VARCHAR(36) NOT NULL,
  title VARCHAR(200) DEFAULT '\u65b0\u5bf9\u8bdd',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_messages (
  id VARCHAR(36) PRIMARY KEY,
  session_id VARCHAR(36) NOT NULL,
  role VARCHAR(20) NOT NULL,
  content TEXT,
  tool_calls TEXT,
  tool_call_id VARCHAR(100),
  tool_name VARCHAR(100),
  is_error SMALLINT DEFAULT 0,
  token_count INTEGER DEFAULT 0,
  created_at BIGINT NOT NULL
);
`;

const indexes = `
CREATE UNIQUE INDEX IF NOT EXISTS users_email_ci ON users (lower(email));
CREATE INDEX IF NOT EXISTS users_created ON users (created_at DESC, id DESC);

-- Match both directions of the gallery's (created_at, id) ordering. Keeping
-- status and type in the index also covers today's per-user usage counts.
CREATE INDEX IF NOT EXISTS generations_user_created
  ON generations (user_id, created_at DESC, id DESC) INCLUDE (status, type);
CREATE INDEX IF NOT EXISTS generations_active_user_created
  ON generations (user_id, created_at DESC, id DESC) WHERE status IN ('pending', 'processing');
CREATE INDEX IF NOT EXISTS generations_created ON generations (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS generations_status_created ON generations (status, created_at DESC);
CREATE INDEX IF NOT EXISTS generations_video_created
  ON generations (created_at DESC, user_id) WHERE type = 'sora-video';

CREATE INDEX IF NOT EXISTS image_channels_enabled ON image_channels (enabled, created_at);
CREATE INDEX IF NOT EXISTS image_channels_type ON image_channels (type);
CREATE INDEX IF NOT EXISTS image_models_channel_api ON image_models (channel_id, api_model);
CREATE INDEX IF NOT EXISTS image_models_enabled_order ON image_models (enabled, sort_order, created_at);
CREATE INDEX IF NOT EXISTS image_models_order ON image_models (sort_order, created_at);
CREATE INDEX IF NOT EXISTS video_channels_enabled ON video_channels (enabled, created_at);
CREATE INDEX IF NOT EXISTS video_models_channel_api ON video_models (channel_id, api_model);
CREATE INDEX IF NOT EXISTS video_models_enabled_order ON video_models (enabled, sort_order, created_at);

CREATE INDEX IF NOT EXISTS invite_codes_creator ON invite_codes (creator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS invite_codes_created ON invite_codes (created_at DESC);
CREATE INDEX IF NOT EXISTS redemption_codes_batch ON redemption_codes (batch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS redemption_codes_created ON redemption_codes (created_at DESC);

CREATE INDEX IF NOT EXISTS workspaces_user_updated ON workspaces (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS workspaces_updated ON workspaces (updated_at DESC);
CREATE INDEX IF NOT EXISTS workspaces_name ON workspaces (name);
CREATE INDEX IF NOT EXISTS character_cards_user_created ON character_cards (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS character_cards_created ON character_cards (created_at DESC);
CREATE INDEX IF NOT EXISTS chat_models_enabled ON chat_models (enabled);
CREATE INDEX IF NOT EXISTS chat_sessions_user_updated ON chat_sessions (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS chat_sessions_updated ON chat_sessions (updated_at DESC);
CREATE INDEX IF NOT EXISTS chat_messages_session_created ON chat_messages (session_id, created_at);
CREATE INDEX IF NOT EXISTS chat_messages_created ON chat_messages (created_at DESC);
CREATE INDEX IF NOT EXISTS agents_user ON agents (user_id);
CREATE INDEX IF NOT EXISTS agents_enabled ON agents (enabled);
CREATE INDEX IF NOT EXISTS agent_sessions_user_updated ON agent_sessions (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS agent_sessions_agent ON agent_sessions (agent_id);
CREATE INDEX IF NOT EXISTS agent_sessions_updated ON agent_sessions (updated_at DESC);
CREATE INDEX IF NOT EXISTS agent_messages_session_created ON agent_messages (session_id, created_at);
CREATE INDEX IF NOT EXISTS agent_messages_created ON agent_messages (created_at DESC);
`;

// One parameter-free PostgreSQL query runs in an implicit transaction. The
// transaction lock serializes concurrent application workers and is released
// on success or rollback, even with a pooled connection.
export async function createPostgresSchema(db: DatabaseAdapter): Promise<void> {
  await db.execute(`
    SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('sanhub.schema'));
    ${tables}
    ${indexes}
  `);
}
