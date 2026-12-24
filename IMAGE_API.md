# SanHub 图片 API

请先查看 [服务认证、模型列表与幂等规则](./API_V1_DOCUMENTATION.md)。下例的 `BASE_URL` 为站点地址，`MODEL_ID` 取自 `GET /api/v1/models` 中的图片项。

## 生成

```bash
curl "$BASE_URL/api/v1/images/generations" \
  -H "Authorization: Bearer $V1_API_KEY" \
  -H "Idempotency-Key: $REQUEST_ID" \
  -H "Content-Type: application/json" \
  -d "{\"model\":\"$MODEL_ID\",\"prompt\":\"A ceramic cup in morning light\",\"size\":\"1024x1024\",\"response_format\":\"b64_json\"}"
```

必填 `model` 和 `prompt`，单次一张。可选 `size` 按模型接收比例或像素尺寸。Muse Image 2、GPT Image 2 系列和 Google Cloud Nano Banana 3 可传入符合各自限制的像素宽高。选择自定义像素时请省略 `aspect_ratio` 和 `image_size`。Google 的预设用 `aspect_ratio` 和 `image_size` 组合，例如 `16:9` 和 `2K`。支持的 GPT Image 及 Grok Imagine Image 型号可以指定 `quality`。

## 编辑

```bash
curl "$BASE_URL/api/v1/images/edits" \
  -H "Authorization: Bearer $V1_API_KEY" \
  -H "Idempotency-Key: $EDIT_REQUEST_ID" \
  -F "model=$MODEL_ID" \
  -F "prompt=Change the background to a quiet library" \
  -F "image=@reference.png" \
  -F "response_format=url"
```

也可以提交 JSON，使用 `images` 数组，例如 `[{"image_url":"https://example.org/photo.png"}]`。支持 PNG、JPEG 和 WebP，单图通常上限 10 MiB，Cloud 2.5 Flash Image 单图上限 7 MiB。多图可重复上传 `image` 字段，Muse Image 2 最多 10 张，GPT Image 最多 16 张。上传私密素材前请确认渠道和存储位置可信。

## 读取结果

成功返回 `created` 和 `data` 数组。指定 `response_format=b64_json` 时读取 `data[0].b64_json`。指定 `response_format=url` 时访问 `data[0].url` 并携带服务密钥。默认返回 Base64 或经鉴权的本站内容地址。服务端保管存储桶和上游地址。

```bash
curl "$IMAGE_CONTENT_URL" -H "Authorization: Bearer $V1_API_KEY" -L -o result.png
```

以上下载命令只用于本站返回的 `/api/v1/images/{id}/content` 链接。
