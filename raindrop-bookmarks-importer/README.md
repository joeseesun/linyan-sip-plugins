# Raindrop 书签与划线导入器（`raindrop-bookmarks-importer`）

作者：林砚舟（`linyan-dev`） · 协议：`sip-plugin/v2` · 能力：`importer`

将你在 Raindrop.io 收藏的网页书签、摘要、标签及已有划线批量/增量导入 Sip 的订阅流与知识本。重复执行自动幂等去重，下次继续从下一页游标导入。

## 权限说明
- 允许访问域名：仅 `api.raindrop.io`
- 局域网访问：关闭
- 本地文件权限：无
- 密钥：`raindropToken`（仅加密保存于本机）
