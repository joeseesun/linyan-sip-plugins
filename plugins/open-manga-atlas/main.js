// Community sip-plugin/v2.2 comic source: MangaDex Public Open API.
// Author: 林砚舟 (linyan-dev) · MIT License
// Runs inside Sip's synchronous Boa JS sandbox (pure sync calls, no Promises).

var API_BASE = "https://api.mangadex.org";
var UPLOADS_BASE = "https://uploads.mangadex.org";
var USER_AGENT = "Sip-Open-Manga-Atlas/1.0 (+https://github.com/joeseesun/linyan-sip-plugins)";
var PAGE_SIZE = 20;
var DEFAULT_FALLBACK_LANGS = ["zh", "zh-hk", "en", "ja"];
var ASSET_HEADERS = {
  "User-Agent": USER_AGENT,
  Referer: "https://mangadex.org/"
};

function parseJsonSafe(text, label) {
  try {
    return JSON.parse(text || "null");
  } catch (_e) {
    throw new Error("UPSTREAM_ERROR: " + label + " 返回了无效的 JSON");
  }
}

function getPreferredLang(settings) {
  var lang = String((settings && settings.language) || "zh").trim().toLowerCase();
  if (DEFAULT_FALLBACK_LANGS.indexOf(lang) === -1) return "zh";
  return lang;
}

function getLangPriority(settings) {
  var preferred = getPreferredLang(settings);
  var out = [preferred];
  for (var i = 0; i < DEFAULT_FALLBACK_LANGS.length; i++) {
    if (out.indexOf(DEFAULT_FALLBACK_LANGS[i]) === -1) {
      out.push(DEFAULT_FALLBACK_LANGS[i]);
    }
  }
  return out;
}

function getContentRatings(settings) {
  var val = settings && settings.contentRating;
  if (Array.isArray(val) && val.length > 0) {
    var allowed = [];
    for (var i = 0; i < val.length; i++) {
      var r = String(val[i] || "").trim().toLowerCase();
      if (r === "safe" || r === "suggestive") allowed.push(r);
    }
    if (allowed.length > 0) return allowed;
  }
  if (String(val || "") === "safe") return ["safe"];
  return ["safe", "suggestive"];
}

function isDataSaver(settings) {
  return Boolean(settings && settings.dataSaver === true);
}

function toPageInt(raw) {
  var n = parseInt(String(raw === undefined || raw === null ? 1 : raw), 10);
  if (!isFinite(n) || n < 1) return 1;
  return n;
}

function pickLocalized(map, langs) {
  if (!map || typeof map !== "object") return "";
  for (var i = 0; i < langs.length; i++) {
    var key = langs[i];
    if (map[key]) return String(map[key]);
  }
  if (map["ja-ro"]) return String(map["ja-ro"]);
  var keys = Object.keys(map);
  if (keys.length > 0 && map[keys[0]]) return String(map[keys[0]]);
  return "";
}

function apiGet(path) {
  var res = sip.http.fetch({
    url: API_BASE + path,
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": USER_AGENT
    }
  });
  if (res.status === 429) {
    throw new Error("UPSTREAM_ERROR: MangaDex 请求频率受限（HTTP 429），请稍后再试");
  }
  if (!res.ok) {
    throw new Error("UPSTREAM_ERROR: MangaDex API 请求失败（HTTP " + res.status + "）");
  }
  return parseJsonSafe(res.body, "MangaDex");
}

function appendRatingParams(parts, ratings) {
  for (var i = 0; i < ratings.length; i++) {
    parts.push("contentRating[]=" + encodeURIComponent(ratings[i]));
  }
}

function extractMangaRelations(manga) {
  var authors = [];
  var coverFile = "";
  var rels = Array.isArray(manga.relationships) ? manga.relationships : [];
  for (var i = 0; i < rels.length; i++) {
    var r = rels[i] || {};
    var attrs = r.attributes || {};
    if ((r.type === "author" || r.type === "artist") && attrs.name) {
      var nm = String(attrs.name);
      if (authors.indexOf(nm) === -1) authors.push(nm);
    } else if (r.type === "cover_art" && attrs.fileName && !coverFile) {
      coverFile = String(attrs.fileName);
    }
  }
  return { authors: authors, coverFile: coverFile };
}

function extractTags(attrs, langs) {
  var out = [];
  var tags = Array.isArray(attrs.tags) ? attrs.tags : [];
  for (var i = 0; i < tags.length; i++) {
    var t = tags[i] && tags[i].attributes;
    if (!t || !t.name) continue;
    var label = pickLocalized(t.name, langs);
    if (label && out.indexOf(label) === -1) out.push(label);
  }
  return out;
}

function mangaToItem(m, langs) {
  var attrs = m.attributes || {};
  var rel = extractMangaRelations(m);
  var id = String(m.id || "");
  var coverUrl = rel.coverFile
    ? (UPLOADS_BASE + "/covers/" + encodeURIComponent(id) + "/" + encodeURIComponent(rel.coverFile) + ".512.jpg")
    : undefined;
  return {
    id: id,
    title: pickLocalized(attrs.title, langs) || id,
    coverUrl: coverUrl,
    coverHeaders: coverUrl ? ASSET_HEADERS : undefined,
    description: pickLocalized(attrs.description, langs),
    authors: rel.authors,
    tags: extractTags(attrs, langs),
    status: attrs.status ? String(attrs.status).toLowerCase() : undefined,
    readingDirection: "rtl"
  };
}

function mapSortOrder(sort) {
  var key = String(sort || "popular").toLowerCase();
  if (key === "updated" || key === "recent" || key === "latest") {
    return "order[latestUploadedChapter]=desc";
  }
  if (key === "rating") {
    return "order[rating]=desc";
  }
  if (key === "created" || key === "new") {
    return "order[createdAt]=desc";
  }
  return "order[followedCount]=desc";
}

function listManga(ctx, input, query) {
  var settings = (ctx && ctx.settings) || {};
  var langs = getLangPriority(settings);
  var ratings = getContentRatings(settings);
  var page = toPageInt(input && input.page);
  var offset = (page - 1) * PAGE_SIZE;

  var parts = [
    "limit=" + PAGE_SIZE,
    "offset=" + offset,
    "includes[]=cover_art",
    "includes[]=author",
    "includes[]=artist",
    mapSortOrder(input && input.sort)
  ];
  appendRatingParams(parts, ratings);
  if (query) {
    parts.push("title=" + encodeURIComponent(query));
  }
  if (input && input.category) {
    parts.push("publicationDemographic[]=" + encodeURIComponent(String(input.category)));
  }

  var data = apiGet("/manga?" + parts.join("&"));
  var list = Array.isArray(data && data.data) ? data.data : [];
  var total = typeof data.total === "number" ? data.total : list.length;
  var hasMore = offset + list.length < total;
  return {
    items: list.map(function (m) { return mangaToItem(m, langs); }),
    hasMore: hasMore,
    nextCursor: hasMore ? String(page + 1) : null,
    defaultHeaders: ASSET_HEADERS
  };
}

function fetchChaptersForLang(seriesId, lang, ratings) {
  var parts = [
    "limit=100",
    "offset=0",
    "translatedLanguage[]=" + encodeURIComponent(lang),
    "order[chapter]=desc",
    "order[volume]=desc",
    "includeEmptyPages=0"
  ];
  appendRatingParams(parts, ratings);
  var data = apiGet("/manga/" + encodeURIComponent(seriesId) + "/feed?" + parts.join("&"));
  return Array.isArray(data && data.data) ? data.data : [];
}

// ── Plugin Entrypoints ───────────────────────────────────────────────────────

function test(ctx) {
  var settings = (ctx && ctx.settings) || {};
  var ratings = getContentRatings(settings);
  var parts = ["limit=1", "order[followedCount]=desc"];
  appendRatingParams(parts, ratings);
  var data = apiGet("/manga?" + parts.join("&"));
  var total = typeof data.total === "number" ? data.total : 0;
  return {
    ok: true,
    message: "MangaDex 开放目录连接正常 · 当前分级约 " + total + " 部作品（首选语言：" + getPreferredLang(settings) + "）"
  };
}

function comicBrowse(ctx, input) {
  return listManga(ctx, input, "");
}

function comicSearch(ctx, input) {
  var query = String((input && input.query) || "").trim();
  return listManga(ctx, input, query);
}

function comicDetail(ctx, input) {
  var seriesId = String((input && input.seriesId) || "").trim();
  if (!seriesId) throw new Error("NOT_CONFIGURED: 缺少 seriesId 参数");
  var settings = (ctx && ctx.settings) || {};
  var langs = getLangPriority(settings);
  var ratings = getContentRatings(settings);

  var data = apiGet(
    "/manga/" + encodeURIComponent(seriesId) +
    "?includes[]=cover_art&includes[]=author&includes[]=artist"
  );
  var m = (data && data.data) || {};
  var attrs = m.attributes || {};
  var rel = extractMangaRelations(m);
  var altTitles = [];
  if (Array.isArray(attrs.altTitles)) {
    for (var i = 0; i < attrs.altTitles.length; i++) {
      var val = pickLocalized(attrs.altTitles[i], langs);
      if (val && altTitles.indexOf(val) === -1) altTitles.push(val);
    }
  }
  var coverUrl = rel.coverFile
    ? (UPLOADS_BASE + "/covers/" + encodeURIComponent(seriesId) + "/" + encodeURIComponent(rel.coverFile) + ".512.jpg")
    : undefined;

  var rawChapters = [];
  for (var l = 0; l < langs.length; l++) {
    rawChapters = fetchChaptersForLang(seriesId, langs[l], ratings);
    if (rawChapters.length > 0) break;
  }

  var chapters = rawChapters.map(function (ch) {
    var ca = ch.attributes || {};
    var chNum = ca.chapter ? String(ca.chapter) : undefined;
    var volNum = ca.volume ? String(ca.volume) : undefined;
    var titleText = ca.title
      ? ((chNum ? "第 " + chNum + " 话 · " : "") + String(ca.title))
      : (chNum ? ("第 " + chNum + " 话") : (volNum ? ("第 " + volNum + " 卷") : "章节"));
    return {
      id: String(ch.id || ""),
      title: titleText,
      number: chNum,
      volume: volNum,
      language: ca.translatedLanguage ? String(ca.translatedLanguage) : undefined,
      publishedAt: ca.publishAt || ca.readableAt || undefined
    };
  });

  return {
    id: String(m.id || seriesId),
    title: pickLocalized(attrs.title, langs) || seriesId,
    altTitles: altTitles.slice(0, 6),
    coverUrl: coverUrl,
    coverHeaders: coverUrl ? ASSET_HEADERS : undefined,
    description: pickLocalized(attrs.description, langs),
    authors: rel.authors,
    tags: extractTags(attrs, langs),
    status: attrs.status ? String(attrs.status).toLowerCase() : undefined,
    readingDirection: "rtl",
    chapters: chapters
  };
}

function comicChapterPages(ctx, input) {
  var chapterId = String((input && input.chapterId) || "").trim();
  if (!chapterId) throw new Error("NOT_CONFIGURED: 缺少 chapterId 参数");
  var settings = (ctx && ctx.settings) || {};
  var dataSaver = isDataSaver(settings);

  var info = apiGet("/at-home/server/" + encodeURIComponent(chapterId));
  var baseUrl = String((info && info.baseUrl) || "").trim().replace(/\/+$/, "");
  var chapter = (info && info.chapter) || {};
  var hash = String(chapter.hash || "").trim();
  if (!baseUrl || !hash) {
    throw new Error("UPSTREAM_ERROR: MangaDex@Home 未返回有效的页面节点信息");
  }
  var mode = dataSaver ? "data-saver" : "data";
  var files = dataSaver ? chapter.dataSaver : chapter.data;
  if (!Array.isArray(files) || files.length === 0) {
    mode = dataSaver ? "data" : "data-saver";
    files = dataSaver ? chapter.data : chapter.dataSaver;
  }
  if (!Array.isArray(files)) {
    throw new Error("UPSTREAM_ERROR: 章节页面列表为空");
  }
  var pages = files.map(function (fileName, idx) {
    return {
      index: idx,
      url: baseUrl + "/" + mode + "/" + encodeURIComponent(hash) + "/" + encodeURIComponent(String(fileName))
    };
  });
  return {
    chapterId: chapterId,
    readingDirection: "rtl",
    defaultHeaders: ASSET_HEADERS,
    pages: pages
  };
}

globalThis.plugin = {
  test: test,
  testConnection: test,
  comicBrowse: comicBrowse,
  comicSearch: comicSearch,
  comicDetail: comicDetail,
  comicChapterPages: comicChapterPages
};
