# SanHub 媒体 API

## 访问方式

以站点地址加 `/api/v1` 作为 Base URL。服务端优先读取 `V1_API_KEY`，兼容已有的 `API_KEY`，两者均为空时拒绝访问。每次请求需带 `Authorization: Bearer <key>`，包括内容下载。请为服务配置对外可访问的 `NEXTAUTH_URL`。

服务密钥可以调用后台启用的模型，任务归入独立的服务记录。服务调用不会扣除网页登录账号的积分，也不受个人每日额度限制。请仅在可信服务端使用并设置上游支出限制。厂商密钥由管理员在渠道或模型上配置，调用方无法传入目标地址或改写认证。

## 接口

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/models` | 本站启用的图片和视频模型 |
| POST | `/images/generations` | [生成一张图片](./IMAGE_API.md) |
| POST | `/images/edits` | [用参考图编辑](./IMAGE_API.md) |
| GET | `/images/{id}/content` | 读取图片结果 |
| POST | `/videos` | 创建视频任务 |
| GET | `/videos/{id}` | 查询视频任务 |
| GET | `/videos/{id}/content` | 获取完成的视频 |

`GET /models` 返回 `object: "list"` 和 `data` 数组。每项的 `id` 用于提交，`owned_by` 为渠道协议，`type` 是 `image` 或 `video`。同一个厂商 ID 若绑定多个渠道，则使用各自的本地模型 ID 区分。禁止通过近似名称切换模型。后台「导入模型」才会向厂商拉取完整目录。

## 视频

```bash
curl "$BASE_URL/api/v1/models" -H "Authorization: Bearer $V1_API_KEY"

curl "$BASE_URL/api/v1/videos" \
  -H "Authorization: Bearer $V1_API_KEY" \
  -H "Idempotency-Key: $REQUEST_ID" \
  -H "Content-Type: application/json" \
  -d '{"model":"muse-video-2.0","prompt":"A slow pan across a rocky shoreline","seconds":"8","size":"1280x720"}'

curl "$BASE_URL/api/v1/videos/$VIDEO_ID" -H "Authorization: Bearer $V1_API_KEY"
curl "$BASE_URL/api/v1/videos/$VIDEO_ID/content" -H "Authorization: Bearer $V1_API_KEY" -L -o clip.mp4
```

提交支持 JSON 和 multipart。必填 `model`、`prompt`。`seconds` 只能选模型已经定价的整秒数。`size` 可用 `1280x720` 或 `720x1280` 选择横竖屏。Muse Video 2 还支持 `960x720`、`720x960`、`720x720` 和 `1680x720`，时长范围为 4–30 秒。其他模型的实际像素由厂商决定。此服务接口支持单个 `input_reference` 图片文件或图片 Data URL。多图和参考视频请在创作页按所选模型添加。

首次提交返回 201，`id` 为本站任务 ID。状态按 `queued`、`in_progress`、`completed` 或 `failed` 返回。请以数秒间隔查询，对 429、503 使用退避。只有完成后才能下载。内容接口校验服务密钥和任务归属后直接返回媒体流。本地文件和私有桶支持 Range、If-None-Match 和 If-Range。

## 重复请求与错误

- 为同一次逻辑提交复用一个 `Idempotency-Key`。可用字符为字母、数字、点、下划线、冒号、短横线，最长 128 个字符。每次新创作应生成新值，包括更换参考图时。去重以服务账号、媒体类别和该值为范围，依赖原任务记录保留。
- 重复视频请求返回已有任务。图片任务已完成时可取回结果，进行中或失败时返回 409。改变提示词、模型或主要参数后复用同一键也会返回 409。无幂等键的请求会分别创建任务。
- 400 表示请求参数或模型无效，401 表示服务认证失败，404 表示该服务下找不到资源，409 表示结果暂不可取或请求冲突，502 表示上游或内容处理失败。
- 旧 `POST /chat/completions` 已关闭并返回 410。视频创建仅提供异步方式。后台实际发出的请求按厂商原生协议构造，详见 [渠道配置](./README.md)。
