# SanHub

SanHub 是一个自托管的 AI 图片与视频创作平台。写好提示词，选一个模型，上传需要的参考素材，就能在同一页生成图片和视频。切换模型时，提示词和上方的作品都留在原处。

[创作流程](#创作流程) · [模型与渠道](#模型与渠道) · [历史与存储](#历史与存储) · [接口文档](#接口文档)

![SanHub 创作页。图片和视频按原比例排列，底部为模型、素材、提示词与生成参数](docs/screenshots/studio.png)

## 创作流程

<img src="docs/screenshots/mobile.png" alt="手机端的 Nano Banana 3 创作界面" width="230" align="right">

**从一张图开始。** 在模型列表中选择图片模型，输入描述。可以粘贴参考图、拖入文件，或将已完成的图片用作新任务的参考图。

**让画面动起来。** 选择视频模型，按模型能力添加参考图或视频。每次上传的参考图和视频合计最多 100 MB（100,000,000 字节）。部分模型的内嵌素材上限更低，具体格式、时长和容量见「素材要求」。创作页只展示当前模型可用的比例、分辨率、质量和已定价时长。

**边生成边对比。** 图片与视频共用结果区。卡片按相同高度排列，宽度随作品比例变化。点击可以查看大图或播放视频。展开高级选项，开启「保留输入」即可重复使用当前提示词和素材。

**先看费用再提交。** 生成按钮旁显示本次积分。图片按张计费，视频按时长计费。提交时同时记录任务并预扣积分，失败或取消按任务状态结算，避免重复退款。

<br clear="right">

## 模型与渠道

管理员可以按厂商选择原生协议，自定义 API 地址和密钥。导入时可以拉取账号模型列表、搜索模型 ID、批量添加，也可为单个模型设置独立地址、密钥和价格。模型是否可用取决于账号权限、服务区域与厂商的在售状态。

| 厂商 | 图片 | 视频 |
| --- | --- | --- |
| Meta | [Muse Image 2 / 1](https://dev.meta.ai/docs/muse-image#size) | [Muse Video 2](https://dev.meta.ai/docs/muse-video) |
| OpenAI | [GPT Image 2、2.5 和 2.6](https://developers.openai.com/api/docs/guides/image-generation) | — |
| Google Gemini API | [Nano Banana 系列](https://aistudio.google.com/docs/image-generation) | Gemini Omni |
| Google Cloud | [Nano Banana 3](https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3?hl=zh-cn)、2.1、Flash Image、Pro Image | Gemini Omni、Veo 3.1 |
| xAI | Grok Imagine Image | Grok Imagine Video |
| ModelScope、Gitee AI | 按渠道导入可用的生图模型 | — |

同一个比例在不同模型里可能对应不同像素。例如 Muse Image 2 可提交精确宽高，GPT Image 的自定义宽高需为 16 的倍数，Nano Banana 支持的分辨率档位则由型号和所用接口决定。后台保留已配置的时长价格，新增时长需先定价。

## 历史与存储

可按图片或视频筛选作品，按提示词或模型检索，查看详情、下载原件或批量清理。切换到其他标签页时暂停任务轮询。没有进行中的任务时，页面停止轮询。

![历史记录中的缩略图、视频预览、搜索和下载](docs/screenshots/history.png)

**本地存储**保留生成文件的原件。列表按需读取缩略图，合并同时到达的相同提帧请求，不在磁盘写入预览副本。

**对象存储**支持 Cloudflare R2、Amazon S3 和兼容 S3 的私有桶。作品、下载及参考素材经过身份与归属校验。切换保存位置后，已启用的旧桶仍可用于读取历史文件。

<details>
<summary>查看存储桶设置</summary>

![网站配置中的本地存储与 Cloudflare R2、Amazon S3、S3 兼容选项](docs/screenshots/storage.png)

</details>

后台还提供账号、积分、邀请码、兑换码、生成记录、用量统计和公告管理。数据库使用 PostgreSQL，事务、连接池和按用户建立的索引覆盖任务提交、结算和历史查询。

## 接口文档

- [模型列表与视频生成](API_V1_DOCUMENTATION.md)
- [图片生成与编辑](IMAGE_API.md)

服务接口使用独立的 `V1_API_KEY`。这类调用会产生厂商费用，独立于站内个人积分，密钥应留在服务端。

截图来自本地演示账号。示例照片来自 [Unsplash](https://unsplash.com/license)，视频预览使用 [MDN 花朵示例](https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4)。页面中的模型名称和积分用于展示操作流程。

[MIT License](LICENSE)
