# 私有 R2 媒体交付

创作页、历史页和管理页在列表或任务接口中获取 R2 临时地址。服务端批量核对当前账号和作品归属，浏览器直连 R2 读取预览、原图、视频和参考素材。下载使用单独签名的附件地址。视频拖动直接向 R2 发起 Range 请求。

签名从当前分钟开始计算，有效期为 900 秒。页面在到期前通过 `POST /api/user/media-links` 批量续签，每次最多 100 个作品 ID。持有者在签名失效前可以读取对应对象，退出账号、禁用账号或删除作品记录不会立即撤销已经发出的地址。续签会重新检查权限。请勿记录完整 URL，也不要将其写入数据库、草稿或模型输入。

旧的同源地址和 V1 内容接口继续使用 Worker。Worker 向 SanHub 校验会话或 V1 API Key，应用核对权限后返回带签名的 204 响应。Worker 校验签名和本次请求的随机值，再从私有 R2 或独立的边缘缓存读取文件。

## 配置约定

| 位置 | 配置 | 含义 |
| --- | --- | --- |
| 应用 | `R2_EDGE_ACCOUNT_ID` | R2 标准端点的账户 ID |
| 应用和 Worker | `R2_EDGE_BUCKET` | 绑定的私有桶名 |
| 应用和 Worker Secret | `R2_EDGE_SECRET` | 双方共享的独立随机密钥，至少 32 字符 |
| Worker | `MEDIA_HOST` | 站点主机名，不含协议和路径 |
| Worker | `MEDIA` | 指向同一个私有桶的 R2 binding |

将 R2 桶的 CORS 来源限定为站点的 HTTPS Origin，允许 GET、HEAD 和 Range 等读取请求头，并暴露 Content-Range、Content-Disposition 和 ETag 等响应头。保持公共访问关闭。站点的内容安全策略需要允许从 R2 账户端点读取图片、视频和下载文件。

入口是 `index.mjs`，同时上传 `deliver.mjs`。使用现有代理域名的 Worker Routes，关闭 workers.dev 和预览地址。路由覆盖 HTTPS 下的 `/api/media/*`、`/api/v1/images/*` 和 `/api/v1/videos/*`。非 content 的 V1 路径透传。应用未配置上述三个变量时沿用原读取方式。启用后，匹配的 R2 请求缺少有效的边缘签名时会拒绝服务。

## 媒体与缓存

- 新结果写入时生成同桶 `.preview.jpg`。已有结果应先补齐派生图片。参考图读取原件。预览失败时保留原件，浏览时不会从应用重取大文件。
- 经兼容路由读取时，不超过 8 MiB 的完整图片可进入 Worker 独立缓存。命中时再次核验授权和对象版本，预览同时核验原件。响应头 `X-SanHub-Delivery: r2-edge` 标识兼容路径，`X-SanHub-Media` 为 `HIT` 或 `MISS`。R2 直链不经过该缓存。
- 视频分段直接从 R2 读取。浏览权限不因缓存而延长。生成时的供应商传输、保存素材、显式 Base64 响应和非 R2 存储仍走各自的处理流程。

离线验证可用 `npm run test:media`。
