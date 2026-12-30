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
var MAX_DINGTALK_BYTES = 3800;
var MAX_FLOMO_CHARS = 4200;
var MAX_SLACK_BATCH_ITEMS = 10;
var MAX_SLACK_BLOCKS = 45;
var MAX_DISCORD_BATCH_ITEMS = 10;
var MAX_DISCORD_EMBED_CHARS = 5200;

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

function slackEscape(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function slackLink(url, label) {
  var safeUrl = safeHttpUrl(url);
  if (!safeUrl) return slackEscape(label || "");
  var cleanLabel = slackEscape(label || "查看原文").replace(/\|/g, "·").replace(/\r?\n/g, " ");
  return "<" + safeUrl + "|" + cleanLabel + ">";
}

function colorLines(text, colorName) {
  var cleaned = cleanText(text);
  if (!cleaned) return "";
  var parts = cleaned.split("\n");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var line = parts[i].trim();
    if (line) {
      out.push("<font color='" + colorName + "'>" + line + "</font>");
    } else if (out.length > 0 && out[out.length - 1] !== "") {
      out.push("");
    }
  }
  return out.join("\n");
}

function greyLines(text) {
  return colorLines(text, "grey");
}

function wecomCommentLines(text) {
  var cleaned = cleanText(text);
  if (!cleaned) return "";
  var parts = cleaned.split("\n");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var line = parts[i].trim();
    if (line) {
      out.push('<font color="comment">' + line + "</font>");
    } else if (out.length > 0 && out[out.length - 1] !== "") {
      out.push("");
    }
  }
  return out.join("\n");
}

function italicLines(text) {
  var cleaned = cleanText(text);
  if (!cleaned) return "";
  var parts = cleaned.split("\n");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var line = parts[i].trim();
    if (line) {
      out.push("_" + slackEscape(line) + "_");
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

function padTwo(n) {
  return n < 10 ? "0" + n : String(n);
}

function normalizeHighlight(it) {
  return {
    title: trim(it && it.title),
    url: safeHttpUrl(it && it.url),
    author: trim(it && it.author),
    quoteOrig: cleanText((it && (it.quoteOrig || it.markdown)) || ""),
    quoteZh: cleanText((it && it.quoteZh) || ""),
    note: cleanText(stripColorTag((it && it.note) || "")),
    tags: Array.isArray(it && it.tags) ? it.tags : [],
  };
}

function formatHighlightHeaderFeishu(num, hl) {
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

function formatFeishuHighlightBlock(hl, index, maxOrig, maxZh, maxNote) {
  var lines = [];
  var header = formatHighlightHeaderFeishu(index != null ? padTwo(index + 1) : "", hl);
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

function buildFeishuResult(item, settings) {
  var kind = trim(item && item.kind) || "article";
  var url = safeHttpUrl(item && item.url);
  var author = trim(item && item.author);
  var tagsText = formatPlainTags(item && item.tags, 4);
  var includeBody = Boolean(settings && settings.includeBody);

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
      if (shown > 0) batchElements.push({ tag: "hr" });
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
      shownCount: shown,
      payload: {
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
      },
    };
  }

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
    if (quoteParts.length > 0) hlElements.push({ tag: "markdown", content: quoteParts.join("\n\n") });
    if (hlNote) {
      if (hlElements.length > 0) hlElements.push({ tag: "hr" });
      hlElements.push({ tag: "markdown", content: "**批注**\n" + truncateChars(hlNote, 1200) });
    }
    if (hlElements.length === 0) hlElements.push({ tag: "markdown", content: "来自 Sip · 细品的一条阅读摘录。" });
    if (url) hlElements.push(buildFeishuButton(url));
    hlElements.push({ tag: "hr" });
    hlElements.push(buildFeishuFooter("来自 Sip · 细品"));

    return {
      shownCount: 1,
      payload: {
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
      },
    };
  }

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
  if (leadParts.length > 0) elements.push({ tag: "markdown", content: leadParts.join("\n\n") });

  if (hList.length > 0) {
    var shownH = 0;
    var usedH = 0;
    for (var j = 0; j < hList.length && shownH < MAX_FEISHU_BATCH_ITEMS; j++) {
      var hBlock = formatFeishuHighlightBlock(hList[j], j, 360, 280, 240);
      if (!hBlock) continue;
      if (shownH > 0 && usedH + hBlock.length > MAX_FEISHU_BATCH_CHARS) break;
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

  if (elements.length === 0) elements.push({ tag: "markdown", content: "来自 Sip · 细品的一条阅读内容。" });
  if (url) elements.push(buildFeishuButton(url));
  elements.push({ tag: "hr" });
  elements.push(buildFeishuFooter("来自 Sip · 细品"));

  return {
    shownCount: 1,
    payload: {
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
    },
  };
}

function formatMarkdownItemHeader(num, hl, mutePlainTitle) {
  var title = trim(hl && hl.title);
  var url = safeHttpUrl(hl && hl.url);
  var label = num ? "**" + num + "** " : "";
  if (title && url) {
    return label + "[" + escapeMdLinkText(truncateChars(title, 56)) + "](" + url + ")";
  }
  if (title) {
    return mutePlainTitle
      ? label + '<font color="comment">' + truncateChars(title, 56) + "</font>"
      : label + "**" + truncateChars(title, 56) + "**";
  }
  if (url) {
    return label + "[查看原文](" + url + ")";
  }
  return num ? "**" + num + "**" : "";
}

function buildWecomResult(item, settings) {
  var kind = trim(item && item.kind) || "article";
  var url = safeHttpUrl(item && item.url);
  var author = trim(item && item.author);
  var tagsText = formatPlainTags(item && item.tags, 4);
  var includeBody = Boolean(settings && settings.includeBody);

  if (kind === "highlights_batch") {
    var list = Array.isArray(item && item.highlights) ? item.highlights : [];
    var total = Number(item && item.totalCount) || list.length;
    var dateStr = trim(item && item.date) || new Date().toISOString().slice(0, 10);
    var head =
      "### " + applyPrefix("Sip 划线精选", settings) + "\n" +
      '<font color="comment">共 ' + total + " 条 · " + dateStr + "</font>";
    var footerReserve = "\n\n---\n" + '<font color="comment">已展示最新 30 条（共 ' + total + " 条）· 来自 Sip · 细品</font>";
    var maxBodyBytes = MAX_WECOM_BYTES - utf8ByteLength(head) - utf8ByteLength(footerReserve);
    var blocks = [];
    var usedBytes = 0;
    var shown = 0;

    for (var i = 0; i < list.length && shown < MAX_BATCH_ITEMS; i++) {
      var hl = list[i] || {};
      var parts = [];
      var hLine = formatMarkdownItemHeader(padTwo(i + 1), hl, true);
      if (hLine) parts.push(hLine);
      var orig = cleanText(hl.quoteOrig);
      var zh = cleanText(hl.quoteZh);
      var note = cleanText(stripColorTag(hl.note));
      if (orig) parts.push(truncateChars(orig, 320));
      if (zh) parts.push(wecomCommentLines(truncateChars(zh, 240)));
      if (note) parts.push("**批注**：" + truncateChars(note, 180));
      var block = parts.join("\n").trim();
      if (!block) continue;
      var sep = blocks.length > 0 ? "\n\n---\n" : "\n\n";
      var cost = utf8ByteLength(sep + block);
      if (shown > 0 && usedBytes + cost > maxBodyBytes) break;
      if (shown === 0 && utf8ByteLength(block) > maxBodyBytes) {
        block = truncateUtf8Bytes(block, Math.max(200, maxBodyBytes));
      }
      blocks.push(block);
      usedBytes += cost;
      shown += 1;
    }

    var footerText = shown < total
      ? "已展示最新 " + shown + " 条（共 " + total + " 条）· 来自 Sip · 细品"
      : "来自 Sip · 细品";
    var content = head + (blocks.length > 0 ? "\n\n" + blocks.join("\n\n---\n") : "") +
      '\n\n---\n<font color="comment">' + footerText + "</font>";

    return {
      shownCount: shown,
      payload: {
        msgtype: "markdown",
        markdown: { content: truncateUtf8Bytes(content, MAX_WECOM_BYTES) },
      },
    };
  }

  var title = buildTitle(item, settings);
  var lines = ["### " + title];
  var meta = [];
  if (author) meta.push(author);
  if (tagsText) meta.push(tagsText);
  if (meta.length > 0) lines.push('<font color="comment">' + meta.join(" · ") + "</font>");

  var qOrig = cleanText(item && item.quoteOrig);
  var qZh = cleanText(item && item.quoteZh);
  var itemNote = cleanText(stripColorTag(item && item.note));
  if (qOrig) lines.push(truncateChars(qOrig, 900));
  if (qZh) lines.push(wecomCommentLines(truncateChars(qZh, 700)));
  if (itemNote) lines.push(kind === "test" ? itemNote : "**批注**\n" + truncateChars(itemNote, 600));

  var hList = Array.isArray(item && item.highlights) ? item.highlights : [];
  if (hList.length > 0) {
    lines.push("**划线（" + hList.length + "）**");
    var baseLen = utf8ByteLength(lines.join("\n\n"));
    var shownH = 0;
    for (var j = 0; j < hList.length && shownH < MAX_BATCH_ITEMS; j++) {
      var hItem = hList[j] || {};
      var hp = [];
      var hh = formatMarkdownItemHeader(padTwo(j + 1), hItem, true);
      if (hh) hp.push(hh);
      if (hItem.quoteOrig) hp.push(truncateChars(cleanText(hItem.quoteOrig), 280));
      if (hItem.quoteZh) hp.push(wecomCommentLines(truncateChars(cleanText(hItem.quoteZh), 200)));
      var hn = cleanText(stripColorTag(hItem.note));
      if (hn) hp.push("**批注**：" + truncateChars(hn, 160));
      var hb = hp.join("\n").trim();
      if (!hb) continue;
      if (shownH > 0 && baseLen + utf8ByteLength("\n\n" + hb) > MAX_WECOM_BYTES - 180) break;
      lines.push(hb);
      baseLen += utf8ByteLength("\n\n" + hb);
      shownH += 1;
    }
  }

  if (includeBody && item && item.markdown) {
    lines.push("**正文节选**\n" + cleanText(truncateChars(item.markdown, MAX_BODY_CHARS)));
  }

  var footParts = [];
  if (url) footParts.push("[查看原文](" + url + ")");
  footParts.push('<font color="comment">来自 Sip · 细品</font>');
  lines.push(footParts.join(" · "));

  return {
    shownCount: 1,
    payload: {
      msgtype: "markdown",
      markdown: { content: truncateUtf8Bytes(lines.join("\n\n"), MAX_WECOM_BYTES) },
    },
  };
}

function buildDingtalkMarkdown(item, settings) {
  var kind = trim(item && item.kind) || "article";
  var url = safeHttpUrl(item && item.url);
  var author = trim(item && item.author);
  var tagsText = formatPlainTags(item && item.tags, 4);
  var includeBody = Boolean(settings && settings.includeBody);

  if (kind === "highlights_batch") {
    var list = Array.isArray(item && item.highlights) ? item.highlights : [];
    var total = Number(item && item.totalCount) || list.length;
    var dateStr = trim(item && item.date) || new Date().toISOString().slice(0, 10);
    var head = "### " + applyPrefix("Sip 划线精选", settings) + "\n\n共 " + total + " 条 · " + dateStr;
    var footerReserve = "\n\n---\n\n已展示最新 30 条（共 " + total + " 条）· 来自 Sip · 细品";
    var maxBodyBytes = MAX_DINGTALK_BYTES - utf8ByteLength(head) - utf8ByteLength(footerReserve);
    var blocks = [];
    var usedBytes = 0;
    var shown = 0;

    for (var i = 0; i < list.length && shown < MAX_BATCH_ITEMS; i++) {
      var hl = list[i] || {};
      var parts = [];
      var hLine = formatMarkdownItemHeader(padTwo(i + 1), hl, false);
      if (hLine) parts.push(hLine);
      var orig = cleanText(hl.quoteOrig);
      var zh = cleanText(hl.quoteZh);
      var note = cleanText(stripColorTag(hl.note));
      if (orig) parts.push(truncateChars(orig, 320));
      if (zh) parts.push(truncateChars(zh, 240));
      if (note) parts.push("**批注**：" + truncateChars(note, 180));
      var block = parts.join("\n\n").trim();
      if (!block) continue;
      var sep = blocks.length > 0 ? "\n\n---\n\n" : "\n\n---\n\n";
      var cost = utf8ByteLength(sep + block);
      if (shown > 0 && usedBytes + cost > maxBodyBytes) break;
      if (shown === 0 && utf8ByteLength(block) > maxBodyBytes) {
        block = truncateUtf8Bytes(block, Math.max(200, maxBodyBytes));
      }
      blocks.push(block);
      usedBytes += cost;
      shown += 1;
    }

    var footer = shown < total
      ? "已展示最新 " + shown + " 条（共 " + total + " 条）· 来自 Sip · 细品"
      : "来自 Sip · 细品";
    var text = head + (blocks.length > 0 ? "\n\n---\n\n" + blocks.join("\n\n---\n\n") : "") + "\n\n---\n\n" + footer;
    return {
      shownCount: shown,
      title: truncateChars(applyPrefix("Sip 划线精选", settings), 80),
      text: truncateUtf8Bytes(text, MAX_DINGTALK_BYTES),
    };
  }

  var title = buildTitle(item, settings);
  var lines = ["### " + title];
  var meta = [];
  if (author) meta.push(author);
  if (tagsText) meta.push(tagsText);
  if (meta.length > 0) lines.push(meta.join(" · "));

  var qOrig = cleanText(item && item.quoteOrig);
  var qZh = cleanText(item && item.quoteZh);
  var itemNote = cleanText(stripColorTag(item && item.note));
  if (qOrig) lines.push(truncateChars(qOrig, 900));
  if (qZh) lines.push(truncateChars(qZh, 700));
  if (itemNote) lines.push(kind === "test" ? itemNote : "**批注**：" + truncateChars(itemNote, 600));

  var hList = Array.isArray(item && item.highlights) ? item.highlights : [];
  if (hList.length > 0) {
    lines.push("**划线（" + hList.length + "）**");
    var baseBytes = utf8ByteLength(lines.join("\n\n"));
    var shownH = 0;
    for (var j = 0; j < hList.length && shownH < MAX_BATCH_ITEMS; j++) {
      var hItem = hList[j] || {};
      var hp = [];
      var hh = formatMarkdownItemHeader(padTwo(j + 1), hItem, false);
      if (hh) hp.push(hh);
      if (hItem.quoteOrig) hp.push(truncateChars(cleanText(hItem.quoteOrig), 280));
      if (hItem.quoteZh) hp.push(truncateChars(cleanText(hItem.quoteZh), 200));
      var hn = cleanText(stripColorTag(hItem.note));
      if (hn) hp.push("**批注**：" + truncateChars(hn, 160));
      var hb = hp.join("\n\n").trim();
      if (!hb) continue;
      if (shownH > 0 && baseBytes + utf8ByteLength("\n\n---\n\n" + hb) > MAX_DINGTALK_BYTES - 180) break;
      lines.push(hb);
      baseBytes += utf8ByteLength("\n\n---\n\n" + hb);
      shownH += 1;
    }
  }

  if (includeBody && item && item.markdown) {
    lines.push("**正文节选**\n\n" + cleanText(truncateChars(item.markdown, MAX_BODY_CHARS)));
  }

  var footParts = [];
  if (url) footParts.push("[查看原文](" + url + ")");
  footParts.push("来自 Sip · 细品");
  lines.push(footParts.join(" · "));

  return {
    shownCount: 1,
    title: truncateChars(title, 80),
    text: truncateUtf8Bytes(lines.join("\n\n"), MAX_DINGTALK_BYTES),
  };
}

function buildDingtalkResult(item, settings) {
  var built = buildDingtalkMarkdown(item, settings);
  return {
    shownCount: built.shownCount,
    payload: {
      msgtype: "markdown",
      markdown: { title: built.title, text: built.text },
    },
  };
}

function buildFlomoResult(item, settings) {
  var kind = trim(item && item.kind) || "article";
  var prefix = trim(settings && settings.keywordPrefix);
  var tags = formatTags(item && item.tags, prefix, "Sip");
  var tagLine = tags.join(" ");

  if (kind === "highlights_batch") {
    var list = Array.isArray(item && item.highlights) ? item.highlights : [];
    var total = Number(item && item.totalCount) || list.length;
    var dateStr = trim(item && item.date) || new Date().toISOString().slice(0, 10);
    var head = (tagLine ? tagLine + "\n\n" : "") + "Sip 划线精选 · " + dateStr + "（共 " + total + " 条）";
    var footerReserve = "\n\n已展示最新 30 条（共 " + total + " 条）";
    var maxChars = MAX_FLOMO_CHARS - head.length - footerReserve.length;
    var blocks = [];
    var used = 0;
    var shown = 0;

    for (var i = 0; i < list.length && shown < MAX_BATCH_ITEMS; i++) {
      var hl = list[i] || {};
      var parts = [];
      var hlTitle = trim(hl.title);
      parts.push(padTwo(i + 1) + ". " + (hlTitle || "摘录"));
      var orig = cleanText(hl.quoteOrig);
      var zh = cleanText(hl.quoteZh);
      var note = cleanText(stripColorTag(hl.note));
      var hUrl = safeHttpUrl(hl.url);
      if (orig) parts.push(truncateChars(orig, 360));
      if (zh) parts.push(truncateChars(zh, 280));
      if (note) parts.push("批注：" + truncateChars(note, 220));
      if (hUrl) parts.push("来源：" + hUrl);
      var block = parts.join("\n\n").trim();
      var sepLen = blocks.length > 0 ? 7 : 2; // "\n\n---\n\n"
      if (shown > 0 && used + sepLen + block.length > maxChars) break;
      blocks.push(block);
      used += sepLen + block.length;
      shown += 1;
    }

    var text = head + (blocks.length > 0 ? "\n\n" + blocks.join("\n\n---\n\n") : "");
    if (shown < total) text += "\n\n已展示最新 " + shown + " 条（共 " + total + " 条）";
    return {
      shownCount: shown,
      payload: { content: truncateChars(text, MAX_FLOMO_CHARS) },
    };
  }

  var lines = [];
  if (tagLine) lines.push(tagLine);
  var title = trim(item && item.title);
  if (title) lines.push(title);
  var qOrig = cleanText(item && item.quoteOrig);
  var qZh = cleanText(item && item.quoteZh);
  var note = cleanText(stripColorTag(item && item.note));
  if (qOrig) lines.push(qOrig);
  if (qZh) lines.push(qZh);
  if (note) lines.push(kind === "test" ? note : "批注：" + note);
  if (item && Array.isArray(item.highlights) && item.highlights.length > 0) {
    for (var j = 0; j < item.highlights.length && j < MAX_BATCH_ITEMS; j++) {
      var h = item.highlights[j] || {};
      var hp = [];
      if (h.title) hp.push(padTwo(j + 1) + ". " + trim(h.title));
      if (h.quoteOrig) hp.push(cleanText(h.quoteOrig));
      if (h.quoteZh) hp.push(cleanText(h.quoteZh));
      var hn = cleanText(stripColorTag(h.note));
      if (hn) hp.push("批注：" + hn);
      var hLink = safeHttpUrl(h.url);
      if (hLink) hp.push("来源：" + hLink);
      if (hp.length > 0) lines.push(hp.join("\n\n"));
    }
  }
  if (settings && settings.includeBody && item && item.markdown) {
    lines.push(cleanText(truncateChars(item.markdown, MAX_BODY_CHARS)));
  }
  var url = safeHttpUrl(item && item.url);
  if (url) lines.push("来源：" + url);
  return {
    shownCount: 1,
    payload: { content: truncateChars(lines.join("\n\n").trim(), MAX_FLOMO_CHARS) },
  };
}

function buildSlackHighlightMrkdwn(hl, index) {
  var lines = [];
  var title = trim(hl && hl.title);
  var url = safeHttpUrl(hl && hl.url);
  var num = index != null ? "*" + padTwo(index + 1) + "*  " : "";
  if (title && url) {
    lines.push(num + slackLink(url, truncateChars(title, 60)));
  } else if (title) {
    lines.push(num + "*" + slackEscape(truncateChars(title, 60)) + "*");
  } else if (url) {
    lines.push(num + slackLink(url, "查看原文"));
  } else if (num) {
    lines.push(num);
  }
  var orig = cleanText(hl && hl.quoteOrig);
  var zh = cleanText(hl && hl.quoteZh);
  var note = cleanText(stripColorTag(hl && hl.note));
  if (orig) lines.push(slackEscape(truncateChars(orig, 360)));
  if (zh) lines.push(italicLines(truncateChars(zh, 280)));
  if (note) lines.push("*批注*：" + slackEscape(truncateChars(note, 220)));
  return truncateChars(lines.join("\n"), 2800);
}

function buildSlackResult(item, settings) {
  var kind = trim(item && item.kind) || "article";
  var url = safeHttpUrl(item && item.url);
  var author = trim(item && item.author);
  var tagsText = formatPlainTags(item && item.tags, 4);
  var includeBody = Boolean(settings && settings.includeBody);

  if (kind === "highlights_batch") {
    var list = Array.isArray(item && item.highlights) ? item.highlights : [];
    var total = Number(item && item.totalCount) || list.length;
    var dateStr = trim(item && item.date) || new Date().toISOString().slice(0, 10);
    var headTitle = truncateChars(applyPrefix("Sip 划线精选", settings), 145);
    var blocks = [
      { type: "header", text: { type: "plain_text", text: headTitle } },
      { type: "context", elements: [{ type: "mrkdwn", text: "共 " + total + " 条 · " + dateStr }] },
    ];
    var shown = 0;
    for (var i = 0; i < list.length && shown < MAX_SLACK_BATCH_ITEMS; i++) {
      if (blocks.length + 2 > MAX_SLACK_BLOCKS - 2) break;
      var mrk = buildSlackHighlightMrkdwn(list[i], i);
      if (!mrk) continue;
      if (shown > 0) blocks.push({ type: "divider" });
      blocks.push({ type: "section", text: { type: "mrkdwn", text: mrk } });
      shown += 1;
    }
    blocks.push({ type: "divider" });
    blocks.push({
      type: "context",
      elements: [{
        type: "mrkdwn",
        text: shown < total
          ? "已展示最新 " + shown + " 条（共 " + total + " 条）· 来自 Sip · 细品"
          : "来自 Sip · 细品",
      }],
    });
    return {
      shownCount: shown,
      payload: {
        text: headTitle + "（共 " + total + " 条）",
        blocks: blocks,
      },
    };
  }

  var title = truncateChars(buildTitle(item, settings), 145);
  var singleBlocks = [{ type: "header", text: { type: "plain_text", text: title } }];
  var meta = [];
  if (author) meta.push(slackEscape(author));
  if (tagsText) meta.push(slackEscape(tagsText));
  if (meta.length > 0) {
    singleBlocks.push({ type: "context", elements: [{ type: "mrkdwn", text: meta.join(" · ") }] });
  }

  var bodyParts = [];
  var qOrig = cleanText(item && item.quoteOrig);
  var qZh = cleanText(item && item.quoteZh);
  var note = cleanText(stripColorTag(item && item.note));
  if (qOrig) bodyParts.push(slackEscape(truncateChars(qOrig, 1500)));
  if (qZh) bodyParts.push(italicLines(truncateChars(qZh, 1000)));
  if (note) bodyParts.push(kind === "test" ? slackEscape(note) : "*批注*\n" + slackEscape(truncateChars(note, 800)));
  if (bodyParts.length > 0) {
    singleBlocks.push({ type: "section", text: { type: "mrkdwn", text: truncateChars(bodyParts.join("\n\n"), 2800) } });
  }

  var hList = Array.isArray(item && item.highlights) ? item.highlights : [];
  var shownH = 0;
  for (var j = 0; j < hList.length && shownH < MAX_SLACK_BATCH_ITEMS; j++) {
    if (singleBlocks.length + 2 > MAX_SLACK_BLOCKS - 2) break;
    var hm = buildSlackHighlightMrkdwn(hList[j], j);
    if (!hm) continue;
    singleBlocks.push({ type: "divider" });
    singleBlocks.push({ type: "section", text: { type: "mrkdwn", text: hm } });
    shownH += 1;
  }

  if (includeBody && item && item.markdown && singleBlocks.length + 2 <= MAX_SLACK_BLOCKS - 2) {
    singleBlocks.push({ type: "divider" });
    singleBlocks.push({
      type: "section",
      text: { type: "mrkdwn", text: "*正文节选*\n" + slackEscape(truncateChars(cleanText(item.markdown), MAX_BODY_CHARS)) },
    });
  }

  var footItems = [];
  if (url) footItems.push(slackLink(url, "查看原文"));
  footItems.push("来自 Sip · 细品");
  singleBlocks.push({ type: "divider" });
  singleBlocks.push({ type: "context", elements: [{ type: "mrkdwn", text: footItems.join(" · ") }] });

  return {
    shownCount: 1,
    payload: {
      text: title,
      blocks: singleBlocks,
    },
  };
}

function buildDiscordResult(item, settings) {
  var kind = trim(item && item.kind) || "article";
  var url = safeHttpUrl(item && item.url);
  var author = trim(item && item.author);
  var tagsText = formatPlainTags(item && item.tags, 4);
  var includeBody = Boolean(settings && settings.includeBody);
  var nowIso = new Date().toISOString();

  if (kind === "highlights_batch") {
    var list = Array.isArray(item && item.highlights) ? item.highlights : [];
    var total = Number(item && item.totalCount) || list.length;
    var dateStr = trim(item && item.date) || nowIso.slice(0, 10);
    var embedTitle = truncateChars(applyPrefix("Sip 划线精选", settings), 240);
    var embedDesc = "共 " + total + " 条 · " + dateStr;
    var fields = [];
    var usedChars = embedTitle.length + embedDesc.length;
    var shown = 0;

    for (var i = 0; i < list.length && shown < MAX_DISCORD_BATCH_ITEMS; i++) {
      var hl = list[i] || {};
      var fname = truncateChars(padTwo(i + 1) + " · " + (trim(hl.title) || "摘录"), 240);
      var fparts = [];
      if (hl.url) fparts.push("[查看原文](" + safeHttpUrl(hl.url) + ")");
      var orig = cleanText(hl.quoteOrig);
      var zh = cleanText(hl.quoteZh);
      var note = cleanText(stripColorTag(hl.note));
      if (orig) fparts.push(truncateChars(orig, 360));
      if (zh) fparts.push(truncateChars(zh, 260));
      if (note) fparts.push("**批注**：" + truncateChars(note, 200));
      var fval = truncateChars(fparts.join("\n\n").trim(), 980);
      if (!fval) continue;
      if (shown > 0 && usedChars + fname.length + fval.length > MAX_DISCORD_EMBED_CHARS) break;
      fields.push({ name: fname, value: fval, inline: false });
      usedChars += fname.length + fval.length;
      shown += 1;
    }

    var foot = shown < total
      ? "已展示最新 " + shown + " 条（共 " + total + " 条）· Sip · 细品"
      : "Sip · 细品";
    return {
      shownCount: shown,
      payload: {
        content: "",
        embeds: [{
          title: embedTitle,
          description: embedDesc,
          color: 15105570,
          fields: fields,
          timestamp: nowIso,
          footer: { text: foot },
        }],
      },
    };
  }

  var title = truncateChars(buildTitle(item, settings), 240);
  var descParts = [];
  var meta = [];
  if (author) meta.push(author);
  if (tagsText) meta.push(tagsText);
  if (meta.length > 0) descParts.push(meta.join(" · "));
  var qOrig = cleanText(item && item.quoteOrig);
  var qZh = cleanText(item && item.quoteZh);
  var itemNote = cleanText(stripColorTag(item && item.note));
  if (qOrig) descParts.push(truncateChars(qOrig, 1500));
  if (qZh) descParts.push(truncateChars(qZh, 1000));
  if (itemNote) descParts.push(kind === "test" ? itemNote : "**批注**\n" + truncateChars(itemNote, 800));
  if (includeBody && item && item.markdown) {
    descParts.push("**正文节选**\n" + cleanText(truncateChars(item.markdown, MAX_BODY_CHARS)));
  }

  var embed = {
    title: title,
    description: truncateChars(descParts.join("\n\n").trim() || "来自 Sip · 细品的一条阅读摘录。", 3800),
    color: 15105570,
    timestamp: nowIso,
    footer: { text: "Sip · 细品" },
  };
  if (url) embed.url = url;

  var hList = Array.isArray(item && item.highlights) ? item.highlights : [];
  if (hList.length > 0) {
    var dFields = [];
    var totalC = embed.title.length + embed.description.length;
    for (var j = 0; j < hList.length && dFields.length < MAX_DISCORD_BATCH_ITEMS; j++) {
      var h = hList[j] || {};
      var dn = truncateChars(padTwo(j + 1) + " · " + (trim(h.title) || "摘录"), 240);
      var dp = [];
      if (h.quoteOrig) dp.push(truncateChars(cleanText(h.quoteOrig), 320));
      if (h.quoteZh) dp.push(truncateChars(cleanText(h.quoteZh), 220));
      var hn = cleanText(stripColorTag(h.note));
      if (hn) dp.push("**批注**：" + truncateChars(hn, 180));
      var dv = truncateChars(dp.join("\n\n"), 980);
      if (!dv) continue;
      if (dFields.length > 0 && totalC + dn.length + dv.length > MAX_DISCORD_EMBED_CHARS) break;
      dFields.push({ name: dn, value: dv, inline: false });
      totalC += dn.length + dv.length;
    }
    if (dFields.length > 0) embed.fields = dFields;
  }

  return {
    shownCount: 1,
    payload: { content: "", embeds: [embed] },
  };
}

function buildGenericResult(item, settings) {
  var kind = trim(item && item.kind) || "article";
  var url = safeHttpUrl(item && item.url);
  var hList = Array.isArray(item && item.highlights) ? item.highlights.map(normalizeHighlight) : [];
  var total = Number(item && item.totalCount) || hList.length || (kind === "highlights_batch" ? 0 : 1);
  var dateStr = trim(item && item.date) || new Date().toISOString().slice(0, 10);
  var built = buildDingtalkMarkdown(item, settings);

  return {
    shownCount: kind === "highlights_batch" ? hList.length : 1,
    payload: {
      source: "sip",
      kind: kind,
      title: trim(item && item.title) || "",
      url: url,
      author: trim(item && item.author) || "",
      tags: Array.isArray(item && item.tags) ? item.tags : [],
      date: dateStr,
      totalCount: total,
      shownCount: kind === "highlights_batch" ? hList.length : 1,
      quoteOrig: cleanText(item && item.quoteOrig),
      quoteZh: cleanText(item && item.quoteZh),
      note: cleanText(stripColorTag(item && item.note)),
      highlights: hList,
      markdown: settings && settings.includeBody ? cleanText(truncateChars(item && item.markdown, MAX_BODY_CHARS)) : "",
      text: built.text,
      sentAt: new Date().toISOString(),
    },
  };
}

function buildDelivery(platform, item, settings) {
  if (platform === "feishu") return buildFeishuResult(item, settings);
  if (platform === "wecom") return buildWecomResult(item, settings);
  if (platform === "dingtalk") return buildDingtalkResult(item, settings);
  if (platform === "flomo") return buildFlomoResult(item, settings);
  if (platform === "slack") return buildSlackResult(item, settings);
  if (platform === "discord") return buildDiscordResult(item, settings);
  return buildGenericResult(item, settings);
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
  if (!parsed || typeof parsed !== "object") return;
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
  var delivery = buildDelivery(platform, item, settings);
  var resp = sip.http.fetch({
    url: url,
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(delivery.payload),
  });
  assertDeliveryOk(platform, resp);
  sip.log.info("Delivered to " + platform + " (HTTP " + resp.status + ")");
  return { platform: platform, shownCount: delivery.shownCount };
}

function testConnection(ctx) {
  var item = {
    kind: "test",
    title: "Sip · 细品 Webhook 连接测试成功",
    note: "连接正常。之后可在文章、单条划线、知识本或电子书中一键推送。",
    tags: ["Sip"],
  };
  var sent = postWebhook(ctx, item);
  var label = PLATFORM_LABELS[sent.platform] || "Webhook";
  return {
    ok: true,
    platform: sent.platform,
    message: "已发送测试消息到 " + label,
  };
}

function exportItem(ctx, item) {
  var sent = postWebhook(ctx, item || {});
  var label = PLATFORM_LABELS[sent.platform] || "Webhook";
  return {
    ok: true,
    platform: sent.platform,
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
  var dateStr = new Date().toISOString().slice(0, 10);
  var combined = {
    kind: "highlights_batch",
    title: "Sip 划线精选（" + items.length + " 条） · " + dateStr,
    date: dateStr,
    totalCount: items.length,
    tags: ["Sip", "划线"],
    highlights: slice.map(normalizeHighlight),
  };
  var sent = postWebhook(ctx, combined);
  var label = PLATFORM_LABELS[sent.platform] || "Webhook";
  var displayCount = sent.shownCount;
  return {
    ok: true,
    count: displayCount,
    totalCount: items.length,
    platform: sent.platform,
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
