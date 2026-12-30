# Webhook 推送

作者：林砚舟（`linyan-dev`） · 独立社区插件（`sip-plugin/v2`）

只需粘贴 **1 个 Webhook 链接**，就能把 Sip 里读到的好文章、划线金句、批注和读书笔记一键推送到飞书群、企业微信、钉钉、Flomo、Slack、Discord 或 n8n / Zapier / 飞书自动化流。

## 15 秒配置飞书群机器人

1. 打开目标飞书群 → 右上角 **设置 → 群机器人 → 添加机器人 → 自定义机器人**。
2. 名称随意（例如「细品阅读同步」），复制生成的 Webhook 地址。
   - 若勾选了「自定义关键词」（例如填了 `细品`），在插件设置里的「关键词 / 标签前缀」填入同一个词即可。
3. 回到 Sip 的插件设置，粘贴地址到 **Webhook 地址**，点击 **测试连接**，群里收到测试卡片后再点 **保存并完成**。

## 其他平台同样粘贴即用

- **企业微信群机器人**：自动识别 `qyapi.weixin.qq.com`，发送 Markdown 消息。
- **钉钉群机器人**：自动识别 `oapi.dingtalk.com`，发送 Markdown 卡片（如启用关键词校验请填写关键词）。
- **Flomo 浮墨笔记**：自动识别 `flomoapp.com`，默认附加 `#Sip` 标签。
- **Slack / Discord**：自动识别域名，发送带标题链接与摘要的富文本 / Embed 卡片。
- **通用 JSON（飞书捷径 / n8n / Zapier / Make / 自建局域网服务）**：发送结构化 JSON（包含 `title`、`url`、`author`、`tags`、`quoteOrig`、`quoteZh`、`note`、`highlights`、`markdown`、`text`、`sentAt`）。

## 在 Sip 中怎么用

- **单篇文章**：打开文章 → 右上角「更多」→ **Webhook 推送**。
- **单条划线**：知识本任意划线卡片底部 → **Webhook 推送**（多导出插件时点「导出」选择）。
- **全部划线批量推送**：知识本 → 右上角「导出」→ **Webhook 推送**（全平台均采用整条截断与清晰排版，保留每条划线的来源标题与链接：飞书 Card 2.0、企业微信灰字分层 Markdown、钉钉 Markdown、Flomo 纯净段落、Slack Block Kit、Discord Embed Fields 与通用结构化 JSON）。
- **整本书笔记**：电子书阅读器 → 右上角「更多」→ **Webhook 推送**。

## 隐私与安全

- 插件不经过任何第三方中转服务器，数据只从你的本机直接发送到你填写的 Webhook 地址。
- Webhook 地址作为 `secret` 加密保存在本机隔离文件中，执行日志自动脱敏。
