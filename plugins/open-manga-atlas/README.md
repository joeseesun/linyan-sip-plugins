# MangaDex 开放漫画图谱 (`open-manga-atlas`)

- 作者：林砚舟（`linyan-dev`）
- 协议：`sip-plugin/v2.2`（`comic` 能力）
- 许可：MIT

## 功能

- 接入 **MangaDex Public Open API**（`https://api.mangadex.org`）
- 支持热门与最新更新浏览、关键词检索、多语言章节回退（默认 `zh` → `zh-hk` → `en` → `ja`）
- 支持 `dataSaver` 省流量压缩图切换
- 默认分级限制为 `safe` 与 `suggestive`
- 域名权限最小化：`api.mangadex.org`、`uploads.mangadex.org`、`*.mangadex.network`

## 配置项

| 字段 | 说明 |
| --- | --- |
| `language` | 首选章节语言（`zh` / `zh-hk` / `en` / `ja`） |
| `dataSaver` | 是否开启 MangaDex@Home 省流量压缩模式 |
| `contentRating` | 默认 `safe` + `suggestive`，可收紧为仅 `safe` |

## 声明与责任

本插件仅调用 MangaDex 公开 API 获取元数据与开放章节索引，不绕过任何访问控制或付费限制。请遵守 MangaDex API 使用条款及当地版权法规。
