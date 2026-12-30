// Raindrop.io bookmarks & highlights incremental importer for Sip (sip-plugin/v2)
// Author: 林砚舟 (linyan-dev) | Domain allowlist: api.raindrop.io

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getToken(ctx) {
  var settings = (ctx && ctx.settings) || {};
  var token = String(settings.raindropToken || "").trim();
  if (!token) {
    throw new Error("请先在插件设置中填写 Raindrop Test Token");
  }
  return token;
}

function apiGet(token, path) {
  var resp = sip.http.fetch({
    url: "https://api.raindrop.io/rest/v1" + path,
    method: "GET",
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/json"
    }
  });
  if (!resp.ok) {
    throw new Error("Raindrop API 请求失败（HTTP " + resp.status + "）");
  }
  return JSON.parse(resp.body || "{}");
}

function testConnection(ctx) {
  var token = getToken(ctx);
  var data = apiGet(token, "/user");
  var user = (data && data.user) || {};
  var name = user.fullName || user.name || user.email || "已登录账号";
  return { ok: true, message: "连接成功：" + name };
}

function importBatch(ctx, input) {
  var token = getToken(ctx);
  var settings = (ctx && ctx.settings) || {};
  var collectionId = String(settings.collectionId || "0").trim() || "0";
  if (!/^-?\d+$/.test(collectionId)) {
    collectionId = "0";
  }
  var perPage = parseInt(settings.perPage, 10);
  if (!isFinite(perPage) || perPage < 1) perPage = 25;
  if (perPage > 50) perPage = 50;

  var page = 0;
  if (input && input.cursor !== null && input.cursor !== undefined && String(input.cursor).trim() !== "") {
    var parsed = parseInt(String(input.cursor), 10);
    if (isFinite(parsed) && parsed >= 0) page = parsed;
  }

  var data = apiGet(
    token,
    "/raindrops/" + encodeURIComponent(collectionId) +
      "?perpage=" + perPage + "&page=" + page + "&sort=-created"
  );
  var items = Array.isArray(data && data.items) ? data.items : [];
  var articles = [];
  var highlights = [];

  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    var id = String(it._id || "").trim();
    var link = String(it.link || "").trim();
    var title = String(it.title || link || "").trim();
    if (!id || (!title && !link)) continue;

    var excerpt = String(it.excerpt || "").trim();
    var note = String(it.note || "").trim();
    var tags = Array.isArray(it.tags) ? it.tags.map(String) : [];
    var cover = String(it.cover || "").trim();
    var created = it.created || null;
    var itemHighlights = Array.isArray(it.highlights) ? it.highlights : [];

    var htmlParts = [];
    if (cover && (cover.indexOf("https://") === 0 || cover.indexOf("http://") === 0)) {
      htmlParts.push('<p><img src="' + esc(cover) + '" alt="' + esc(title) + '"></p>');
    }
    if (excerpt) {
      htmlParts.push("<p>" + esc(excerpt) + "</p>");
    }
    if (note) {
      htmlParts.push("<blockquote><p>" + esc(note) + "</p></blockquote>");
    }
    if (link) {
      htmlParts.push('<p><a href="' + esc(link) + '">查看原文链接</a></p>');
    }

    articles.push({
      id: "rd-" + id,
      title: title,
      url: link,
      author: it.domain || "Raindrop.io",
      summary: excerpt || note,
      html: htmlParts.join("\n"),
      image: cover || null,
      tags: tags,
      bookmarked: true,
      publishedAt: created
    });

    for (var j = 0; j < itemHighlights.length; j++) {
      var hl = itemHighlights[j] || {};
      var text = String(hl.text || "").trim();
      if (!text) continue;
      highlights.push({
        externalId: "rd-hl-" + id + "-" + String(hl._id || j),
        sourceTitle: title,
        sourceUrl: link,
        sourceAuthor: it.domain || "Raindrop.io",
        quoteOrig: text,
        note: String(hl.note || "").trim(),
        color: String(hl.color || "").trim(),
        tags: tags,
        createdAt: hl.created || created
      });
    }
  }

  var hasMore = items.length >= perPage;
  var nextCursor = hasMore ? String(page + 1) : String(page);
  return {
    feedTitle: "Raindrop 收藏导入",
    groupName: "插件导入",
    articles: articles,
    highlights: highlights,
    hasMore: hasMore,
    nextCursor: hasMore ? nextCursor : null,
    message: "已拉取 Raindrop 第 " + (page + 1) + " 页：" + articles.length + " 篇书签、" + highlights.length + " 条划线"
  };
}

globalThis.plugin = {
  testConnection: testConnection,
  importBatch: importBatch
};
