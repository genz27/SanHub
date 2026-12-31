// ========================================
// SanHub 类型定义
// ========================================

// 用户角色
// admin: 超级管理员，拥有所有权限
// moderator: 小管理员，只能管理用户（积分、密码、禁用），不能修改超级管理员
// user: 普通用户
export type UserRole = 'user' | 'admin' | 'moderator';

// 生成类型
export type GenerationType = 'sora-video' | 'sora-image' | 'gemini-image' | 'zimage-image' | 'gitee-image' | 'extract-prompt' | 'chat' | 'character-card';

// 聊天模型配置
export interface ChatModel {
  id: string;
  name: string;
  apiUrl: string;
  apiKey: string;
  modelId: string;
  supportsVision: boolean;
  maxTokens: number;
  enabled: boolean;
  costPerMessage: number;
  createdAt: number;
}

// 聊天会话
export interface ChatSession {
  id: string;
  userId: string;
  title: string;
  modelId: string;
  createdAt: number;
  updatedAt: number;
}

// 聊天消息
export interface ChatMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  images?: string[]; // base64 图片
  tokenCount: number;
  createdAt: number;
}

// 用户模型
export interface User {
  id: string;
  email: string;
  password: string; // bcrypt hashed
  name: string;
  role: UserRole;
  balance: number; // 积分余额
  disabled: boolean; // 是否禁用
  createdAt: number;
  updatedAt: number;
}

// 用户 (不含密码，用于前端)
export interface SafeUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  balance: number;
  disabled: boolean;
  createdAt: number;
}

// 生成记录
export interface Generation {
  id: string;
  userId: string;
  type: GenerationType;
  prompt: string;
  params: GenerationParams;
  resultUrl: string; // base64 data URL 或外链
  cost: number; // 消耗积分
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
  balancePrecharged?: boolean;
  balanceRefunded?: boolean;
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
}

// 生成参数
export interface GenerationParams {
  // Internal provider identifier. Never accept this value from the caller.
  upscaleTaskUUID?: string;
  // Response-only media fields. Never persist temporary URLs in generation requests.
  mediaExpiresAt?: number;
  downloadUrl?: string;
  sourceImageUrl?: string;
  sourceVideoUrl?: string;
  sourceVideoDownloadUrl?: string;
  previewUrl?: string;
  model?: string;
  modelId?: string;
  modelName?: string;
  kind?: 'region-edit' | 'extract-prompt';
  sourceGenerationId?: string;
  sourceVideoGenerationId?: string;
  aspectRatio?: string;
  duration?: string;
  resolution?: string;
  videoConfigObject?: VideoConfigObject;
  imageSize?: string;
  quality?: string;
  size?: string; // Z-Image 分辨率
  referenceImages?: string[]; // Stored pointers are projected into authorized client URLs.
  loras?: string | Record<string, number>; // Z-Image LoRA 配置
  channel?: 'modelscope' | 'gitee'; // Z-Image 渠道
  videoCount?: number;
  audioCount?: number;
  frameMode?: import('@/lib/minimax-limits').MinimaxFrameMode;
  generateAudio?: boolean;
  referenceDigest?: string;
  imageCount?: number; // 参考图数量
  videoId?: string;
  videoChannelId?: string;
  permalink?: string;
  revised_prompt?: string;
  originalPrompt?: string;
  filteredPrompt?: string;
  translatedPrompt?: string;
  processedPrompt?: string;
  progress?: number; // 生成进度 0-100
  clientRequestId?: string;
}

// SORA 后台配置
export interface SoraBackendConfig {
  soraBackendUrl: string;
  soraBackendUsername: string;
  soraBackendPassword: string;
  soraBackendToken: string; // admin login token
}

// SORA 统计数据
export interface SoraStats {
  total_tokens: number;
  active_tokens: number;
  total_images: number;
  total_videos: number;
  today_images: number;
  today_videos: number;
  total_errors: number;
  today_errors: number;
}

// 公告配置
export interface AnnouncementConfig {
  title: string;
  content: string; // 支持 HTML
  enabled: boolean;
  updatedAt: number;
}

// 渠道启用配置
export interface ChannelEnabledConfig {
  sora: boolean;
  gemini: boolean;
  zimage: boolean;
  gitee: boolean;
}

// 每日请求限制配置
export interface DailyLimitConfig {
  imageLimit: number;      // 图像生成每日限制，0 表示不限制
  videoLimit: number;      // 视频生成每日限制，0 表示不限制
  characterCardLimit: number; // 角色卡每日限制，0 表示不限制
}

// 模型禁用配置
export interface ModelDisabledConfig {
  imageModels: string[];   // 禁用的图像模型 ID 列表
  videoModels: string[];   // 禁用的视频模型 ID 列表
}

// ========================================
// 渠道与模型配置（动态配置）
// ========================================

// 渠道类型 - 决定请求方式
export type ChannelType =
  | 'meta'
  | 'vertex'
  | 'xai'
  | 'apexerapi'
  | 'openai-compatible'
  | 'openai-chat'
  | 'modelscope'
  | 'gitee'
  | 'gemini'
  | 'sora'
  | 'flow2api'
  | 'grok2api';

// Video channel types (for /admin/video-channels)
export type VideoChannelType =
  | 'minimax'
  | 'meaicc'
  | 'meta'
  | 'gemini'
  | 'vertex'
  | 'xai'
  | 'openai-video'
  | 'apexerapi'
  | 'sora'
  | 'openai-compatible'
  | 'flow2api'
  | 'grok2api';

// 模型功能特性
export interface ImageModelFeatures {
  textToImage: boolean;      // 文生图
  imageToImage: boolean;     // 图生图
  upscale: boolean;          // 超分辨率
  matting: boolean;          // 抠图
  multipleImages: boolean;   // 支持多张参考图
  imageSize: boolean;        // 支持分辨率选择 (1K/2K/4K)
  qualityOptions?: string[]; // 画质选项 (high/medium/low)，为空或 undefined 表示不显示
}

// 图像渠道配置
export interface ImageChannel {
  upscale2k?: boolean;
  upscale4k?: boolean;
  hasUpscaleKey?: boolean;
  id: string;
  name: string;              // 渠道名称，如 "NEWAPI", "ModelScope"
  type: ChannelType;         // 渠道类型，决定请求方式
  baseUrl: string;           // 默认 Base URL
  apiKey: string;            // 默认 API Key（支持多 key 逗号分隔）
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

// 图像模型配置
export interface ImageModel {
  id: string;
  channelId: string;         // 关联渠道
  name: string;              // 显示名称
  description: string;
  apiModel: string;          // 实际调用的模型名
  baseUrl?: string;          // 可选，覆盖渠道默认
  apiKey?: string;           // 可选，覆盖渠道默认
  features: ImageModelFeatures;
  aspectRatios: string[];    // 支持的画面比例
  resolutions: Record<string, string | Record<string, string>>; // 比例对应的分辨率
  imageSizes?: string[];     // 支持的分辨率档位 (1K/2K/4K)
  defaultAspectRatio: string;
  defaultImageSize?: string;
  requiresReferenceImage?: boolean; // 是否必须上传参考图
  allowEmptyPrompt?: boolean;       // 是否允许空提示词
  highlight?: boolean;              // 是否高亮显示
  enabled: boolean;
  costPerGeneration: number;
  sortOrder: number;         // 排序顺序
  createdAt: number;
  updatedAt: number;
}

// 前端使用的渠道（不含敏感信息）
export interface SafeImageChannel {
  id: string;
  name: string;
  type: ChannelType;
  enabled: boolean;
}

// 前端使用的模型（不含敏感信息）
export interface SafeImageModel {
  id: string;
  channelId: string;
  channelType: ChannelType;
  apiModel: string;
  name: string;
  description: string;
  features: ImageModelFeatures;
  aspectRatios: string[];
  resolutions: Record<string, string | Record<string, string>>;
  imageSizes?: string[];
  defaultAspectRatio: string;
  defaultImageSize?: string;
  requiresReferenceImage?: boolean;
  allowEmptyPrompt?: boolean;
  highlight?: boolean;
  enabled: boolean;
  costPerGeneration?: number;
}

// ========================================
// 视频渠道与模型配置
// ========================================

// 视频模型功能特性
export interface VideoModelFeatures {
  textToVideo: boolean;      // 文生视频
  imageToVideo: boolean;     // 图生视频
  videoToVideo: boolean;     // 视频转视频
  supportStyles: boolean;    // 支持风格选择
}

// 视频渠道配置
export interface VideoChannel {
  id: string;
  name: string;
  type: VideoChannelType;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

// 视频时长选项
export interface VideoDuration {
  value: string;   // 如 "10s"
  label: string;   // 如 "10 秒"
  cost: number;    // 该时长的积分消耗
}

export type VideoAspectRatio = '16:9' | '9:16' | '1:1' | '2:3' | '3:2';
export type VideoResolution = 'SD' | 'HD';
export type VideoPreset = 'fun' | 'normal' | 'spicy';

export interface VideoConfigObject {
  aspect_ratio?: VideoAspectRatio;
  video_length?: number;
  resolution?: VideoResolution;
  preset?: VideoPreset;
}

// 视频模型配置
export interface VideoModel {
  id: string;
  channelId: string;
  name: string;
  description: string;
  apiModel: string;
  baseUrl?: string;
  apiKey?: string;
  features: VideoModelFeatures;
  aspectRatios: Array<{ value: string; label: string }>;
  durations: VideoDuration[];
  defaultAspectRatio: string;
  defaultDuration: string;
  videoConfigObject?: VideoConfigObject;
  highlight?: boolean;
  enabled: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

// 前端使用的视频渠道
export interface SafeVideoChannel {
  id: string;
  name: string;
  type: VideoChannelType;
  enabled: boolean;
}

// 前端使用的视频模型
export interface SafeVideoModel {
  id: string;
  channelId: string;
  channelType: VideoChannelType;
  apiModel?: string;
  name: string;
  description: string;
  features: VideoModelFeatures;
  aspectRatios: Array<{ value: string; label: string }>;
  durations: VideoDuration[];
  defaultAspectRatio: string;
  defaultDuration: string;
  videoConfigObject?: VideoConfigObject;
  highlight?: boolean;
  enabled: boolean;
}

// 网站配置
export interface SiteConfig {
  siteName: string;           // 网站名称，如 SANHUB
  siteTagline: string;        // 英文标语，如 Let Imagination Come Alive
  siteDescription: string;    // 中文描述
  siteSubDescription: string; // 中文副描述
  contactEmail: string;       // 联系邮箱
  copyright: string;          // 版权信息
  poweredBy: string;          // 技术支持信息
}

export interface FeatureFlagsConfig {
  squareEnabled: boolean;
  gachaEnabled: boolean;
  characterCardEnabled: boolean;
}

export interface InviteSettingsConfig {
  enabled: boolean;
  rewardEnabled: boolean;
  inviteeBonusPoints: number;
  inviterBonusPoints: number;
}

export type ImageBucketProvider = 'picui' | 's3-compatible';

export interface ImageBucketConfig {
  id: string;
  name: string;
  provider: ImageBucketProvider;
  preset?: 'r2' | 'aws' | 'custom';
  credentialsSaved?: boolean;
  baseUrl: string;
  apiKey: string;
  secretKey?: string;
  bucketName?: string;
  region?: string;
  publicBaseUrl?: string;
  pathPrefix?: string;
  forcePathStyle?: boolean;
  enabled: boolean;
}

export interface ImageStorageConfig {
  defaultBucketId?: string;
  buckets: ImageBucketConfig[];
}

// Prompt processing configuration
export interface PromptProcessingConfig {
  filterEnabled: boolean;
  filterModelId: string;
  filterPrompt: string;
  translateEnabled: boolean;
  translateModelId: string;
  translatePrompt: string;
  blocklistEnabled: boolean;
  blocklistWords: string;
}

// Generate API rate limit configuration
export interface GenerateRateLimitConfig {
  imageMaxRequests: number;
  imageWindowSeconds: number;
  videoMaxRequests: number;
  videoWindowSeconds: number;
}

// 系统配置
export interface SystemConfig {
  soraApiKey: string;
  soraBaseUrl: string;
  // SORA 后台配置
  soraBackendUrl: string;
  soraBackendUsername: string;
  soraBackendPassword: string;
  soraBackendToken: string;
  geminiApiKey: string;
  geminiBaseUrl: string;
  zimageApiKey: string;
  zimageBaseUrl: string;
  giteeFreeApiKey: string;
  giteeApiKey: string; // 支持多key，用逗号分隔
  giteeBaseUrl: string;
  // PicUI 图床配置
  picuiApiKey: string;
  picuiBaseUrl: string;
  imageStorage: ImageStorageConfig;
  pricing: PricingConfig;
  registerEnabled: boolean;
  defaultBalance: number;
  featureFlags: FeatureFlagsConfig;
  inviteSettings: InviteSettingsConfig;
  // 公告配置
  announcement: AnnouncementConfig;
  // 渠道启用配置
  channelEnabled: ChannelEnabledConfig;
  // 每日请求限制配置
  dailyLimit: DailyLimitConfig;
  // 模型禁用配置
  disabledModels: ModelDisabledConfig;
  // 网站配置
  siteConfig: SiteConfig;
  // Prompt processing configuration
  promptProcessing: PromptProcessingConfig;
  // Generate API rate limit configuration
  rateLimit: GenerateRateLimitConfig;
}

// 定价配置
export interface PricingConfig {
  soraVideo10s: number;
  soraVideo15s: number;
  soraVideo25s: number;
  soraImage: number;
  geminiNano: number;
  geminiPro: number;
  zimageImage: number;
  giteeImage: number;
}

// API 响应
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
}

// Sora 生成请求
export interface SoraGenerateRequest {
  prompt: string;
  model: string; // sora2-landscape-10s, sora-image 等
  modelId?: string;
  aspectRatio?: string;
  duration?: string;
  resolution?: string;
  videoConfigObject?: VideoConfigObject;
  video_config?: VideoConfigObject;
  files?: { mimeType: string; data: string }[];
  referenceVideos?: { mimeType: string; data: string }[];
  referenceAudios?: { mimeType: string; data: string }[];
  frameMode?: import('@/lib/minimax-limits').MinimaxFrameMode;
  generateAudio?: boolean;
  referenceImageUrl?: string;
  style_id?: string; // 风格: festive, retro, news, selfie, handheld, anime, comic, golden, vintage
  remix_target_id?: string; // Remix 视频 ID
}

// 生成结果
export interface GenerateResult {
  type: GenerationType;
  url: string;
  cost: number;
  videoId?: string;
  videoChannelId?: string;
  permalink?: string;
  revised_prompt?: string;
}

// NextAuth 扩展
declare module 'next-auth' {
  interface Session {
    user: SafeUser;
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id: string;
    role: UserRole;
    balance: number;
  }
}

// 角色卡
export interface CharacterCard {
  id: string;
  userId: string;
  characterName: string; // 角色名称 (如 @lotuswhisp719)
  avatarUrl: string; // 角色头像 URL
  sourceVideoUrl?: string; // 源视频 URL (可选)
  status: 'pending' | 'processing' | 'completed' | 'failed';
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
}

// ========================================
// 邀请码系统
// ========================================

export interface InviteCode {
  id: string;
  code: string;
  creatorId: string;
  usedBy?: string;
  usedAt?: number;
  bonusPoints: number;    // invitee bonus points
  creatorBonus: number;   // inviter bonus points
  expiresAt?: number;
  createdAt: number;
  creatorEmail?: string;
  creatorName?: string;
  usedByEmail?: string;
  usedByName?: string;
}

export interface InviteBatchResult {
  createdAt: number;
  count: number;
  bonusPoints: number;
  creatorBonus: number;
  expiresAt?: number;
  codes: InviteCode[];
}

// ========================================
// 卡密系统
// ========================================

export interface RedemptionCode {
  id: string;
  code: string;
  points: number;
  usedBy?: string;
  usedAt?: number;
  expiresAt?: number;
  batchId?: string;
  note?: string;
  createdAt: number;
}

export interface RedemptionBatchSummary {
  batchId: string;
  count: number;
  usedCount: number;
  unusedCount: number;
  points: number;
  note?: string;
  expiresAt?: number;
  createdAt: number;
}

export interface RedemptionBatchResult {
  batchId: string;
  createdAt: number;
  count: number;
  points: number;
  note?: string;
  expiresAt?: number;
  codes: RedemptionCode[];
}

// ========================================
// 数据统计
// ========================================

export interface DailyStats {
  date: string;           // YYYY-MM-DD
  generations: number;
  users: number;
  points: number;
}

export interface GenerationTypeStat {
  type: string;
  count: number;
}

export interface StatsOverview {
  totalUsers: number;
  activeUsers: number;
  totalChatModels: number;
  enabledChatModels: number;
  totalGenerations: number;
  totalPoints: number;
  todayUsers: number;
  todayGenerations: number;
  dailyStats: DailyStats[];
  generationTypes: GenerationTypeStat[];
}

// ========================================
// Workspace types
// ========================================

export type WorkspaceNodeType = 'image' | 'video' | 'chat' | 'prompt-template';

// Prompt template definitions
export interface PromptTemplate {
  id: string;
  name: string;
  description: string;
  content: string;
}

export const PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: 'character-sheet-3view',
    name: '三视图角色设定表',
    description: '角色前/侧/后三视图 + 脸部特写',
    content: `Please create an illustrated character sheet with the following composition:

Three-view orthographic poses:
- Front view: Full body, standing straight in T-pose
- Side view: Full body profile, standing straight in T-pose  
- Back view: Full body rear, standing straight in T-pose

Close-up section:
- Face close-up portrait

Requirements:
- Label each view clearly (Front, Side, Back, Close-up)
- Aspect ratio 3:2
- Clean white or neutral background
- Consistent lighting across all views
- Professional character design reference style`,
  },
  {
    id: 'turnaround-sheet',
    name: '角色转面图',
    description: '8方向角色转面参考图',
    content: `Create a character turnaround reference sheet showing the character from 8 angles:
- Front (0°)
- Front-left (45°)
- Left profile (90°)
- Back-left (135°)
- Back (180°)
- Back-right (225°)
- Right profile (270°)
- Front-right (315°)

Requirements:
- All poses in neutral standing position
- Consistent scale across all views
- Clean background
- Professional animation/game art reference style`,
  },
  {
    id: 'expression-sheet',
    name: '表情参考图',
    description: '多种表情的角色面部参考',
    content: `Create a character expression sheet showing various facial expressions:
- Neutral/Default
- Happy/Smiling
- Sad/Melancholy
- Angry/Frustrated
- Surprised/Shocked
- Confused/Puzzled
- Embarrassed/Blushing
- Determined/Confident

Requirements:
- Head and shoulders framing for each expression
- Consistent art style across all expressions
- Clear emotional distinction between each
- Grid layout with labels`,
  },
  {
    id: 'outfit-variations',
    name: '服装变体图',
    description: '同一角色的多套服装设计',
    content: `Create a character outfit variation sheet showing the same character in different outfits:
- Casual everyday wear
- Formal/Business attire
- Athletic/Sportswear
- Sleepwear/Loungewear
- Special occasion/Party outfit

Requirements:
- Full body view for each outfit
- Consistent character appearance across all variations
- Clean presentation with outfit labels
- Professional fashion design reference style`,
  },
  {
    id: 'action-poses',
    name: '动作姿势图',
    description: '角色动态动作参考',
    content: `Create a character action pose reference sheet showing dynamic poses:
- Running/Sprinting
- Jumping/Leaping
- Fighting stance
- Sitting/Resting
- Reaching/Grabbing
- Falling/Tumbling

Requirements:
- Dynamic and expressive poses
- Show motion and energy
- Consistent character design
- Clean background for easy reference`,
  },
];

export interface WorkspaceNode {
  id: string;
  type: WorkspaceNodeType;
  name: string;
  position: { x: number; y: number };
  data: {
    // Common fields
    prompt: string;
    status?: 'idle' | 'pending' | 'processing' | 'completed' | 'failed';
    errorMessage?: string;
    
    // Image/Video node fields
    modelId?: string;
    aspectRatio?: string;
    duration?: string;
    imageSize?: string;
    outputUrl?: string;
    outputType?: 'image' | 'video';
    generationId?: string;
    revisedPrompt?: string;
    uploadedImages?: string[]; // User uploaded reference images (base64 or URLs)
    
    // Chat node fields
    chatModelId?: string;
    chatMessages?: Array<{ role: 'user' | 'assistant'; content: string }>;
    chatOutput?: string; // The generated text output
    inputImages?: string[]; // URLs of input images from connected nodes
    
    // Prompt template node fields
    templateId?: string;
    templateOutput?: string; // The selected template content
  };
}

export interface WorkspaceEdge {
  id: string;
  from: string;
  to: string;
}

export interface WorkspaceData {
  nodes: WorkspaceNode[];
  edges: WorkspaceEdge[];
}

export interface Workspace {
  id: string;
  userId: string;
  name: string;
  data: WorkspaceData;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}
