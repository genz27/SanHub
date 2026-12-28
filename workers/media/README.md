# 私有 R2 媒体交付

浏览器继续请求同源媒体地址。Worker 每次向 SanHub 校验会话或 V1 API Key，应用核对账号、作品和桶的权限后，返回带签名的 204 响应。Worker 校验响应和本次请求的随机值，从私有 R2 或独立的边缘缓存读取文件。客户端拿不到对象指针和签名。原片、Range 和下载均可流式传输。

## 配置约定

| 位置 | 配置 | 含义 |
| --- | --- | --- |
| 应用 | `R2_EDGE_ACCOUNT_ID` | R2 标准端点的账户 ID |
| 应用和 Worker | `R2_EDGE_BUCKET` | 绑定的私有桶名 |
| 应用和 Worker Secret | `R2_EDGE_SECRET` | 双方共享的独立随机密钥，至少 32 字符 |
| Worker | `MEDIA_HOST` | 站点主机名，不含协议和路径 |
| Worker | `MEDIA` | 指向同一个私有桶的 R2 binding |

入口是 `index.mjs`，同时上传 `deliver.mjs`。使用现有代理域名的 Worker Routes，关闭 workers.dev 和预览地址。路由覆盖 HTTPS 下的 `/api/media/*`、`/api/v1/images/*` 和 `/api/v1/videos/*`。非 content 的 V1 路径透传。应用未配置上述三个变量时沿用原读取方式。启用后，匹配的 R2 请求缺少有效的边缘签名时会拒绝服务。

## 媒体与缓存

- 新结果写入时生成同桶 `.preview.jpg`。已有结果应先补齐派生图片。参考图读取原件。预览失败时保留原件，浏览时不会从应用重取大文件。
- 不超过 8 MiB 的完整图片可进入独立缓存。命中时再次核验授权和对象版本，预览同时核验原件。响应头 `X-SanHub-Delivery: r2-edge` 标识交付路径，`X-SanHub-Media` 为 `HIT` 或 `MISS`。
- 视频分段直接从 R2 读取。浏览权限不因缓存而延长。生成时的供应商传输、保存素材、显式 Base64 响应和非 R2 存储仍走各自的处理流程。

离线验证可用 `node --test scripts/verify-r2-*.cjs`。
