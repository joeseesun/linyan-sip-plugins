// Hugging Face Daily Papers feed plugin for Sip (sip-plugin/v2)
// Author: 林砚舟 (linyan-dev) | Zero config | Domain allowlist: huggingface.co

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clampInt(val, defVal, minVal, maxVal) {
  var n = parseInt(val, 10);
  if (!isFinite(n)) n = defVal;
  if (n < minVal) n = minVal;
  if (n > maxVal) n = maxVal;
  return n;
}

function fetchPapers(limit) {
  var resp = sip.http.fetch({
    url: "https://huggingface.co/api/daily_papers?limit=" + limit,
    method: "GET",
    headers: { Accept: "application/json" }
  });
  if (!resp.ok) {
    throw new Error("请求 Hugging Face API 失败（HTTP " + resp.status + "）");
  }
  var data = JSON.parse(resp.body || "[]");
  if (!Array.isArray(data)) {
    throw new Error("返回数据格式异常");
  }
  return data;
}

function testConnection() {
  var list = fetchPapers(1);
  if (list.length > 0 && list[0].paper && list[0].paper.title) {
    return {
      ok: true,
      message: "连接成功，最新论文：" + list[0].paper.title
    };
  }
  return { ok: true, message: "连接成功（Hugging Face Daily Papers）" };
}

function feedFetchItems(ctx) {
  var settings = (ctx && ctx.settings) || {};
  var limit = clampInt(settings.limit, 20, 1, 50);
  var minUpvotes = clampInt(settings.minUpvotes, 0, 0, 10000);
  var rawList = fetchPapers(limit);
  var items = [];

  for (var i = 0; i < rawList.length; i++) {
    var row = rawList[i] || {};
    var p = row.paper || row;
    var pid = String(p.id || "").trim();
    var title = String(p.title || row.title || "").trim();
    if (!pid || !title) continue;

    var upvotes = Number(p.upvotes || row.upvotes || 0);
    if (upvotes < minUpvotes) continue;

    var authorNames = [];
    if (Array.isArray(p.authors)) {
      for (var j = 0; j < p.authors.length && j < 8; j++) {
        var an = p.authors[j] && p.authors[j].name ? String(p.authors[j].name).trim() : "";
        if (an) authorNames.push(an);
      }
      if (p.authors.length > 8) {
        authorNames.push("et al.");
      }
    }
    var summary = String(p.ai_summary || row.summary || p.summary || "").trim();
    var abstractText = String(p.summary || "").trim();
    var thumb = String(row.thumbnail || p.thumbnail || "").trim();
    var hfUrl = "https://huggingface.co/papers/" + encodeURIComponent(pid);
    var pdfUrl = "https://arxiv.org/pdf/" + encodeURIComponent(pid) + ".pdf";
    var arxivUrl = "https://arxiv.org/abs/" + encodeURIComponent(pid);
    var publishedAt = p.submittedOnDailyAt || p.publishedAt || row.publishedAt || null;

    var parts = [];
    if (thumb && (thumb.indexOf("https://") === 0 || thumb.indexOf("http://") === 0)) {
      parts.push('<p><img src="' + esc(thumb) + '" alt="' + esc(title) + '"></p>');
    }
    var meta = ["arXiv: " + esc(pid)];
    if (upvotes > 0) meta.push("Upvotes: " + upvotes);
    if (authorNames.length > 0) meta.push("Authors: " + esc(authorNames.join(", ")));
    parts.push("<p>" + meta.join(" · ") + "</p>");

    if (summary) {
      parts.push("<h3>Summary</h3><p>" + esc(summary) + "</p>");
    }
    if (abstractText && abstractText !== summary) {
      parts.push("<h3>Abstract</h3><p>" + esc(abstractText) + "</p>");
    }
    parts.push(
      '<p><a href="' + esc(hfUrl) + '">Hugging Face 讨论页</a> · ' +
      '<a href="' + esc(arxivUrl) + '">arXiv 摘要页</a> · ' +
      '<a href="' + esc(pdfUrl) + '">下载 PDF</a></p>'
    );

    var tags = ["huggingface", "daily-papers"];
    if (Array.isArray(p.ai_keywords)) {
      for (var k = 0; k < p.ai_keywords.length && k < 4; k++) {
        var kw = String(p.ai_keywords[k] || "").trim();
        if (kw) tags.push(kw);
      }
    }

    items.push({
      id: pid,
      title: title,
      url: hfUrl,
      author: authorNames.slice(0, 3).join(", ") || "Hugging Face Daily Papers",
      summary: summary || abstractText.slice(0, 220),
      html: parts.join("\n"),
      image: thumb || null,
      tags: tags,
      publishedAt: publishedAt
    });
  }

  return {
    feedTitle: "Hugging Face 每日论文",
    groupName: "插件订阅",
    siteUrl: "https://huggingface.co/papers",
    items: items,
    nextCursor: null,
    message: "已拉取 " + items.length + " 篇 Hugging Face 每日论文"
  };
}

globalThis.plugin = {
  testConnection: testConnection,
  feedFetchItems: feedFetchItems
};
