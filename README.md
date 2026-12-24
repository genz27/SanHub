# SanHub

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-14-black?style=flat-square&logo=next.js" alt="Next.js" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript" alt="TypeScript" />
  <img src="https://img.shields.io/badge/UI-Vercel_dark-111111?style=flat-square" alt="Vercel dark UI" />
  <img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="License" />
</p>

<p align="center">
  自托管图片与视频生成平台
</p>

## 使用

1. 管理员在 `/admin/image-channels` 或 `/admin/video-channels` 添加渠道，选择厂商、填写 API Base URL 和密钥。
2. 点击「导入模型 → 拉取完整模型列表」，搜索并勾选模型。列表包含服务端返回的全部 ID，非媒体项会标注。也可按官方 ID 手工添加。
3. 在模型编辑页设置图片单价或不同时长的视频积分。模型专用地址和密钥分别覆盖渠道默认值。
4. 用户通过 `/create` 选择图片或视频，填写提示词，可按模型能力添加参考图。历史作品在 `/history` 查看和下载。

前台只开放图片、视频两种创作入口。工作区、广场、角色卡、抽卡及聊天入口已隐藏。保留账号设置、积分、用户、邀请码、卡密、历史、公告和存储管理。已有数据不自动转换或清除。

## 技术栈

| 类别 | 技术 |
|------|------|
| 框架 | Next.js 14 App Router |
| 语言 | TypeScript |
| 样式 | Tailwind CSS，默认深色 |
| 认证 | NextAuth.js Credentials |
| 数据库 | SQLite 或 MySQL |
| 对象存储 | 本地 `data/media`、PicUI、S3 兼容 |
| 部署 | Docker / Vercel |

视频任务通过常驻 Node.js 进程异步处理。部署时请保证进程生命周期和持久化存储可覆盖生成耗时。进程中断后没有自动续跑机制，请核对上游任务和积分再处理，避免重复计费。

## 快速开始

### Docker

```bash
git clone https://github.com/genz27/sanhub.git
cd sanhub
docker-compose up -d
```

访问 http://localhost:3000

| 项目 | 值 |
|------|-----|
| 默认管理员邮箱 | `admin@sanhub.local` |
| 默认管理员密码 | `sanhub123` |

首次登录后立刻改密码。

```bash
docker-compose logs -f
docker-compose down
docker-compose up -d --build
```

域名访问时在 `docker-compose.yml` 里设置：

```yaml
environment:
  - NEXTAUTH_URL=https://your-domain.com
  - ADMIN_EMAIL=admin@example.com
  - ADMIN_PASSWORD=your-secure-password
```

本地 `localhost:3000` 不需要 `NEXTAUTH_URL`。

### 本地开发

```bash
git clone https://github.com/genz27/sanhub.git
cd sanhub
npm install
cp .env.example .env.local
npm run dev
```

`.env.local` 至少设置 `NEXTAUTH_SECRET`，以及首次管理员 `ADMIN_EMAIL` / `ADMIN_PASSWORD`。首次启动会建库并创建管理员。

## 数据库

| 类型 | 适用 |
|------|------|
| SQLite | 默认，开发或单机 |
| MySQL | 生产、多实例 |

```env
DB_TYPE=sqlite

# DB_TYPE=mysql
MYSQL_HOST=localhost
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=password
MYSQL_DATABASE=sanhub
```

仍兼容旧的 `DB_HOST` / `DB_USER` / `DB_NAME` 别名。

## 渠道和厂商协议

| 后台协议 | 默认 API Base URL | 生成方式 |
|---|---|---|
| [Meta Muse](https://dev.meta.ai/docs/overview) | `https://api.meta.ai/v1` | 图片生成与编辑、视频创建均为 JSON。通过任务 ID 查询视频并下载 MP4 |
| [OpenAI Images](https://developers.openai.com/api/docs/models) | `https://api.openai.com/v1` | 图片生成使用 JSON，编辑使用 multipart。示例 `gpt-image-2.6-sunburst` |
| Google Gemini API | `https://generativelanguage.googleapis.com/v1beta` | Nano Banana 3 与 Omni 调用 Interactions，其他适用的图片模型调用 generateContent |
| [Google Cloud](https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3?hl=zh-cn) | `https://aiplatform.googleapis.com/v1/projects/PROJECT_ID/locations/global` | Nano Banana 3 调用 generateContent，Omni 使用 Interactions，Veo 使用长任务接口 |
| xAI Grok | `https://api.grok.com/v1` | 图片生成与编辑、视频异步任务 |
| ModelScope | `https://api-inference.modelscope.cn/v1` | 图片生成与任务查询。编辑模型的参考图需要可用的图片存储桶 |
| Gitee AI | `https://ai.gitee.com/v1` | 图片生成 |

- 示例与账号实际可用列表分开展示。Google 列表按页拉取，Google Cloud 来自发布商目录，具体可用性还取决于项目和区域。无法判定能力的 ID 须根据厂商文档核实。单次最多导入 200 项，同渠道已有 ID 跳过。
- 自定义地址可含代理路径前缀。填写服务根地址或版本根地址，勿附带完整操作路径、查询参数或密钥。使用可信 HTTPS 地址。密钥保存在服务端数据库中，管理员响应只返回是否已配置。Google Gemini API 使用 `x-goog-api-key`，其他协议通过 Bearer 认证。
- Google Cloud 需替换 `PROJECT_ID`，使用有效的 OAuth Access Token，过期后需更新。`gemini-nano-banana-3` 仅在 `locations/global` 可用。Veo 请按所在区域设置端点，例如 `https://us-central1-aiplatform.googleapis.com/v1/projects/PROJECT_ID/locations/us-central1`。
- 多个 Key 用英文逗号分隔，列表按密钥取并集，生成时按请求轮换。建议仅合并模型权限一致的 Key。不同账号权限可用独立渠道或模型密钥。一次创建及后续轮询沿用同一 Key。
- [OpenAI 已关闭 Sora 2 和 Videos API](https://developers.openai.com/api/docs/guides/video-generation)。历史 Videos 格式只适用于用户自行提供且仍实现该协议的服务。旧的聊天转图片或视频渠道不再接收新任务，需新建对应的厂商原生渠道，不会自动换厂商或改写模型 ID。

## 数据库与性能验证

站内提交在同一事务完成积分预扣、当日限额检查和任务写入。失败或取消通过条件写入和退款事务结算。SQLite 使用 WAL 和异步锁重试，MySQL 复用连接池并在单连接完成事务。本地视频按流保存，支持 Range 和 ETag。创作页和历史页仅在存在活动任务且页面可见时轮询。

| 命令 | 验证范围 |
|---|---|
| `npm run type-check`、`npm run lint` | 静态检查 |
| `node --test scripts/verify-native-media.cjs` | 模拟厂商、SQLite 事务和锁、模拟 MySQL 连接、媒体读取与缓存 |
| `node -r ./scripts/load-typescript.cjs scripts/verify-image-sizing.ts` | 图片尺寸 |
| `node scripts/bench-media.cjs` | 缓存失效微基准及 SQLite 锁竞争。可传入变更前快照的 `files` 目录作同机对照 |

基准使用隔离测试库，不包含上游排队、推理、网络或真实生产负载。缓存为进程内缓存，多实例之间依赖过期时间刷新。

## 图床

| 方式 | 说明 |
|------|------|
| PicUI | 后台配置 Token 后上传，返回 URL |
| S3 兼容 | 通过 `/cache/s3` 读回，支持 path prefix |
| 本地文件 | `./data/media/` |
| Data URL | 上传失败时的回退 |

## 目录

```
sanhub/
├── app/
│   ├── (auth)/                 # login / register
│   ├── (dashboard)/            # create, history, settings
│   ├── (editor)/workspace/     # legacy editor, redirected
│   ├── admin/                  # users, channels, site, billing
│   └── api/                    # app and OpenAI-compatible v1
├── components/
│   ├── generator/              # image / video studio
│   ├── history/                # gallery and lightbox
│   ├── workspace/              # legacy editor nodes
│   └── layout/                 # sidebar, dashboard shell
├── lib/
│   ├── db/                     # sliced reads/writes, no mega barrel on hot paths
│   ├── image-*.ts              # image adapters, loaded per channel
│   └── site-config.ts          # public site copy
├── data/                       # sqlite + local media
└── types/
```

## 环境变量

完整列表见 [.env.example](./.env.example)。渠道密钥也可以只在管理后台配置。

## API

对外服务使用 `/api/v1`，设置独立的 `V1_API_KEY` 后可用。详见 [模型与视频 API](./API_V1_DOCUMENTATION.md) 和 [图片 API](./IMAGE_API.md)。该密钥具有服务级调用权限，产生厂商费用，独立于站内个人积分，请勿下发给浏览器。

## 许可证

[MIT License](./LICENSE)

---

<p align="center">
  <a href="https://github.com/genz27">genz27</a>
</p>
