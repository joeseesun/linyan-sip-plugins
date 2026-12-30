// Community sip-plugin/v2.2 comic source: self-hosted Komga & Kavita servers.
// Author: 林砚舟 (linyan-dev) · MIT License
// Runs inside Sip's synchronous Boa JS sandbox (pure sync calls, no Promises).

var USER_AGENT = "Sip-Komga-Kavita/1.0 (+https://github.com/joeseesun/linyan-sip-plugins)";
var PAGE_SIZE = 20;

function trimSlash(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function requireConfig(ctx) {
  var s = (ctx && ctx.settings) || {};
  var serverType = String(s.serverType || "komga").trim().toLowerCase();
  if (serverType !== "komga" && serverType !== "kavita") {
    serverType = "komga";
  }
  var baseUrl = trimSlash(s.serverUrl);
  if (!baseUrl) {
    throw new Error("NOT_CONFIGURED: 请先填写服务器地址（serverUrl）");
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    throw new Error("NOT_CONFIGURED: 服务器地址必须以 http:// 或 https:// 开头");
  }
  var username = String(s.username || "").trim();
  var password = String(s.password || "");
  var apiKey = String(s.apiKey || "").trim();
  if (!apiKey && (!username || !password)) {
    throw new Error("NOT_CONFIGURED: 请填写 API Key 或同时填写用户名与密码");
  }
  return {
    serverType: serverType,
    baseUrl: baseUrl,
    username: username,
    password: password,
    apiKey: apiKey
  };
}

function normalizeDirection(raw) {
  var v = String(raw || "").toUpperCase();
  if (v === "RIGHT_TO_LEFT" || v === "RTL" || v === "MANGA") return "rtl";
  if (v === "VERTICAL") return "vertical";
  if (v === "WEBTOON") return "webtoon";
  if (v === "LEFT_TO_RIGHT" || v === "LTR") return "ltr";
  return undefined;
}

function parseJsonSafe(text, label) {
  try {
    return JSON.parse(text || "null");
  } catch (_e) {
    throw new Error("UPSTREAM_ERROR: " + label + " 返回了无效的 JSON");
  }
}

function toPageInt(raw) {
  var n = parseInt(String(raw === undefined || raw === null ? 1 : raw), 10);
  if (!isFinite(n) || n < 1) return 1;
  return n;
}

function kvGet(key) {
  try {
    if (typeof sip !== "undefined" && sip.kv && typeof sip.kv.get === "function") {
      return sip.kv.get(key);
    }
  } catch (_e) { /* ignore */ }
  return null;
}

function kvSet(key, val) {
  try {
    if (typeof sip !== "undefined" && sip.kv && typeof sip.kv.set === "function") {
      sip.kv.set(key, val);
    }
  } catch (_e) { /* ignore */ }
}

function kvDelete(key) {
  try {
    if (typeof sip !== "undefined" && sip.kv && typeof sip.kv.delete === "function") {
      sip.kv.delete(key);
    }
  } catch (_e) { /* ignore */ }
}

// ── Komga ────────────────────────────────────────────────────────────────────

function komgaHeaders(cfg) {
  var headers = {
    Accept: "application/json",
    "User-Agent": USER_AGENT
  };
  if (cfg.apiKey) {
    headers["X-API-Key"] = cfg.apiKey;
  } else {
    headers["Authorization"] = "Basic " + sip.utils.base64Encode(cfg.username + ":" + cfg.password);
  }
  return headers;
}

function komgaImageHeaders(cfg) {
  if (cfg.apiKey) {
    return { "X-API-Key": cfg.apiKey };
  }
  return { Authorization: "Basic " + sip.utils.base64Encode(cfg.username + ":" + cfg.password) };
}

function komgaFetch(cfg, path) {
  var res = sip.http.fetch({
    url: cfg.baseUrl + path,
    method: "GET",
    headers: komgaHeaders(cfg)
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error("AUTH_EXPIRED: Komga 鉴权失败（HTTP " + res.status + "），请检查 API Key 或账号密码");
  }
  if (!res.ok) {
    throw new Error("UPSTREAM_ERROR: Komga 请求失败（HTTP " + res.status + "）");
  }
  return parseJsonSafe(res.body, "Komga");
}

function komgaSeriesToItem(cfg, s, imgHeaders) {
  var meta = s.metadata || {};
  var booksMeta = s.booksMetadata || {};
  var authors = [];
  if (Array.isArray(booksMeta.authors)) {
    for (var i = 0; i < booksMeta.authors.length; i++) {
      var a = booksMeta.authors[i];
      if (a && a.name && authors.indexOf(a.name) === -1) authors.push(a.name);
    }
  }
  return {
    id: String(s.id || ""),
    title: String(meta.title || s.name || s.id || ""),
    coverUrl: cfg.baseUrl + "/api/v1/series/" + encodeURIComponent(String(s.id || "")) + "/thumbnail",
    coverHeaders: imgHeaders,
    description: String(booksMeta.summary || meta.summary || ""),
    authors: authors,
    tags: Array.isArray(booksMeta.tags) ? booksMeta.tags : (Array.isArray(meta.tags) ? meta.tags : []),
    status: meta.status ? String(meta.status).toLowerCase() : undefined,
    chapterCount: typeof s.booksCount === "number" ? s.booksCount : undefined,
    readingDirection: normalizeDirection(meta.readingDirection)
  };
}

function komgaSortParam(sort) {
  var key = String(sort || "").toLowerCase();
  if (key === "updated" || key === "recent" || key === "latest") return "lastModifiedDate,desc";
  if (key === "created" || key === "new") return "createdDate,desc";
  return "metadata.titleSort,asc";
}

function komgaTest(cfg) {
  var data = komgaFetch(cfg, "/api/v1/series?page=0&size=1");
  var total = typeof data.totalElements === "number" ? data.totalElements : (Array.isArray(data.content) ? data.content.length : 0);
  return { ok: true, message: "Komga 连接成功 · 共 " + total + " 个系列" };
}

function komgaBrowse(cfg, input) {
  var page = toPageInt(input && input.page);
  var sort = komgaSortParam(input && input.sort);
  var path = "/api/v1/series?page=" + (page - 1) + "&size=" + PAGE_SIZE + "&sort=" + encodeURIComponent(sort);
  if (input && input.category) {
    path += "&library_id=" + encodeURIComponent(String(input.category));
  }
  var data = komgaFetch(cfg, path);
  var rows = Array.isArray(data && data.content) ? data.content : [];
  var imgHeaders = komgaImageHeaders(cfg);
  var items = rows.map(function (s) { return komgaSeriesToItem(cfg, s, imgHeaders); });
  var hasMore = data && data.last === false;
  return {
    items: items,
    hasMore: Boolean(hasMore),
    nextCursor: hasMore ? String(page + 1) : null,
    defaultHeaders: imgHeaders
  };
}

function komgaSearch(cfg, input) {
  var query = String((input && input.query) || "").trim();
  if (!query) return komgaBrowse(cfg, input);
  var page = toPageInt(input && input.page);
  var path = "/api/v1/series?search=" + encodeURIComponent(query) + "&page=" + (page - 1) + "&size=" + PAGE_SIZE;
  var data = komgaFetch(cfg, path);
  var rows = Array.isArray(data && data.content) ? data.content : [];
  var imgHeaders = komgaImageHeaders(cfg);
  var items = rows.map(function (s) { return komgaSeriesToItem(cfg, s, imgHeaders); });
  var hasMore = data && data.last === false;
  return {
    items: items,
    hasMore: Boolean(hasMore),
    nextCursor: hasMore ? String(page + 1) : null,
    defaultHeaders: imgHeaders
  };
}

function komgaDetail(cfg, input) {
  var seriesId = String((input && input.seriesId) || "").trim();
  if (!seriesId) throw new Error("NOT_CONFIGURED: 缺少 seriesId 参数");
  var s = komgaFetch(cfg, "/api/v1/series/" + encodeURIComponent(seriesId));
  var booksResp = komgaFetch(cfg, "/api/v1/series/" + encodeURIComponent(seriesId) + "/books?size=500&sort=metadata.numberSort,asc");
  var books = Array.isArray(booksResp && booksResp.content) ? booksResp.content : [];
  var meta = s.metadata || {};
  var booksMeta = s.booksMetadata || {};
  var authors = [];
  if (Array.isArray(booksMeta.authors)) {
    for (var i = 0; i < booksMeta.authors.length; i++) {
      var a = booksMeta.authors[i];
      if (a && a.name && authors.indexOf(a.name) === -1) authors.push(a.name);
    }
  }
  var chapters = books.map(function (b) {
    var bm = b.metadata || {};
    return {
      id: String(b.id || ""),
      title: String(bm.title || b.name || ("第 " + (bm.number || b.number || "") + " 话")),
      number: bm.number !== undefined && bm.number !== null ? String(bm.number) : (b.number !== undefined ? String(b.number) : undefined),
      publishedAt: bm.releaseDate || b.created || undefined
    };
  });
  return {
    id: String(s.id || seriesId),
    title: String(meta.title || s.name || seriesId),
    altTitles: meta.titleSort && meta.titleSort !== meta.title ? [String(meta.titleSort)] : [],
    coverUrl: cfg.baseUrl + "/api/v1/series/" + encodeURIComponent(String(s.id || seriesId)) + "/thumbnail",
    coverHeaders: komgaImageHeaders(cfg),
    description: String(booksMeta.summary || meta.summary || ""),
    authors: authors,
    tags: Array.isArray(booksMeta.tags) ? booksMeta.tags : (Array.isArray(meta.tags) ? meta.tags : []),
    status: meta.status ? String(meta.status).toLowerCase() : undefined,
    readingDirection: normalizeDirection(meta.readingDirection),
    chapters: chapters
  };
}

function komgaChapterPages(cfg, input) {
  var chapterId = String((input && input.chapterId) || "").trim();
  if (!chapterId) throw new Error("NOT_CONFIGURED: 缺少 chapterId 参数");
  var list = komgaFetch(cfg, "/api/v1/books/" + encodeURIComponent(chapterId) + "/pages");
  if (!Array.isArray(list)) {
    throw new Error("UPSTREAM_ERROR: Komga 章节页面列表格式异常");
  }
  var imgHeaders = komgaImageHeaders(cfg);
  var pages = list.map(function (p, idx) {
    var num = typeof p.number === "number" ? p.number : (idx + 1);
    var item = {
      index: idx,
      url: cfg.baseUrl + "/api/v1/books/" + encodeURIComponent(chapterId) + "/pages/" + num
    };
    if (typeof p.width === "number" && p.width > 0) item.width = p.width;
    if (typeof p.height === "number" && p.height > 0) item.height = p.height;
    return item;
  });
  return {
    chapterId: chapterId,
    defaultHeaders: imgHeaders,
    pages: pages
  };
}

// ── Kavita ───────────────────────────────────────────────────────────────────

function kavitaTokenCacheKey(cfg) {
  var seed = cfg.baseUrl + "|" + (cfg.apiKey || cfg.username);
  return "kavita_jwt_" + sip.utils.sha256(seed).slice(0, 20);
}

function kavitaAuthenticate(cfg, forceRefresh) {
  var key = kvGet(kavitaTokenCacheKey(cfg));
  if (!forceRefresh && key) {
    return key;
  }
  var res;
  if (cfg.apiKey) {
    res = sip.http.fetch({
      url: cfg.baseUrl + "/api/Plugin/authenticate?apiKey=" + encodeURIComponent(cfg.apiKey) + "&pluginName=Sip",
      method: "POST",
      headers: {
        Accept: "application/json",
        "User-Agent": USER_AGENT
      }
    });
  } else {
    res = sip.http.fetch({
      url: cfg.baseUrl + "/api/Account/login",
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT
      },
      body: JSON.stringify({ username: cfg.username, password: cfg.password })
    });
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error("AUTH_EXPIRED: Kavita 认证失败（HTTP " + res.status + "），请检查 Auth Key 或账号密码");
  }
  if (!res.ok) {
    throw new Error("UPSTREAM_ERROR: Kavita 认证请求失败（HTTP " + res.status + "）");
  }
  var data = parseJsonSafe(res.body, "Kavita Auth");
  var token = data && data.token ? String(data.token) : "";
  if (!token) {
    throw new Error("AUTH_EXPIRED: Kavita 未返回有效访问令牌");
  }
  kvSet(kavitaTokenCacheKey(cfg), token);
  return token;
}

function kavitaRequest(cfg, method, path, bodyObj) {
  var token = kavitaAuthenticate(cfg, false);
  for (var attempt = 0; attempt < 2; attempt++) {
    var headers = {
      Accept: "application/json",
      Authorization: "Bearer " + token,
      "User-Agent": USER_AGENT
    };
    var req = {
      url: cfg.baseUrl + path,
      method: method,
      headers: headers
    };
    if (bodyObj !== undefined) {
      headers["Content-Type"] = "application/json";
      req.body = JSON.stringify(bodyObj);
    }
    var res = sip.http.fetch(req);
    if ((res.status === 401 || res.status === 403) && attempt === 0) {
      kvDelete(kavitaTokenCacheKey(cfg));
      token = kavitaAuthenticate(cfg, true);
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error("AUTH_EXPIRED: Kavita 令牌已失效（HTTP " + res.status + "）");
    }
    if (!res.ok) {
      throw new Error("UPSTREAM_ERROR: Kavita 请求失败（HTTP " + res.status + "）");
    }
    return {
      data: parseJsonSafe(res.body, "Kavita"),
      headers: res.headers || {},
      token: token
    };
  }
  throw new Error("AUTH_EXPIRED: Kavita 鉴权重试失败");
}

function kavitaHeaderValue(headers, name) {
  if (!headers) return "";
  var lower = name.toLowerCase();
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === lower) return String(headers[keys[i]] || "");
  }
  return "";
}

function kavitaSeriesToItem(cfg, s, imgHeaders) {
  var id = String(s.id || s.seriesId || "");
  return {
    id: id,
    title: String(s.name || s.localizedName || s.originalName || id),
    coverUrl: cfg.baseUrl + "/api/Image/series-cover?seriesId=" + encodeURIComponent(id),
    coverHeaders: imgHeaders,
    description: "",
    authors: [],
    tags: []
  };
}

function kavitaTest(cfg) {
  var resp = kavitaRequest(cfg, "POST", "/api/Series/all-v2?PageNumber=1&PageSize=1", {});
  var paginationRaw = kavitaHeaderValue(resp.headers, "x-pagination");
  var totalNote = "";
  if (paginationRaw) {
    try {
      var pg = JSON.parse(paginationRaw);
      if (typeof pg.TotalItems === "number") totalNote = " · 共 " + pg.TotalItems + " 个系列";
    } catch (_e) { /* ignore */ }
  }
  return { ok: true, message: "Kavita 连接成功" + totalNote };
}

function kavitaBrowse(cfg, input) {
  var page = toPageInt(input && input.page);
  var body = {};
  if (input && input.sort) {
    var sortKey = String(input.sort).toLowerCase();
    if (sortKey === "updated" || sortKey === "recent" || sortKey === "latest") {
      body.sortOptions = { sortField: 4, isAscending: false };
    } else if (sortKey === "created" || sortKey === "new") {
      body.sortOptions = { sortField: 2, isAscending: false };
    } else {
      body.sortOptions = { sortField: 1, isAscending: true };
    }
  }
  if (input && input.category) {
    body.statements = [{ comparison: 0, field: 19, value: String(input.category) }];
    body.combination = 0;
  }
  var resp = kavitaRequest(
    cfg,
    "POST",
    "/api/Series/all-v2?PageNumber=" + page + "&PageSize=" + PAGE_SIZE,
    body
  );
  var list = Array.isArray(resp.data) ? resp.data : [];
  var imgHeaders = { Authorization: "Bearer " + resp.token };
  var items = list.map(function (s) { return kavitaSeriesToItem(cfg, s, imgHeaders); });

  var hasMore = list.length >= PAGE_SIZE;
  var paginationRaw = kavitaHeaderValue(resp.headers, "x-pagination");
  if (paginationRaw) {
    try {
      var pg = JSON.parse(paginationRaw);
      if (typeof pg.CurrentPage === "number" && typeof pg.TotalPages === "number") {
        hasMore = pg.CurrentPage < pg.TotalPages;
      }
    } catch (_e) { /* keep heuristic */ }
  }
  return {
    items: items,
    hasMore: hasMore,
    nextCursor: hasMore ? String(page + 1) : null,
    defaultHeaders: imgHeaders
  };
}

function kavitaSearch(cfg, input) {
  var query = String((input && input.query) || "").trim();
  if (!query) return kavitaBrowse(cfg, input);
  var resp = kavitaRequest(
    cfg,
    "GET",
    "/api/Search/search?queryString=" + encodeURIComponent(query)
  );
  var series = (resp.data && Array.isArray(resp.data.series)) ? resp.data.series : [];
  var imgHeaders = { Authorization: "Bearer " + resp.token };
  var items = series.map(function (s) { return kavitaSeriesToItem(cfg, s, imgHeaders); });
  return {
    items: items,
    hasMore: false,
    nextCursor: null,
    defaultHeaders: imgHeaders
  };
}

function kavitaExtractNames(list) {
  var out = [];
  if (!Array.isArray(list)) return out;
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    var nm = typeof item === "string" ? item : (item && (item.name || item.title));
    if (nm && out.indexOf(nm) === -1) out.push(String(nm));
  }
  return out;
}

function kavitaDetail(cfg, input) {
  var seriesId = String((input && input.seriesId) || "").trim();
  if (!seriesId) throw new Error("NOT_CONFIGURED: 缺少 seriesId 参数");
  var seriesResp = kavitaRequest(cfg, "GET", "/api/Series/" + encodeURIComponent(seriesId));
  var s = seriesResp.data || {};
  var meta = {};
  try {
    meta = kavitaRequest(cfg, "GET", "/api/Series/metadata?seriesId=" + encodeURIComponent(seriesId)).data || {};
  } catch (_e) { /* metadata optional */ }
  var volResp = kavitaRequest(cfg, "GET", "/api/Series/volumes?seriesId=" + encodeURIComponent(seriesId));
  var volumes = Array.isArray(volResp.data) ? volResp.data : [];
  var chapters = [];
  for (var v = 0; v < volumes.length; v++) {
    var vol = volumes[v] || {};
    var volLabel = vol.name ? String(vol.name) : (vol.number !== undefined ? String(vol.number) : undefined);
    var chList = Array.isArray(vol.chapters) ? vol.chapters : [];
    for (var c = 0; c < chList.length; c++) {
      var ch = chList[c] || {};
      var chTitle = ch.titleName || ch.title || ch.range || ("第 " + (ch.number || ch.minNumber || (c + 1)) + " 话");
      chapters.push({
        id: String(ch.id || ""),
        title: String(chTitle),
        number: ch.number !== undefined && ch.number !== null ? String(ch.number) : undefined,
        volume: volLabel,
        publishedAt: ch.releaseDate || ch.created || undefined
      });
    }
  }
  var authors = kavitaExtractNames(meta.writers).concat(kavitaExtractNames(meta.pencillers));
  var dedupAuthors = [];
  for (var a = 0; a < authors.length; a++) {
    if (dedupAuthors.indexOf(authors[a]) === -1) dedupAuthors.push(authors[a]);
  }
  var tags = kavitaExtractNames(meta.genres).concat(kavitaExtractNames(meta.tags));
  var dedupTags = [];
  for (var t = 0; t < tags.length; t++) {
    if (dedupTags.indexOf(tags[t]) === -1) dedupTags.push(tags[t]);
  }
  var altTitles = [];
  if (s.originalName && s.originalName !== s.name) altTitles.push(String(s.originalName));
  if (s.localizedName && s.localizedName !== s.name) altTitles.push(String(s.localizedName));
  var statusMap = { 0: "ongoing", 1: "hiatus", 2: "ended", 3: "abandoned", 4: "ended" };
  var status = typeof meta.publicationStatus === "number" ? statusMap[meta.publicationStatus] : undefined;
  return {
    id: String(s.id || seriesId),
    title: String(s.name || s.localizedName || seriesId),
    altTitles: altTitles,
    coverUrl: cfg.baseUrl + "/api/Image/series-cover?seriesId=" + encodeURIComponent(String(s.id || seriesId)),
    coverHeaders: { Authorization: "Bearer " + seriesResp.token },
    description: String(meta.summary || ""),
    authors: dedupAuthors,
    tags: dedupTags,
    status: status,
    chapters: chapters
  };
}

function kavitaChapterPages(cfg, input) {
  var chapterId = String((input && input.chapterId) || "").trim();
  if (!chapterId) throw new Error("NOT_CONFIGURED: 缺少 chapterId 参数");
  var infoResp = kavitaRequest(
    cfg,
    "GET",
    "/api/Reader/get-chapter-info?chapterId=" + encodeURIComponent(chapterId) + "&extractPdf=false&includeDimensions=true"
  );
  var info = infoResp.data || {};
  var count = parseInt(String(info.pages || 0), 10);
  if (!isFinite(count) || count < 0) count = 0;
  var dimsByPage = {};
  if (Array.isArray(info.pageDimensions)) {
    for (var d = 0; d < info.pageDimensions.length; d++) {
      var dim = info.pageDimensions[d];
      if (dim && typeof dim.pageNumber === "number") {
        dimsByPage[dim.pageNumber] = dim;
      }
    }
  }
  var pages = [];
  for (var i = 0; i < count; i++) {
    var pageItem = {
      index: i,
      url: cfg.baseUrl + "/api/Reader/image?chapterId=" + encodeURIComponent(chapterId) + "&page=" + i
    };
    var metaDim = dimsByPage[i] || dimsByPage[i + 1];
    if (metaDim) {
      if (typeof metaDim.width === "number" && metaDim.width > 0) pageItem.width = metaDim.width;
      if (typeof metaDim.height === "number" && metaDim.height > 0) pageItem.height = metaDim.height;
    }
    pages.push(pageItem);
  }
  return {
    chapterId: chapterId,
    defaultHeaders: { Authorization: "Bearer " + infoResp.token },
    pages: pages
  };
}

// ── Plugin Entrypoints ───────────────────────────────────────────────────────

function test(ctx) {
  var cfg = requireConfig(ctx);
  return cfg.serverType === "kavita" ? kavitaTest(cfg) : komgaTest(cfg);
}

function comicBrowse(ctx, input) {
  var cfg = requireConfig(ctx);
  return cfg.serverType === "kavita" ? kavitaBrowse(cfg, input) : komgaBrowse(cfg, input);
}

function comicSearch(ctx, input) {
  var cfg = requireConfig(ctx);
  return cfg.serverType === "kavita" ? kavitaSearch(cfg, input) : komgaSearch(cfg, input);
}

function comicDetail(ctx, input) {
  var cfg = requireConfig(ctx);
  return cfg.serverType === "kavita" ? kavitaDetail(cfg, input) : komgaDetail(cfg, input);
}

function comicChapterPages(ctx, input) {
  var cfg = requireConfig(ctx);
  return cfg.serverType === "kavita" ? kavitaChapterPages(cfg, input) : komgaChapterPages(cfg, input);
}

globalThis.plugin = {
  test: test,
  testConnection: test,
  comicBrowse: comicBrowse,
  comicSearch: comicSearch,
  comicDetail: comicDetail,
  comicChapterPages: comicChapterPages
};
