# Komga / Kavita 私有漫画库 (`komga-kavita-comic`)

- 作者：林砚舟（`linyan-dev`）
- 协议：`sip-plugin/v2.2`（`comic` 能力）
- 许可：MIT

## 功能

- 支持自建 **Komga**（REST API `/api/v1/series`、`/api/v1/series/{id}/books`、`/api/v1/books/{id}/pages`）与 **Kavita**（`/api/Plugin/authenticate`、`/api/Series/all-v2`、`/api/Series/volumes`、`/api/Reader/get-chapter-info`）
- 支持浏览、排序、搜索、系列详情、章节列表与逐页读取
- 通过 `defaultHeaders` / `coverHeaders` 传递鉴权头，由 Sip 本机票据代理安全拉取私有封面与原图
- 支持 API Key（推荐）或账号密码登录，兼容局域网 NAS 地址

## 配置项

| 字段 | 说明 |
| --- | --- |
| `serverType` | `komga` 或 `kavita` |
| `serverUrl` | 自建服务地址（`http://` 或 `https://`） |
| `username` | 用户名（使用 API Key 时可留空） |
| `password` | 密码（加密保存，使用 API Key 时可留空） |
| `apiKey` | Komga `X-API-Key` 或 Kavita `Auth Key`（加密保存） |

## 声明与责任

本插件仅连接用户本人提供的自建漫画服务器地址，不内置任何第三方漫画源或版权内容。请确保你对所访问的藏书拥有合法使用权。
