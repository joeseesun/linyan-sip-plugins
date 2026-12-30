// Community sip-plugin/v2 exporter: Webhook 推送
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
var MAX_FEISHU_BATCH_ITEMS = 10;
var MAX_FEISHU_BATCH_CHARS = 5600;
var MAX_WECOM_BYTES = 3800;

function trim(val) {
  return String(val == null ? "" : val).trim();
}

function stripColorTag(note) {
  return trim(note).replace(/^\s*\[color:[^\]]+\]\s*/i, "");
}

function cleanText(raw) {
  var s = String(raw == null ? "" : raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  var lines = s.split("\n");
  var cleaned = [];
  for (var i = 0; i < lines.length; i++) {
    cleaned.push(lines[i].replace(/\s+$/g, ""));
  }
  return cleaned.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function escapeMdLinkText(str) {
  return String(str == null ? "" : str)
    .replace(/\\/g, "\\\\")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/\r?\n/g, " ");
}

function greyLines(text) {
  var cleaned = cleanText(text);
  if (!cleaned) return "";
  var parts = cleaned.split("\n");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var line = parts[i].trim();
    if (line) {
      out.push("<font color='grey'>" + line + "</font>");
    } else if (out.length > 0 && out[out.length - 1] !== "") {
      out.push("");
    }
  }
  return out.join("\n");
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

function applyPrefix(base, settings) {
  var cleanBase = trim(base) || "Sip · 细品阅读摘录";
  var prefix = trim(settings && settings.keywordPrefix);
  if (prefix && cleanBase.indexOf(prefix) === -1) {
    return prefix + " · " + cleanBase;
  }
  return cleanBase;
}

function buildTitle(item, settings) {
  return applyPrefix(item && item.title, settings);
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

function formatPlainTags(tags, limit) {
  var out = [];
  var seen = {};
  if (!Array.isArray(tags)) return "";
  for (var i = 0; i < tags.length && out.length < (limit || 4); i++) {
    var clean = trim(tags[i]).replace(/^#+/, "");
    if (!clean) continue;
    var key = clean.toLowerCase();
    if (seen[key]) continue;
    seen[key] = true;
    out.push("#" + clean);
  }
  return out.join(" ");
}

function buildQuoteBlock(text) {
  var cleaned = cleanText(text);
  if (!cleaned) return "";
  var lines = cleaned.split("\n");
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line) {
      out.push("> " + line);
    }
  }
  return out.join("\n");
}

function padTwo(n) {
  return n < 10 ? "0" + n : String(n);
}

function formatHighlightHeader(num, hl) {
  var title = trim(hl && hl.title);
  var url = safeHttpUrl(hl && hl.url);
  var label = num ? "**" + num + "**  " : "";
  if (title && url) {
    return label + "[" + escapeMdLinkText(truncateChars(title, 60)) + "](" + url + ")";
  }
  if (title) {
    return label + "<font color='grey'>" + truncateChars(title, 60) + "</font>";
  }
  if (url) {
    return label + "[查看原文](" + url + ")";
  }
  return num ? "**" + num + "**" : "";
}

function formatPlainHighlightHeader(hl) {
  var title = trim(hl && hl.title);
  var url = safeHttpUrl(hl && hl.url);
  if (title && url) return "**[" + escapeMdLinkText(truncateChars(title, 60)) + "](" + url + ")**";
  if (title) return "**" + truncateChars(title, 60) + "**";
  if (url) return "[查看原文](" + url + ")";
  return "";
}

function formatFeishuHighlightBlock(hl, index, maxOrig, maxZh, maxNote) {
  var lines = [];
  var header = formatHighlightHeader(index != null ? padTwo(index + 1) : "", hl);
  if (header) lines.push(header);
  var orig = cleanText(hl && hl.quoteOrig);
  var zh = cleanText(hl && hl.quoteZh);
  var note = cleanText(stripColorTag(hl && hl.note));
  if (orig) lines.push(truncateChars(orig, maxOrig || 360));
  if (zh) lines.push(greyLines(truncateChars(zh, maxZh || 280)));
  if (note) lines.push("**批注**：" + truncateChars(note, maxNote || 240));
  return lines.join("\n\n").trim();
}

function buildFeishuButton(url) {
  return {
    tag: "button",
    text: { tag: "plain_text", content: "查看原文" },
    type: "default",
    size: "small",
    behaviors: [{ type: "open_url", default_url: url }],
  };
}

function buildFeishuFooter(text) {
  return {
    tag: "markdown",
    text_size: "notation",
    content: "<font color='grey'>" + text + "</font>",
  };
}

function buildFeishuCardPayload(item, settings) {
  var kind = trim(item && item.kind) || "article";
  var url = safeHttpUrl(item && item.url);
  var author = trim(item && item.author);
  var tagsText = formatPlainTags(item && item.tags, 4);
  var includeBody = Boolean(settings && settings.includeBody);

  // Case 1: Batch highlights
  if (kind === "highlights_batch") {
    var list = Array.isArray(item && item.highlights) ? item.highlights : [];
    var total = Number(item && item.totalCount) || list.length;
    var dateStr = trim(item && item.date) || new Date().toISOString().slice(0, 10);
    var batchElements = [];
    var shown = 0;
    var usedChars = 0;

    for (var i = 0; i < list.length && shown < MAX_FEISHU_BATCH_ITEMS; i++) {
      var block = formatFeishuHighlightBlock(list[i], i, 360, 280, 240);
      if (!block) continue;
      if (shown > 0 && usedChars + block.length > MAX_FEISHU_BATCH_CHARS) {
        break;
      }
      if (shown > 0) {
        batchElements.push({ tag: "hr" });
      }
      batchElements.push({ tag: "markdown", content: block });
      usedChars += block.length;
      shown += 1;
    }

    if (batchElements.length === 0) {
      batchElements.push({ tag: "markdown", content: "<font color='grey'>暂无可推送的划线内容。</font>" });
    }

    batchElements.push({ tag: "hr" });
    batchElements.push(
      buildFeishuFooter(
        shown < total
          ? "已展示最新 " + shown + " 条（共 " + total + " 条），单条划线可在知识本卡片中单独推送 · 来自 Sip · 细品"
          : "来自 Sip · 细品"
      )
    );

    return {
      msg_type: "interactive",
      card: {
        schema: "2.0",
        config: { wide_screen_mode: true },
        header: {
          template: "orange",
          title: { tag: "plain_text", content: truncateChars(applyPrefix("Sip 划线精选", settings), 100) },
          subtitle: { tag: "plain_text", content: "共 " + total + " 条 · " + dateStr },
        },
        body: { elements: batchElements },
      },
    };
  }

  // Case 2: Single highlight
  if (kind === "highlight") {
    var hlTitle = applyPrefix(trim(item && item.title) || "Sip 摘录", settings);
    var hlSubParts = [];
    if (author) hlSubParts.push(author);
    if (tagsText) hlSubParts.push(tagsText);
    var hlSubtitle = hlSubParts.join(" · ") || "来自 Sip · 细品";

    var hlElements = [];
    var quoteParts = [];
    var qOrig = cleanText(item && item.quoteOrig);
    var qZh = cleanText(item && item.quoteZh);
    var hlNote = cleanText(stripColorTag(item && item.note));
    if (qOrig) quoteParts.push(truncateChars(qOrig, 1800));
    if (qZh) quoteParts.push(greyLines(truncateChars(qZh, 1400)));
    if (quoteParts.length > 0) {
      hlElements.push({ tag: "markdown", content: quoteParts.join("\n\n") });
    }
    if (hlNote) {
      if (hlElements.length > 0) hlElements.push({ tag: "hr" });
      hlElements.push({ tag: "markdown", content: "**批注**\n" + truncateChars(hlNote, 1200) });
    }
    if (hlElements.length === 0) {
      hlElements.push({ tag: "markdown", content: "来自 Sip · 细品的一条阅读摘录。" });
    }
    if (url) {
      hlElements.push(buildFeishuButton(url));
    }
    hlElements.push({ tag: "hr" });
    hlElements.push(buildFeishuFooter("来自 Sip · 细品"));

    return {
      msg_type: "interactive",
      card: {
        schema: "2.0",
        config: { wide_screen_mode: true },
        header: {
          template: "orange",
          title: { tag: "plain_text", content: truncateChars(hlTitle, 100) },
          subtitle: { tag: "plain_text", content: truncateChars(hlSubtitle, 100) },
        },
        body: { elements: hlElements },
      },
    };
  }

  // Case 3: Article / book_notes / test / other
  var title = buildTitle(item, settings);
  var hList = Array.isArray(item && item.highlights) ? item.highlights : [];
  var subParts = [];
  if (author) subParts.push(author);
  if (hList.length > 0) subParts.push(hList.length + " 条划线");
  if (tagsText && subParts.length < 2) subParts.push(tagsText);
  var subtitle = subParts.join(" · ") || "来自 Sip · 细品";

  var elements = [];
  var leadParts = [];
  var itemOrig = cleanText(item && item.quoteOrig);
  var itemZh = cleanText(item && item.quoteZh);
  var itemNote = cleanText(stripColorTag(item && item.note));
  if (itemOrig) leadParts.push(truncateChars(itemOrig, 1500));
  if (itemZh) leadParts.push(greyLines(truncateChars(itemZh, 1200)));
  if (itemNote) {
    leadParts.push(kind === "test" ? itemNote : "**批注**\n" + truncateChars(itemNote, 1000));
  }
  if (leadParts.length > 0) {
    elements.push({ tag: "markdown", content: leadParts.join("\n\n") });
  }

  if (hList.length > 0) {
    var shownH = 0;
    var usedH = 0;
    for (var j = 0; j < hList.length && shownH < MAX_FEISHU_BATCH_ITEMS; j++) {
      var hBlock = formatFeishuHighlightBlock(hList[j], j, 360, 280, 240);
      if (!hBlock) continue;
      if (shownH > 0 && usedH + hBlock.length > MAX_FEISHU_BATCH_CHARS) {
        break;
      }
      if (elements.length > 0) elements.push({ tag: "hr" });
      elements.push({ tag: "markdown", content: hBlock });
      usedH += hBlock.length;
      shownH += 1;
    }
    if (shownH < hList.length) {
      elements.push({
        tag: "markdown",
        content: "<font color='grey'>其余 " + (hList.length - shownH) + " 条未展开，可在知识本卡片中单独推送。</font>",
      });
    }
  }

  if (includeBody && item && item.markdown) {
    if (elements.length > 0) elements.push({ tag: "hr" });
    elements.push({
      tag: "markdown",
      content: "**正文节选**\n\n" + cleanText(truncateChars(item.markdown, MAX_BODY_CHARS)),
    });
  }

  if (elements.length === 0) {
    elements.push({ tag: "markdown", content: "来自 Sip · 细品的一条阅读内容。" });
  }

  if (url) {
    elements.push(buildFeishuButton(url));
  }
  elements.push({ tag: "hr" });
  elements.push(buildFeishuFooter("来自 Sip · 细品"));

  return {
    msg_type: "interactive",
    card: {
      schema: "2.0",
      config: { wide_screen_mode: true },
      header: {
        template: "orange",
        title: { tag: "plain_text", content: truncateChars(title, 100) },
        subtitle: { tag: "plain_text", content: truncateChars(subtitle, 100) },
      },
      body: { elements: elements },
    },
  };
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

  var qOrig = buildQuoteBlock(item && item.quoteOrig);
  var qZh = buildQuoteBlock(item && item.quoteZh);
  var note = cleanText(stripColorTag(item && item.note));
  if (qOrig) lines.push(qOrig);
  if (qZh) lines.push(qZh);
  if (note) lines.push("**批注**\n" + note);

  if (item && Array.isArray(item.highlights) && item.highlights.length > 0) {
    var hLimit = Math.min(item.highlights.length, MAX_BATCH_ITEMS);
    var hLines = [];
    for (var i = 0; i < hLimit; i++) {
      var hl = item.highlights[i] || {};
      var piece = [];
      var hlHead = formatPlainHighlightHeader(hl);
      if (hlHead) piece.push(hlHead);
      var hOrig = buildQuoteBlock(hl.quoteOrig);
      var hZh = buildQuoteBlock(hl.quoteZh);
      var hNote = cleanText(stripColorTag(hl.note));
      if (hOrig) piece.push(hOrig);
      if (hZh) piece.push(hZh);
      if (hNote) piece.push("**批注**：" + hNote);
      if (piece.length > 0) hLines.push(piece.join("\n"));
    }
    if (hLines.length > 0) {
      lines.push("**划线与笔记（" + hLines.length + "）**\n\n" + hLines.join("\n\n---\n\n"));
    }
    if (item.highlights.length > MAX_BATCH_ITEMS) {
      lines.push("_其余 " + (item.highlights.length - MAX_BATCH_ITEMS) + " 条未展开，避免单条消息过长。_");
    }
  }

  if (includeBody && item && item.markdown) {
    lines.push("**正文节选**\n" + cleanText(truncateChars(item.markdown, MAX_BODY_CHARS)));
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
  var qOrig = buildQuoteBlock(item && item.quoteOrig);
  var qZh = buildQuoteBlock(item && item.quoteZh);
  var note = cleanText(stripColorTag(item && item.note));
  if (qOrig) lines.push(qOrig);
  if (qZh) lines.push(qZh);
  if (note) lines.push(note);
  if (item && Array.isArray(item.highlights) && item.highlights.length > 0) {
    for (var i = 0; i < item.highlights.length && i < MAX_BATCH_ITEMS; i++) {
      var hl = item.highlights[i] || {};
      var hlTitle = trim(hl.title);
      if (hlTitle) lines.push(hlTitle);
      var hOrig = buildQuoteBlock(hl.quoteOrig);
      var hZh = buildQuoteBlock(hl.quoteZh);
      var hNote = cleanText(stripColorTag(hl.note));
      if (hOrig) lines.push(hOrig);
      if (hZh) lines.push(hZh);
      if (hNote) lines.push(hNote);
      var hUrl = safeHttpUrl(hl.url);
      if (hUrl) lines.push("来源：" + hUrl);
    }
  }
  if (settings && settings.includeBody && item && item.markdown) {
    lines.push(cleanText(truncateChars(item.markdown, MAX_BODY_CHARS)));
  }
  var url = safeHttpUrl(item && item.url);
  if (url) lines.push("来源：" + url);
  return lines.join("\n\n").trim();
}

function buildPayload(platform, item, settings) {
  var title = buildTitle(item, settings);
  var url = safeHttpUrl(item && item.url);

  if (platform === "feishu") {
    return buildFeishuCardPayload(item, settings);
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
    quoteOrig: cleanText(item && item.quoteOrig),
    quoteZh: cleanText(item && item.quoteZh),
    note: cleanText(stripColorTag(item && item.note)),
    highlights: Array.isArray(item && item.highlights) ? item.highlights : [],
    markdown: settings && settings.includeBody ? cleanText(truncateChars(item && item.markdown, MAX_BODY_CHARS)) : "",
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
    note: "连接正常。之后可在文章、单条划线、知识本或电子书中一键推送。",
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
  var url = getWebhookUrl(ctx);
  var platform = detectPlatform(url, ctx && ctx.settings && ctx.settings.platform);
  var slice = items.slice(0, MAX_BATCH_ITEMS);
  var dateStr = new Date().toISOString().slice(0, 10);
  var combined = {
    kind: "highlights_batch",
    title: "Sip 划线精选（" + items.length + " 条） · " + dateStr,
    date: dateStr,
    totalCount: items.length,
    tags: ["Sip", "划线"],
    highlights: slice.map(function (it) {
      return {
        title: trim(it && it.title),
        url: safeHttpUrl(it && it.url),
        author: trim(it && it.author),
        quoteOrig: cleanText((it && (it.quoteOrig || it.markdown)) || ""),
        quoteZh: cleanText((it && it.quoteZh) || ""),
        note: cleanText(stripColorTag((it && it.note) || "")),
        tags: Array.isArray(it && it.tags) ? it.tags : [],
      };
    }),
  };
  var sentPlatform = postWebhook(ctx, combined);
  var label = PLATFORM_LABELS[sentPlatform] || "Webhook";
  var displayCount = sentPlatform === "feishu" ? Math.min(slice.length, MAX_FEISHU_BATCH_ITEMS) : slice.length;
  return {
    ok: true,
    count: displayCount,
    totalCount: items.length,
    platform: sentPlatform,
    message:
      displayCount < items.length
        ? "已推送最新 " + displayCount + " 条（共 " + items.length + " 条）到 " + label
        : "已合并推送 " + displayCount + " 条划线到 " + label,
  };
}

globalThis.plugin = {
  testConnection: testConnection,
  exportItem: exportItem,
  exportBatch: exportBatch,
};
