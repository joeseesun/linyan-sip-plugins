// Community sip-plugin/v2 exporter: 飞书 / Webhook 一键推送
// Author: 林砚舟 (linyan-dev) · MIT License
// Runs inside Sip's isolated Boa JS sandbox. Zero third-party relays.

var PLATFORM_LABELS = {
  feishu: "飞书 / Lark",
  wecom: "企业微信",
  dingtalk: "钉钉",
  flomo: "Flomo",
  slack: "Slack",
  discord: "Discord",
  generic: "Webhook",
};

var MAX_BODY_CHARS = 1200;
var MAX_BATCH_ITEMS = 30;
var MAX_WECOM_BYTES = 3800;

function trim(val) {
  return String(val == null ? "" : val).trim();
}

function getWebhookUrl(ctx) {
  var settings = (ctx && ctx.settings) || {};
  var url = trim(settings.webhookUrl);
  if (!url) {
    throw new Error("请先填写 Webhook 地址");
  }
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Webhook 地址必须以 https:// 或 http:// 开头");
  }
  return url;
}

function detectPlatform(url, configured) {
  var manual = trim(configured).toLowerCase();
  if (manual && manual !== "auto" && PLATFORM_LABELS[manual]) {
    return manual;
  }
  var lower = String(url || "").toLowerCase();
  if (lower.indexOf("open.feishu.cn/open-apis/bot/") !== -1 || lower.indexOf("open.larksuite.com/open-apis/bot/") !== -1) {
    return "feishu";
  }
  if (lower.indexOf("qyapi.weixin.qq.com") !== -1) {
    return "wecom";
  }
  if (lower.indexOf("oapi.dingtalk.com") !== -1) {
    return "dingtalk";
  }
  if (lower.indexOf("flomoapp.com") !== -1) {
    return "flomo";
  }
  if (lower.indexOf("hooks.slack.com") !== -1) {
    return "slack";
  }
  if (lower.indexOf("discord.com/api/webhooks") !== -1 || lower.indexOf("discordapp.com/api/webhooks") !== -1) {
    return "discord";
  }
  return "generic";
}

function utf8ByteLength(str) {
  var s = String(str || "");
  var bytes = 0;
  for (var i = 0; i < s.length; i++) {
    var code = s.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function truncateUtf8Bytes(str, maxBytes) {
  var s = String(str || "");
  if (utf8ByteLength(s) <= maxBytes) return s;
  var out = "";
  var used = 0;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    var code = s.charCodeAt(i);
    var cost = 3;
    if (code <= 0x7f) {
      cost = 1;
    } else if (code <= 0x7ff) {
      cost = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      ch = s.slice(i, i + 2);
      cost = 4;
      i += 1;
    }
    if (used + cost > maxBytes - 12) {
      return out + "\n…（内容过长已截断）";
    }
    out += ch;
    used += cost;
  }
  return out;
}

function truncateChars(str, limit) {
  var s = trim(str);
  if (s.length <= limit) return s;
  return s.slice(0, limit).trim() + "…";
}

function safeHttpUrl(raw) {
  var u = trim(raw);
  return /^https?:\/\//i.test(u) ? u : "";
}

function buildTitle(item, settings) {
  var base = trim(item && item.title) || "Sip · 细品阅读摘录";
  var prefix = trim(settings && settings.keywordPrefix);
  if (prefix && base.indexOf(prefix) === -1) {
    return prefix + " · " + base;
  }
  return base;
}

function formatTags(tags, prefix, fallbackTag) {
  var out = [];
  var seen = {};
  var pushTag = function (raw) {
    var clean = trim(raw).replace(/^#+/, "").replace(/\s+/g, "-");
    if (!clean) return;
    var key = clean.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push("#" + clean);
  };
  if (fallbackTag) pushTag(fallbackTag);
  if (prefix) pushTag(prefix);
  if (Array.isArray(tags)) {
    for (var i = 0; i < tags.length && out.length < 8; i++) {
      pushTag(tags[i]);
    }
  }
  return out;
}

function buildQuoteBlock(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map(function (line) { return "> " + line; })
    .join("\n");
}

function buildMarkdownSections(item, settings, includeTitle) {
  var lines = [];
  var title = buildTitle(item, settings);
  var url = safeHttpUrl(item && item.url);
  var author = trim(item && item.author);
  var includeBody = Boolean(settings && settings.includeBody);

  if (includeTitle) {
    lines.push("### " + title);
  }
  var meta = [];
  if (author) meta.push("作者：" + author);
  if (url && !includeTitle) meta.push("[查看原文](" + url + ")");
  if (meta.length > 0) {
    lines.push(meta.join(" · "));
  }

  if (item && item.quoteOrig) {
    lines.push(buildQuoteBlock(item.quoteOrig));
  }
  if (item && item.quoteZh) {
    lines.push(buildQuoteBlock(item.quoteZh));
  }
  if (item && item.note) {
    lines.push("**批注**\n" + trim(item.note));
  }

  if (item && Array.isArray(item.highlights) && item.highlights.length > 0) {
    var hLimit = Math.min(item.highlights.length, MAX_BATCH_ITEMS);
    var hLines = [];
    for (var i = 0; i < hLimit; i++) {
      var hl = item.highlights[i] || {};
      var piece = [];
      if (hl.quoteOrig) piece.push(buildQuoteBlock(trim(hl.quoteOrig)));
      if (hl.quoteZh) piece.push(buildQuoteBlock(trim(hl.quoteZh)));
      if (hl.note) piece.push(trim(hl.note));
      if (piece.length > 0) hLines.push(piece.join("\n"));
    }
    if (hLines.length > 0) {
      lines.push("**划线与笔记（" + hLines.length + "）**\n\n" + hLines.join("\n\n"));
    }
    if (item.highlights.length > MAX_BATCH_ITEMS) {
      lines.push("_其余 " + (item.highlights.length - MAX_BATCH_ITEMS) + " 条未展开，避免单条消息过长。_");
    }
  }

  if (includeBody && item && item.markdown) {
    lines.push("**正文节选**\n" + truncateChars(item.markdown, MAX_BODY_CHARS));
  }

  if (url && includeTitle) {
    lines.push("[查看原文](" + url + ")");
  }

  var text = lines.join("\n\n").trim();
  return text || "来自 Sip · 细品的一条阅读摘录。";
}

function buildFlomoText(item, settings) {
  var prefix = trim(settings && settings.keywordPrefix);
  var tags = formatTags(item && item.tags, prefix, "Sip");
  var lines = [];
  if (tags.length > 0) lines.push(tags.join(" "));
  var title = trim(item && item.title);
  if (title) lines.push(title);
  if (item && item.quoteOrig) lines.push(buildQuoteBlock(item.quoteOrig));
  if (item && item.quoteZh) lines.push(buildQuoteBlock(item.quoteZh));
  if (item && item.note) lines.push(trim(item.note));
  if (item && Array.isArray(item.highlights) && item.highlights.length > 0) {
    for (var i = 0; i < item.highlights.length && i < MAX_BATCH_ITEMS; i++) {
      var hl = item.highlights[i] || {};
      if (hl.quoteOrig) lines.push(buildQuoteBlock(trim(hl.quoteOrig)));
      if (hl.quoteZh) lines.push(buildQuoteBlock(trim(hl.quoteZh)));
      if (hl.note) lines.push(trim(hl.note));
    }
  }
  if (settings && settings.includeBody && item && item.markdown) {
    lines.push(truncateChars(item.markdown, MAX_BODY_CHARS));
  }
  var url = safeHttpUrl(item && item.url);
  if (url) lines.push("来源：" + url);
  return lines.join("\n\n").trim();
}

function buildPayload(platform, item, settings) {
  var title = buildTitle(item, settings);
  var url = safeHttpUrl(item && item.url);

  if (platform === "feishu") {
    var bodyMd = buildMarkdownSections(item, settings, false);
    var elements = [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: truncateChars(bodyMd, 3500),
        },
      },
    ];
    if (url) {
      elements.push({
        tag: "action",
        actions: [
          {
            tag: "button",
            text: { tag: "plain_text", content: "查看原文" },
            type: "default",
            url: url,
          },
        ],
      });
    }
    elements.push({
      tag: "note",
      elements: [{ tag: "plain_text", content: "来自 Sip · 细品" }],
    });
    return {
      msg_type: "interactive",
      card: {
        config: { wide_screen_mode: true },
        header: {
          template: "orange",
          title: { tag: "plain_text", content: truncateChars(title, 120) },
        },
        elements: elements,
      },
    };
  }

  if (platform === "wecom") {
    var wcText = buildMarkdownSections(item, settings, true);
    return {
      msgtype: "markdown",
      markdown: { content: truncateUtf8Bytes(wcText, MAX_WECOM_BYTES) },
    };
  }

  if (platform === "dingtalk") {
    var dtText = buildMarkdownSections(item, settings, true);
    return {
      msgtype: "markdown",
      markdown: {
        title: truncateChars(title, 80),
        text: truncateUtf8Bytes(dtText, MAX_WECOM_BYTES),
      },
    };
  }

  if (platform === "flomo") {
    return { content: truncateChars(buildFlomoText(item, settings), 4500) };
  }

  if (platform === "slack") {
    var slText = buildMarkdownSections(item, settings, true);
    return {
      text: truncateChars(title + "\n" + slText, 2900),
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "*" + truncateChars(title, 150) + "*\n" + truncateChars(buildMarkdownSections(item, settings, false), 2600),
          },
        },
        {
          type: "context",
          elements: [{ type: "mrkdwn", text: "来自 Sip · 细品" }],
        },
      ],
    };
  }

  if (platform === "discord") {
    var embed = {
      title: truncateChars(title, 240),
      description: truncateChars(buildMarkdownSections(item, settings, false), 3800),
      color: 13129022,
      footer: { text: "Sip · 细品" },
    };
    if (url) embed.url = url;
    return { content: "", embeds: [embed] };
  }

  return {
    source: "sip",
    kind: trim(item && item.kind) || "article",
    title: trim(item && item.title) || "",
    url: url,
    author: trim(item && item.author) || "",
    tags: Array.isArray(item && item.tags) ? item.tags : [],
    quoteOrig: trim(item && item.quoteOrig) || "",
    quoteZh: trim(item && item.quoteZh) || "",
    note: trim(item && item.note) || "",
    highlights: Array.isArray(item && item.highlights) ? item.highlights : [],
    markdown: settings && settings.includeBody ? truncateChars(item && item.markdown, MAX_BODY_CHARS) : "",
    text: buildMarkdownSections(item, settings, true),
    sentAt: new Date().toISOString(),
  };
}

function parseJsonSafe(raw) {
  try {
    return JSON.parse(String(raw || ""));
  } catch (e) {
    return null;
  }
}

function assertDeliveryOk(platform, resp) {
  var label = PLATFORM_LABELS[platform] || "Webhook";
  if (!resp || !resp.ok) {
    var status = resp ? resp.status : "无响应";
    throw new Error(label + " 返回 HTTP " + status + "，请检查 Webhook 地址是否正确");
  }
  var parsed = parseJsonSafe(resp.body);
  if (!parsed || typeof parsed !== "object") {
    return;
  }
  if (platform === "feishu") {
    var code = parsed.code != null ? parsed.code : parsed.StatusCode;
    var msg = String(parsed.msg || parsed.StatusMessage || "");
    if (code != null && Number(code) !== 0) {
      if (Number(code) === 19024 || msg.toLowerCase().indexOf("key word") !== -1) {
        throw new Error("飞书安全校验拦截（关键词不匹配）：请在「关键词 / 标签前缀」填入群机器人设置的自定义关键词");
      }
      throw new Error("飞书返回错误（" + code + "）：" + (msg || "请检查机器人状态"));
    }
  } else if (platform === "wecom" || platform === "dingtalk") {
    if (parsed.errcode != null && Number(parsed.errcode) !== 0) {
      throw new Error(label + " 返回错误（" + parsed.errcode + "）：" + (parsed.errmsg || "请检查机器人设置"));
    }
  } else if (platform === "flomo") {
    if (parsed.code != null && Number(parsed.code) !== 0) {
      throw new Error("Flomo 返回错误（" + parsed.code + "）：" + (parsed.message || "请检查 API 地址"));
    }
  }
}

function postWebhook(ctx, item) {
  var settings = (ctx && ctx.settings) || {};
  var url = getWebhookUrl(ctx);
  var platform = detectPlatform(url, settings.platform);
  var bodyObj = buildPayload(platform, item, settings);
  var resp = sip.http.fetch({
    url: url,
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(bodyObj),
  });
  assertDeliveryOk(platform, resp);
  sip.log.info("Delivered to " + platform + " (HTTP " + resp.status + ")");
  return platform;
}

function testConnection(ctx) {
  var item = {
    kind: "test",
    title: "Sip · 细品 Webhook 连接测试成功",
    note: "连接正常。之后在文章右上角「更多」、知识本「导出」、电子书「更多」或插件页即可一键推送。",
    tags: ["Sip"],
  };
  var platform = postWebhook(ctx, item);
  var label = PLATFORM_LABELS[platform] || "Webhook";
  return {
    ok: true,
    platform: platform,
    message: "已发送测试消息到 " + label,
  };
}

function exportItem(ctx, item) {
  var platform = postWebhook(ctx, item || {});
  var label = PLATFORM_LABELS[platform] || "Webhook";
  return {
    ok: true,
    platform: platform,
    message: "已推送到 " + label,
  };
}

function exportBatch(ctx, payload) {
  var items = Array.isArray(payload)
    ? payload
    : (payload && Array.isArray(payload.items) ? payload.items : []);
  if (items.length === 0) {
    return { ok: true, count: 0, message: "没有可推送的划线" };
  }
  var slice = items.slice(0, MAX_BATCH_ITEMS);
  var combined = {
    kind: "highlights_batch",
    title: "Sip 划线精选（" + slice.length + " 条） · " + new Date().toISOString().slice(0, 10),
    tags: ["Sip", "划线"],
    highlights: slice.map(function (it) {
      return {
        quoteOrig: it.quoteOrig || it.markdown || "",
        quoteZh: it.quoteZh || "",
        note: it.note || (it.title ? "来源：" + it.title : ""),
      };
    }),
  };
  var platform = postWebhook(ctx, combined);
  var label = PLATFORM_LABELS[platform] || "Webhook";
  return {
    ok: true,
    count: slice.length,
    platform: platform,
    message: "已合并推送 " + slice.length + " 条划线到 " + label,
  };
}

globalThis.plugin = {
  testConnection: testConnection,
  exportItem: exportItem,
  exportBatch: exportBatch,
};
