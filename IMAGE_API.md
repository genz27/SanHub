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

必填 `model` 和 `prompt`，单次一张。可选 `size` 依模型配置映射画面比例或像素尺寸，`quality` 用于支持该参数的 OpenAI 图片模型。厂商可用的尺寸、质量和编辑能力各不相同。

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

也可以提交 JSON，使用 `images` 数组，例如 `[{"image_url":"https://example.org/photo.png"}]`。支持 PNG、JPEG 和 WebP，每张上限 10 MiB。默认导入的编辑模型支持一张参考图。上传私密素材前请确认渠道和存储位置可信。

## 读取结果

成功返回 `created` 和 `data` 数组。指定 `response_format=b64_json` 时读取 `data[0].b64_json`。指定 `response_format=url` 时访问 `data[0].url` 并携带服务密钥。默认按上游结果返回 Base64 或外部地址，绝不返回内部文件路径。访问其他域名的厂商地址时不要附带本站密钥。

```bash
curl "$IMAGE_CONTENT_URL" -H "Authorization: Bearer $V1_API_KEY" -L -o result.png
```

以上下载命令只用于本站返回的 `/api/v1/images/{id}/content` 链接。
