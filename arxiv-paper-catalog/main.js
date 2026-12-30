// Community sip-plugin/v2 catalog browser: Multi-industry classic & frontier papers library.
// Author: 林砚舟 (linyan-dev) · MIT License
// v1.2.0: CDN pre-translated snapshots (DeepSeek + Google fallback) + tiered sip.kv cache + stale fallback.
// Search remains 100% live. Runs inside Sip's isolated Boa JS sandbox.

var USER_AGENT = "Sip-Paper-Catalog/1.2 (+https://github.com/joeseesun/linyan-sip-plugins)";
var HF_DAILY_API = "https://huggingface.co/api/daily_papers";
var ARXIV_API = "https://export.arxiv.org/api/query";
var OPENALEX_API = "https://api.openalex.org/works";
var CURATED_BASE_URL = "https://raw.githubusercontent.com/joeseesun/AI_Papers_2025/main/";
var CURATED_README_URL = CURATED_BASE_URL + "README.md";
var GOOGLE_TX_API = "https://translate.googleapis.com/translate_a/single";

var SNAPSHOT_CDN_BASE = "https://cdn.jsdelivr.net/gh/joeseesun/linyan-sip-plugins@snapshots/papers/";
var SNAPSHOT_RAW_BASE = "https://raw.githubusercontent.com/joeseesun/linyan-sip-plugins/snapshots/papers/";

var CURATED_CACHE_KEY = "papers_v12_curated";
var HF_DAILY_CACHE_KEY = "papers_v12_hf_daily";
var TTL_CURATED_SEC = 7 * 86400;
var TTL_OA_FIELD_SEC = 7 * 86400;
var TTL_HF_DAILY_SEC = 4 * 3600;
var TTL_ARXIV_CAT_SEC = 6 * 3600;

var OPENALEX_FIELDS = [
  { id: "17", name: "计算机科学与 AI", desc: "大模型、视觉、系统与软件工程高被引开放论文", query: "artificial intelligence machine learning" },
  { id: "20", name: "经济学与金融", desc: "宏观经济、市场设计、行为经济与量化金融", query: "economics finance market" },
  { id: "14", name: "商业与管理", desc: "商业模式、组织战略、创新与领导力", query: "business model strategy management" },
  { id: "32", name: "心理学与认知", desc: "行为决策、社会心理、认知科学与发展心理", query: "psychology cognition behavior" },
  { id: "27", name: "医学与临床", desc: "循证医学、临床研究、流行病学与公共卫生", query: "medicine clinical health" },
  { id: "13", name: "生命科学与分子生物", desc: "CRISPR、基因组学、蛋白质折叠与细胞生物", query: "genetics molecular biology protein" },
  { id: "28", name: "神经科学", desc: "大脑机制、学习记忆、计算神经科学", query: "neuroscience brain cognitive" },
  { id: "31", name: "物理学与天文学", desc: "量子物理、天体物理、凝聚态与引力波", query: "physics quantum astrophysics" },
  { id: "26", name: "数学", desc: "纯数学、概率统计、优化理论与图论", query: "mathematics optimization probability" },
  { id: "22", name: "工程与机器人", desc: "控制理论、机器人、芯片与自动驾驶", query: "engineering robotics control" },
  { id: "21", name: "能源与电池", desc: "锂电池、固态电解质、光伏与碳中和", query: "energy battery solar" },
  { id: "25", name: "材料科学", desc: "钙钛矿、二维材料、超导与纳米材料", query: "materials graphene perovskite" },
  { id: "33", name: "社会科学", desc: "社会学、教育学、传播学、法学与政治学", query: "social science education policy" },
  { id: "12", name: "人文与艺术", desc: "历史、哲学、语言学、文学与设计理论", query: "philosophy history linguistics" }
];

var ARXIV_CATEGORIES = [
  { id: "cs.AI", name: "人工智能 · cs.AI", desc: "推理、规划、多智能体与通用智能" },
  { id: "cs.CL", name: "计算语言学与 LLM · cs.CL", desc: "大模型、对齐、RAG 与自然语言处理" },
  { id: "cs.LG", name: "机器学习 · cs.LG", desc: "强化学习、预训练与理论方法" },
  { id: "cs.CV", name: "计算机视觉 · cs.CV", desc: "多模态、视频生成与图像理解" },
  { id: "cs.SE", name: "软件工程 · cs.SE", desc: "AI 编程、代码智能体与系统架构" },
  { id: "cs.IR", name: "信息检索 · cs.IR", desc: "搜索、推荐与知识库检索" },
  { id: "cs.RO", name: "机器人 · cs.RO", desc: "具身智能、操作与导航" },
  { id: "q-fin", name: "量化金融 · q-fin.*", desc: "金融建模、交易与风险分析" },
  { id: "q-bio", name: "定量生物学 · q-bio.*", desc: "计算生物、神经与基因组建模" },
  { id: "econ", name: "经济学 · econ.*", desc: "计量经济、博弈论与理论经济" },
  { id: "physics", name: "物理学 · physics.*", desc: "前沿物理开放论文" },
  { id: "math", name: "数学 · math.*", desc: "数学与理论研究开放论文" }
];

function decodeXml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(xml, tag) {
  var re = new RegExp(
    "<(?:[a-z0-9_-]+:)?" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?" + tag + ">",
    "i"
  );
  var m = String(xml || "").match(re);
  return m ? decodeXml(m[1].replace(/<[^>]+>/g, " ")) : "";
}

function extractAuthorsFromXml(entryXml) {
  var out = [];
  var re = /<author(?:\s[^>]*)?>([\s\S]*?)<\/author>/gi;
  var m;
  while ((m = re.exec(String(entryXml || ""))) !== null) {
    var name = extractTag(m[1], "name");
    if (name) out.push(name);
    if (out.length >= 3) break;
  }
  return out;
}

function normalizeArxivId(raw) {
  var s = String(raw || "").trim();
  if (s.indexOf("arxiv:") === 0) s = s.slice(6);
  var fromUrl = s.match(/arxiv\.org\/(?:abs|pdf)\/([a-z0-9._/-]+?)(?:\.pdf)?(?:[?#]|$)/i);
  if (fromUrl) return fromUrl[1];
  return s.replace(/^arxiv:/i, "").replace(/\.pdf$/i, "").trim();
}

function isLikelyArxivId(q) {
  var s = String(q || "").trim();
  if (/arxiv\.org\/(?:abs|pdf)\//i.test(s)) return true;
  if (/^arxiv:\s*[a-z0-9._/-]+$/i.test(s)) return true;
  if (/^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(s)) return true;
  return false;
}

function hasCjk(text) {
  return /[\u3400-\u9fff]/.test(String(text || ""));
}

function cleanSingleLine(s, maxLen) {
  var out = String(s || "").replace(/\s+/g, " ").trim();
  if (maxLen && out.length > maxLen) out = out.slice(0, maxLen).trim() + "…";
  return out;
}

function firstSentence(s, maxLen) {
  var clean = cleanSingleLine(s, 0);
  if (!clean) return "";
  var m = clean.match(/^(.{25,180}?[.!?])(?:\s|$)/);
  if (m) return m[1];
  return cleanSingleLine(clean, maxLen || 140);
}

function formatCites(n) {
  var num = Number(n || 0);
  if (!num || num <= 0) return "";
  if (num >= 10000) return (num / 10000).toFixed(1) + "万引用";
  return num + " 引用";
}

function sanitizePdfFileName(title, fallbackId) {
  var clean = String(title || "")
    .replace(/\|.*$/, "")
    .replace(/—.*$/, "")
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length > 72) clean = clean.slice(0, 72).trim();
  var fid = String(fallbackId || "").replace(/[^a-zA-Z0-9._-]+/g, "_");
  if (!clean) return (fid || "paper") + ".pdf";
  return fid ? (clean + " [" + fid + "].pdf") : (clean + ".pdf");
}

function getMaxResults(settings) {
  var n = parseInt(String((settings && settings.maxResults) || "20"), 10);
  if (!n || n < 5) return 20;
  if (n > 30) return 30;
  return n;
}

function shouldTranslate(settings) {
  return !settings || settings.bilingualTitles !== false;
}

function reconstructAbstract(inv, maxWords, maxChars) {
  if (!inv || typeof inv !== "object") return "";
  var limitWords = maxWords || 180;
  var limitChars = maxChars || 950;
  var words = [];
  var keys = Object.keys(inv);
  for (var i = 0; i < keys.length; i++) {
    var word = keys[i];
    var posArr = inv[word];
    if (!Array.isArray(posArr)) continue;
    for (var j = 0; j < posArr.length; j++) {
      var pos = posArr[j];
      if (pos >= 0 && pos < limitWords) words[pos] = word;
    }
  }
  var joined = [];
  for (var k = 0; k < words.length; k++) {
    if (words[k]) joined.push(words[k]);
  }
  return cleanSingleLine(joined.join(" "), limitChars);
}

// ---- KV Cache + Snapshot Helpers ----

function readKvJson(key) {
  try {
    if (sip.kv && typeof sip.kv.get === "function") {
      var raw = sip.kv.get(key);
      if (raw) return JSON.parse(raw);
    }
  } catch (_e) { /* ignore cache read errors */ }
  return null;
}

function writeKvJson(key, value) {
  try {
    if (sip.kv && typeof sip.kv.set === "function") {
      sip.kv.set(key, JSON.stringify(value));
    }
  } catch (_e) { /* ignore cache write errors */ }
}

function fetchSnapshotJson(fileName, isValidData) {
  var urls = [SNAPSHOT_CDN_BASE + fileName, SNAPSHOT_RAW_BASE + fileName];
  for (var i = 0; i < urls.length; i++) {
    try {
      var res = sip.http.fetch({
        url: urls[i],
        method: "GET",
        headers: { Accept: "application/json", "User-Agent": USER_AGENT }
      });
      if (!res || !res.ok || !res.body) continue;
      var parsed = JSON.parse(res.body);
      if (isValidData(parsed)) {
        return parsed;
      }
    } catch (_e) { /* try next mirror */ }
  }
  return null;
}

function loadWithCacheAndSnapshot(cacheKey, ttlSec, snapshotFile, isValidData, liveLoaderFn, forceRefresh) {
  var nowSec = Math.floor(Date.now() / 1000);
  var stale = readKvJson(cacheKey);
  var staleData = (stale && stale.data && isValidData(stale.data)) ? stale.data : null;

  if (!forceRefresh && staleData && stale.ts && (nowSec - stale.ts < ttlSec)) {
    return staleData;
  }

  var snap = fetchSnapshotJson(snapshotFile, isValidData);
  if (snap) {
    writeKvJson(cacheKey, { ts: nowSec, source: "snapshot", data: snap });
    return snap;
  }

  try {
    var liveData = liveLoaderFn();
    if (liveData && isValidData(liveData)) {
      writeKvJson(cacheKey, { ts: nowSec, source: "live", data: liveData });
      return liveData;
    }
  } catch (err) {
    if (staleData) {
      sip.log.info("Serving stale cache for " + cacheKey + " after live error");
      return staleData;
    }
    throw err;
  }

  if (staleData) return staleData;
  return null;
}

// ---- Free Google Translate helpers (fallback for live search / uncached routes) ----

function translateChunk(lines, sl, tl) {
  if (!lines || lines.length === 0) return lines;
  var joined = lines.map(function (l) {
    return String(l || "").replace(/\r?\n/g, " ").trim();
  }).join("\n");
  var url = GOOGLE_TX_API + "?client=gtx&sl=" + sl + "&tl=" + tl + "&dt=t&q=" + encodeURIComponent(joined);
  var res = sip.http.fetch({
    url: url,
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT }
  });
  if (!res.ok) return lines;
  var parsed = JSON.parse(res.body || "null");
  if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) return lines;
  var full = "";
  for (var i = 0; i < parsed[0].length; i++) {
    if (Array.isArray(parsed[0][i]) && typeof parsed[0][i][0] === "string") {
      full += parsed[0][i][0];
    }
  }
  var parts = full.split("\n");
  if (parts.length !== lines.length) return lines;
  return parts.map(function (p, idx) {
    var t = String(p || "").trim();
    return t || lines[idx];
  });
}

function translateLinesToZh(lines) {
  if (!lines || lines.length === 0) return [];
  var out = new Array(lines.length);
  var batch = [];
  var batchIdx = [];
  var batchChars = 0;

  function flush() {
    if (batch.length === 0) return;
    try {
      var res = translateChunk(batch, "en", "zh-CN");
      for (var j = 0; j < batchIdx.length; j++) {
        out[batchIdx[j]] = res[j] || batch[j];
      }
    } catch (_e) {
      for (var k = 0; k < batchIdx.length; k++) {
        out[batchIdx[k]] = batch[k];
      }
    }
    batch = [];
    batchIdx = [];
    batchChars = 0;
  }

  for (var i = 0; i < lines.length; i++) {
    var s = cleanSingleLine(lines[i], 180);
    if (!s || hasCjk(s)) {
      out[i] = s;
      continue;
    }
    if (batchChars + s.length > 900 && batch.length > 0) flush();
    batch.push(s);
    batchIdx.push(i);
    batchChars += s.length + 1;
  }
  flush();
  return out;
}

function translateQueryToEn(query) {
  if (!hasCjk(query)) return query;
  try {
    var arr = translateChunk([query], "zh-CN", "en");
    return (arr && arr[0]) ? String(arr[0]).trim() : query;
  } catch (_e) {
    return query;
  }
}

function buildRichPaperItem(p, displayName, enTitle, zi) {
  var subtitle = "";
  if (displayName !== enTitle && enTitle) {
    subtitle = enTitle;
  } else if (zi && zi !== p.enSummary) {
    subtitle = zi;
  }
  var summary = "";
  if (zi && p.enSummary && zi !== p.enSummary) {
    summary = zi + "\n\n" + p.enSummary;
  } else {
    summary = p.enSummary || zi || "";
  }
  var meta = Array.isArray(p.meta) ? p.meta.slice() : [];
  return {
    id: p.id,
    name: displayName,
    subtitle: subtitle,
    summary: summary,
    badge: p.badge || "",
    tags: Array.isArray(p.tags) ? p.tags : [],
    publishedAt: p.publishedAt || "",
    stats: p.stats || "",
    webUrl: p.webUrl || "",
    meta: meta,
    isFolder: false,
    path: p.path,
    format: "pdf",
    author: p.authorsText || "",
    size: p.size || "",
    supported: true
  };
}

function enrichPapersWithZh(papers, settings) {
  if (!papers || papers.length === 0) return [];
  if (!shouldTranslate(settings)) {
    return papers.map(function (p) {
      var et = String(p.enTitle || p.name || "").trim();
      return buildRichPaperItem(p, et, et, p.enIntro || "");
    });
  }
  var titles = [];
  var intros = [];
  for (var i = 0; i < papers.length; i++) {
    titles.push(papers[i].enTitle || papers[i].name || "");
    intros.push(papers[i].enIntro || "");
  }
  var zhTitles = translateLinesToZh(titles);
  var zhIntros = translateLinesToZh(intros);

  return papers.map(function (p, idx) {
    var zt = String(zhTitles[idx] || "").trim();
    var et = String(p.enTitle || p.name || "").trim();
    var displayName = (zt && zt !== et && hasCjk(zt)) ? zt : et;
    var zi = String(zhIntros[idx] || p.enIntro || "").trim();
    return buildRichPaperItem(p, displayName, et, zi);
  });
}

function renderCachedPapers(rawPapers, settings) {
  var limit = getMaxResults(settings);
  var sliced = Array.isArray(rawPapers) ? rawPapers.slice(0, limit) : [];
  if (sliced.length === 0) return [];

  if (!shouldTranslate(settings)) {
    return sliced.map(function (p) {
      var et = String(p.enTitle || p.name || "").trim();
      return buildRichPaperItem(p, et, et, p.enIntro || "");
    });
  }

  var hasAllPretranslated = true;
  for (var i = 0; i < sliced.length; i++) {
    var item = sliced[i] || {};
    var et = String(item.enTitle || "").trim();
    if (!item.zhTitle && !hasCjk(et)) {
      hasAllPretranslated = false;
      break;
    }
  }
  if (hasAllPretranslated) {
    return sliced.map(function (p) {
      var et = String(p.enTitle || p.name || "").trim();
      var zt = String(p.zhTitle || "").trim();
      var displayName = (zt && zt !== et && hasCjk(zt)) ? zt : et;
      var zi = String(p.zhIntro || p.enIntro || "").trim();
      return buildRichPaperItem(p, displayName, et, zi);
    });
  }

  // Partial pre-translation: translate only missing rows on demand
  var missing = [];
  var missingIdx = [];
  for (var j = 0; j < sliced.length; j++) {
    var cand = sliced[j] || {};
    if (!cand.zhTitle && !hasCjk(cand.enTitle || "")) {
      missing.push(cand);
      missingIdx.push(j);
    }
  }
  var translated = missing.length > 0 ? enrichPapersWithZh(missing, settings) : [];
  var txByIdx = {};
  for (var k = 0; k < missingIdx.length; k++) {
    txByIdx[missingIdx[k]] = translated[k];
  }
  return sliced.map(function (p, idx) {
    if (txByIdx[idx]) return txByIdx[idx];
    var et = String(p.enTitle || p.name || "").trim();
    var zt = String(p.zhTitle || "").trim();
    var displayName = (zt && zt !== et && hasCjk(zt)) ? zt : et;
    var zi = String(p.zhIntro || p.enIntro || "").trim();
    return buildRichPaperItem(p, displayName, et, zi);
  });
}

// ---- Engine 1: HuggingFace Daily Papers ----

function fetchHuggingFaceDailyRaw() {
  var res = sip.http.fetch({
    url: HF_DAILY_API + "?limit=30",
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT }
  });
  if (!res.ok) throw new Error("HuggingFace Daily Papers 请求失败（HTTP " + res.status + "）");
  var list = JSON.parse(res.body || "[]");
  if (!Array.isArray(list)) return { papers: [] };
  var papers = [];
  for (var i = 0; i < list.length; i++) {
    var row = list[i] || {};
    var p = row.paper || {};
    var arxivId = normalizeArxivId(p.id || "");
    var title = cleanSingleLine(row.title || p.title || "", 180);
    if (!arxivId || !title) continue;
    var authorNames = [];
    if (Array.isArray(p.authors)) {
      for (var a = 0; a < p.authors.length && a < 3; a++) {
        if (p.authors[a] && p.authors[a].name) authorNames.push(p.authors[a].name);
      }
    }
    var upvotes = Number(p.upvotes || 0);
    var fullSummary = cleanSingleLine(p.summary || row.summary || "", 950);
    var pubDate = String(row.publishedAt || p.publishedAt || "").slice(0, 10);
    var sizeParts = [];
    if (upvotes > 0) sizeParts.push(upvotes + " 赞");
    sizeParts.push(arxivId);
    papers.push({
      id: "arxiv:" + arxivId,
      path: "arxiv:" + arxivId,
      enTitle: title,
      enIntro: firstSentence(fullSummary, 160),
      enSummary: fullSummary,
      authorsText: authorNames.join(", "),
      stats: upvotes > 0 ? (upvotes + " 赞") : "",
      badge: upvotes >= 50 ? "热榜精选" : "",
      publishedAt: pubDate,
      tags: ["HuggingFace", "AI 前沿"],
      webUrl: "https://huggingface.co/papers/" + arxivId,
      meta: [
        { label: "来源", value: "HuggingFace Daily Papers" },
        { label: "arXiv 编号", value: arxivId },
        { label: "PDF 直链", value: "https://arxiv.org/pdf/" + arxivId + ".pdf" }
      ],
      size: sizeParts.join(" · ")
    });
  }
  return { papers: papers };
}

function isPaperListValid(d) {
  return Boolean(d && Array.isArray(d.papers) && d.papers.length > 0);
}

function loadHuggingFaceDaily(settings, forceRefresh) {
  var data = loadWithCacheAndSnapshot(
    HF_DAILY_CACHE_KEY,
    TTL_HF_DAILY_SEC,
    "hf-daily.json",
    isPaperListValid,
    fetchHuggingFaceDailyRaw,
    forceRefresh
  );
  return renderCachedPapers(data ? data.papers : [], settings);
}

// ---- Engine 2: Curated 122 AI Classic Papers (AI_Papers_2025) ----

function parseCuratedMarkdown(md) {
  var lines = String(md || "").split(/\r?\n/);
  var sections = [];
  var papers = [];
  var currentSec = null;
  var currentSeries = "";
  var currentPaper = null;

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    var secM = line.match(/^##\s+(\d+)\.\s*(.+)$/);
    if (secM) {
      if (line.indexOf("使用说明") !== -1) {
        currentSec = null;
        currentPaper = null;
        continue;
      }
      var secTitle = secM[2].trim();
      var parts = secTitle.split(/\s+-\s+/);
      var shortZh = parts.length > 1 ? parts[1].trim() : secTitle;
      currentSec = { id: secM[1], title: shortZh, fullTitle: secTitle, count: 0 };
      sections.push(currentSec);
      currentSeries = "";
      currentPaper = null;
      continue;
    }
    if (!currentSec) continue;

    var serM = line.match(/^###\s+(.+)$/);
    if (serM) {
      currentSeries = serM[1].trim();
      currentPaper = null;
      continue;
    }

    var paperM = line.match(/^####\s+(⭐+)?\s*\[([^\]]+)\]\(([^)]+\.pdf)\)/i);
    if (paperM) {
      var starRaw = paperM[1] || "";
      var stars = starRaw.length || 3;
      var fileName = paperM[3].trim();
      currentPaper = {
        id: "gh-pdf:" + encodeURIComponent(fileName),
        fileName: fileName,
        title: paperM[2].trim(),
        stars: stars,
        sectionId: currentSec.id,
        sectionName: currentSec.title,
        series: currentSeries,
        intro: "",
        reason: ""
      };
      papers.push(currentPaper);
      currentSec.count += 1;
      continue;
    }

    if (currentPaper) {
      var introM = line.match(/^\*\*一句话介绍\*\*[:：]\s*(.+)$/);
      if (introM) currentPaper.intro = introM[1].trim();
      var reasonM = line.match(/^\*\*推荐理由\*\*[:：]\s*(.+)$/);
      if (reasonM) currentPaper.reason = reasonM[1].trim();
    }
  }
  return { sections: sections, papers: papers };
}

function isCuratedValid(d) {
  return Boolean(d && Array.isArray(d.papers) && d.papers.length > 0 && Array.isArray(d.sections));
}

function loadCuratedIndex(forceRefresh) {
  return loadWithCacheAndSnapshot(
    CURATED_CACHE_KEY,
    TTL_CURATED_SEC,
    "curated.json",
    isCuratedValid,
    function () {
      var res = sip.http.fetch({
        url: CURATED_README_URL,
        method: "GET",
        headers: { Accept: "text/plain", "User-Agent": USER_AGENT }
      });
      if (!res.ok) throw new Error("读取 2025 AI 经典合集失败（HTTP " + res.status + "）");
      return parseCuratedMarkdown(res.body || "");
    },
    forceRefresh
  );
}

function curatedPaperToItem(p) {
  var tags = [];
  if (p.sectionName) tags.push(p.sectionName);
  if (p.series) tags.push(p.series);
  var badge = p.stars >= 5 ? "5★ 必读" : (p.stars + "★");
  var meta = [{ label: "所属专题", value: p.sectionName || "AI 必读合集" }];
  if (p.series) meta.push({ label: "系列脉络", value: p.series });
  meta.push({ label: "文件", value: p.fileName });
  return {
    id: p.id,
    name: p.title,
    subtitle: p.intro || "",
    summary: p.intro || "",
    reason: p.reason || "",
    badge: badge,
    tags: tags,
    webUrl: "https://github.com/joeseesun/AI_Papers_2025/blob/main/" + encodeURIComponent(p.fileName),
    meta: meta,
    isFolder: false,
    path: p.id,
    format: "pdf",
    author: p.series || "",
    size: p.sectionName || "",
    supported: true
  };
}

// ---- Engine 3: OpenAlex 14 Industries & Cross-Discipline OA Search ----

function fetchOpenAlexRaw(params, limit) {
  var url = OPENALEX_API + "?" + params;
  var res = sip.http.fetch({
    url: url,
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT }
  });
  if (!res.ok) throw new Error("OpenAlex 学术源请求失败（HTTP " + res.status + "）");
  var data = JSON.parse(res.body || "{}");
  var works = Array.isArray(data.results) ? data.results : [];
  var cap = limit || 30;
  var papers = [];
  for (var i = 0; i < works.length && papers.length < cap; i++) {
    var w = works[i] || {};
    var loc = w.best_oa_location || {};
    var pdfUrl = String(loc.pdf_url || "").trim();
    if (!pdfUrl || pdfUrl.indexOf("https://") !== 0) continue;
    var title = cleanSingleLine(w.display_name || "", 180);
    if (!title) continue;
    var authors = [];
    if (Array.isArray(w.authorships)) {
      for (var a = 0; a < w.authorships.length && a < 3; a++) {
        var nm = w.authorships[a] && w.authorships[a].author && w.authorships[a].author.display_name;
        if (nm) authors.push(nm);
      }
    }
    var fullAbs = reconstructAbstract(w.abstract_inverted_index, 180, 950);
    var cites = formatCites(w.cited_by_count);
    var pubYear = w.publication_year ? String(w.publication_year) : "";
    var meta = [];
    if (pubYear) meta.push(pubYear);
    if (cites) meta.push(cites);
    var metaFields = [{ label: "来源", value: "OpenAlex 开放学术库" }];
    if (pubYear) metaFields.push({ label: "发表年份", value: pubYear });
    if (cites) metaFields.push({ label: "引用次数", value: cites });
    var landingUrl = String(loc.landing_page_url || pdfUrl || "").trim();
    var encoded = encodeURIComponent(pdfUrl);
    papers.push({
      id: "url-pdf:" + encoded,
      path: "url-pdf:" + encoded,
      enTitle: title,
      enIntro: firstSentence(fullAbs, 160),
      enSummary: fullAbs,
      authorsText: authors.join(", "),
      publishedAt: pubYear,
      stats: cites,
      tags: ["开放获取", "OpenAlex"],
      webUrl: landingUrl.indexOf("https://") === 0 ? landingUrl : pdfUrl,
      meta: metaFields,
      size: meta.join(" · ")
    });
  }
  return papers;
}

function fetchOpenAlexWorks(params, settings) {
  return enrichPapersWithZh(fetchOpenAlexRaw(params, getMaxResults(settings)), settings);
}

function loadOpenAlexField(fieldId, settings, forceRefresh) {
  var data = loadWithCacheAndSnapshot(
    "papers_v12_oa_" + fieldId,
    TTL_OA_FIELD_SEC,
    "oa-field-" + fieldId + ".json",
    isPaperListValid,
    function () {
      var params = "filter=" + encodeURIComponent("open_access.is_oa:true,primary_topic.field.id:fields/" + fieldId) +
        "&sort=cited_by_count:desc&per-page=45&select=id,display_name,publication_year,cited_by_count,authorships,best_oa_location,abstract_inverted_index";
      return { papers: fetchOpenAlexRaw(params, 30) };
    },
    forceRefresh
  );
  return renderCachedPapers(data ? data.papers : [], settings);
}

// ---- Engine 4: arXiv Live Categories (with automatic OpenAlex fallback on 429) ----

function parseArxivAtom(xml) {
  var out = [];
  var re = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi;
  var m;
  while ((m = re.exec(String(xml || ""))) !== null) {
    var block = m[1];
    var arxivId = normalizeArxivId(extractTag(block, "id"));
    var title = extractTag(block, "title");
    if (!arxivId || !title || title === "Error") continue;
    var published = extractTag(block, "published").slice(0, 10);
    var fullSummary = cleanSingleLine(extractTag(block, "summary"), 950);
    var summary = firstSentence(fullSummary, 160);
    var authors = extractAuthorsFromXml(block);
    var meta = [];
    if (published) meta.push(published);
    meta.push(arxivId);
    out.push({
      id: "arxiv:" + arxivId,
      path: "arxiv:" + arxivId,
      enTitle: title,
      enIntro: summary,
      enSummary: fullSummary,
      authorsText: authors.join(", "),
      publishedAt: published,
      tags: ["arXiv"],
      webUrl: "https://arxiv.org/abs/" + arxivId,
      meta: [
        { label: "来源", value: "arXiv 预印本" },
        { label: "arXiv 编号", value: arxivId },
        { label: "PDF 直链", value: "https://arxiv.org/pdf/" + arxivId + ".pdf" }
      ],
      size: meta.join(" · ")
    });
  }
  return out;
}

function buildArxivCatQuery(catId) {
  if (catId === "physics" || catId === "math" || catId === "q-fin" || catId === "q-bio" || catId === "econ") {
    return "cat:" + catId + ".*";
  }
  return "cat:" + catId;
}

function fetchArxivCategoryRaw(catId) {
  var url = ARXIV_API + "?search_query=" + encodeURIComponent(buildArxivCatQuery(catId)) +
    "&start=0&max_results=30&sortBy=submittedDate&sortOrder=descending";
  try {
    var res = sip.http.fetch({
      url: url,
      method: "GET",
      headers: { Accept: "application/atom+xml, application/xml, */*", "User-Agent": USER_AGENT }
    });
    if (res.ok) {
      var parsed = parseArxivAtom(res.body || "");
      if (parsed.length > 0) return { papers: parsed };
    }
  } catch (_e) { /* fall through to OpenAlex fallback */ }

  var catObj = null;
  for (var i = 0; i < ARXIV_CATEGORIES.length; i++) {
    if (ARXIV_CATEGORIES[i].id === catId) {
      catObj = ARXIV_CATEGORIES[i];
      break;
    }
  }
  var fallbackQuery = catObj ? (catObj.id + " " + catObj.desc) : catId;
  var enQuery = translateQueryToEn(fallbackQuery);
  var oaParams = "search=" + encodeURIComponent(enQuery) +
    "&filter=" + encodeURIComponent("open_access.is_oa:true") +
    "&sort=publication_date:desc&per-page=40&select=id,display_name,publication_year,cited_by_count,authorships,best_oa_location,abstract_inverted_index";
  return { papers: fetchOpenAlexRaw(oaParams, 30) };
}

function loadArxivCategory(catId, settings, forceRefresh) {
  var data = loadWithCacheAndSnapshot(
    "papers_v12_arxiv_" + catId,
    TTL_ARXIV_CAT_SEC,
    "arxiv-" + catId + ".json",
    isPaperListValid,
    function () { return fetchArxivCategoryRaw(catId); },
    forceRefresh
  );
  return renderCachedPapers(data ? data.papers : [], settings);
}

// ---- Path parsing ----

function parseListPath(input) {
  var raw = String((input && input.path) || "/").trim() || "/";
  var forceRefresh = Boolean(input && input.force === true);
  var qIdx = raw.indexOf("?");
  if (qIdx !== -1) {
    var qs = raw.slice(qIdx + 1);
    raw = raw.slice(0, qIdx).trim() || "/";
    if (/(^|&)refresh=1(&|$)/.test(qs)) {
      forceRefresh = true;
    }
  }
  return { path: raw, forceRefresh: forceRefresh };
}

// ---- Plugin Entrypoints ----

function testConnection(ctx) {
  var settings = (ctx && ctx.settings) || {};
  var meta = fetchSnapshotJson("meta.json", function (d) { return Boolean(d && d.generatedAt); });
  if (meta) {
    var curatedCount = (meta.counts && meta.counts.curated) || 122;
    return {
      ok: true,
      message: "快照 CDN 已就绪 · " + curatedCount + " 篇 AI 经典 + 14 行业开放源 + 今日热榜（更新于 " + String(meta.generatedAt).slice(0, 10) + "）"
    };
  }
  var hfRes = sip.http.fetch({
    url: HF_DAILY_API + "?limit=1",
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT }
  });
  if (!hfRes.ok) throw new Error("HuggingFace 论文源不可达（HTTP " + hfRes.status + "）");
  var curated = loadCuratedIndex(false);
  var oaRes = sip.http.fetch({
    url: OPENALEX_API + "?filter=open_access.is_oa:true&per-page=1&select=id",
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT }
  });
  if (!oaRes.ok) throw new Error("OpenAlex 全学科源不可达（HTTP " + oaRes.status + "）");

  var txNote = "";
  if (shouldTranslate(settings)) {
    try {
      var sample = translateChunk(["Attention Is All You Need"], "en", "zh-CN");
      txNote = (sample && hasCjk(sample[0])) ? " · 双语翻译已就绪" : " · 翻译暂回退英文";
    } catch (_e) {
      txNote = " · 翻译暂回退英文";
    }
  }
  var msg = "连接正常 · 已载入 " + curated.papers.length + " 篇 AI 经典 + 14 行业开放源 + 今日热榜" + txNote;
  sip.log.info(msg);
  return { ok: true, message: msg };
}

function findById(list, id) {
  for (var i = 0; i < list.length; i++) {
    if (String(list[i].id) === String(id)) return list[i];
  }
  return null;
}

function catalogList(ctx, input) {
  var settings = (ctx && ctx.settings) || {};
  var parsedPath = parseListPath(input);
  var rawPath = parsedPath.path;
  var forceRefresh = parsedPath.forceRefresh;
  var rootCrumb = { label: "全学科经典与前沿论文库", path: "/" };

  if (rawPath === "/") {
    var defaultView = String(settings.defaultView || "").trim();
    if (!defaultView) {
      return {
        path: "/",
        title: "全学科经典与前沿论文库",
        subtitle: "汇聚每日 AI 热榜、120+ 篇必读经典与 14 大行业高被引开放论文，点击任意条目可在右侧查看完整简介并一键导入阅读。",
        breadcrumbs: [rootCrumb],
        items: [
          { id: "hf:daily", name: "今日前沿 · HuggingFace AI 论文热榜", isFolder: true, path: "hf:daily", summary: "每天更新社区点赞最高的最新 AI 论文，自动生成双语标题与中文导读。", supported: true },
          { id: "curated:five-star", name: "必读经典 · 5 星核心 AI 论文", isFolder: true, path: "curated:five-star", summary: "从 2025 AI 必读合集精选出的 5 星奠基之作，附完整中文推荐理由与系列脉络。", supported: true },
          { id: "curated:sections", name: "必读合集 · 2025 AI 必读 10 大专题", isFolder: true, path: "curated:sections", size: "120+ 篇", summary: "覆盖 LLM、推理、RAG、Agent、代码、多模态、语音、扩散与微调。", supported: true },
          { id: "oa:fields", name: "各行各业 · 14 大行业高被引经典", isFolder: true, path: "oa:fields", size: "14 学科", summary: "经济金融、商管、心理学、医学、生物、物理、数学、能源等高被引开放 PDF。", supported: true },
          { id: "arxiv:cats", name: "实时前沿 · arXiv 学科最新论文", isFolder: true, path: "arxiv:cats", size: "12 分类", summary: "按 cs.AI / cs.CL / cs.LG / cs.CV / q-fin / econ / physics 等实时浏览。", supported: true }
        ],
        hasMore: false
      };
    }
    rawPath = defaultView;
  }

  if (rawPath === "hf:daily") {
    return {
      path: rawPath,
      title: "今日前沿 · HuggingFace AI 论文热榜",
      subtitle: "按社区实时热度精选的每日最新 AI 论文。",
      breadcrumbs: [rootCrumb, { label: "今日前沿", path: "hf:daily" }],
      items: loadHuggingFaceDaily(settings, forceRefresh),
      hasMore: false
    };
  }

  if (rawPath === "curated:five-star") {
    var c1 = loadCuratedIndex(forceRefresh);
    var five = c1.papers.filter(function (p) { return p.stars >= 5; }).map(curatedPaperToItem);
    return {
      path: rawPath,
      title: "必读经典 · 5 星核心 AI 论文",
      subtitle: "奠定现代大模型与 AI 工程范式的必读奠基之作。",
      breadcrumbs: [rootCrumb, { label: "5 星核心必读", path: "curated:five-star" }],
      items: five,
      hasMore: false
    };
  }

  if (rawPath === "curated:sections") {
    var c2 = loadCuratedIndex(forceRefresh);
    var secItems = c2.sections.map(function (s) {
      return {
        id: "curated:sec:" + s.id,
        name: s.id + ". " + s.title,
        isFolder: true,
        path: "curated:sec:" + s.id,
        summary: s.fullTitle,
        size: s.count + " 篇",
        itemCount: s.count,
        supported: true
      };
    });
    return {
      path: rawPath,
      title: "必读合集 · 2025 AI 必读 10 大专题",
      subtitle: "按研究方向整理的系统化阅读清单，共收录 " + c2.papers.length + " 篇经典论文。",
      breadcrumbs: [rootCrumb, { label: "必读合集专题", path: "curated:sections" }],
      items: secItems,
      hasMore: false
    };
  }

  if (rawPath.indexOf("curated:sec:") === 0) {
    var secId = rawPath.slice("curated:sec:".length);
    var c3 = loadCuratedIndex(forceRefresh);
    var secObj = findById(c3.sections, secId);
    var secLabel = secObj ? secObj.title : ("专题 " + secId);
    var list = c3.papers.filter(function (p) { return String(p.sectionId) === String(secId); }).map(curatedPaperToItem);
    return {
      path: rawPath,
      title: secObj ? (secObj.id + ". " + secObj.title) : secLabel,
      subtitle: secObj ? secObj.fullTitle : "",
      breadcrumbs: [
        rootCrumb,
        { label: "必读合集专题", path: "curated:sections" },
        { label: secLabel, path: rawPath }
      ],
      items: list,
      hasMore: false
    };
  }

  if (rawPath === "oa:fields") {
    return {
      path: rawPath,
      title: "各行各业 · 14 大行业高被引经典",
      subtitle: "来自 OpenAlex 的跨学科高被引开放获取 PDF 论文。",
      breadcrumbs: [rootCrumb, { label: "各行业经典", path: "oa:fields" }],
      items: OPENALEX_FIELDS.map(function (f) {
        return {
          id: "oa-field:" + f.id,
          name: f.name,
          isFolder: true,
          path: "oa-field:" + f.id,
          summary: f.desc,
          supported: true
        };
      }),
      hasMore: false
    };
  }

  if (rawPath.indexOf("oa-field:") === 0) {
    var fid = rawPath.slice("oa-field:".length);
    var fieldObj = findById(OPENALEX_FIELDS, fid);
    var fLabel = fieldObj ? fieldObj.name : "行业高被引";
    return {
      path: rawPath,
      title: fLabel,
      subtitle: fieldObj ? fieldObj.desc : "",
      breadcrumbs: [
        rootCrumb,
        { label: "各行业经典", path: "oa:fields" },
        { label: fLabel, path: rawPath }
      ],
      items: loadOpenAlexField(fid, settings, forceRefresh),
      hasMore: false
    };
  }

  if (rawPath === "arxiv:cats") {
    return {
      path: rawPath,
      title: "实时前沿 · arXiv 学科最新论文",
      subtitle: "按学科分类实时追踪最新提交的预印本论文。",
      breadcrumbs: [rootCrumb, { label: "arXiv 学科", path: "arxiv:cats" }],
      items: ARXIV_CATEGORIES.map(function (c) {
        return {
          id: "cat:" + c.id,
          name: c.name,
          isFolder: true,
          path: "cat:" + c.id,
          summary: c.desc,
          supported: true
        };
      }),
      hasMore: false
    };
  }

  if (rawPath.indexOf("cat:") === 0) {
    var catId = rawPath.slice(4);
    var catObj = findById(ARXIV_CATEGORIES, catId);
    var cLabel = catObj ? catObj.name : catId;
    return {
      path: rawPath,
      title: cLabel,
      subtitle: catObj ? catObj.desc : "",
      breadcrumbs: [
        rootCrumb,
        { label: "arXiv 学科", path: "arxiv:cats" },
        { label: cLabel, path: rawPath }
      ],
      items: loadArxivCategory(catId, settings, forceRefresh),
      hasMore: false
    };
  }

  return catalogList(ctx, { path: "/" });
}

function catalogSearch(ctx, input) {
  var settings = (ctx && ctx.settings) || {};
  var query = String((input && input.query) || "").trim();
  if (!query) return catalogList(ctx, { path: "/" });

  // 1. Direct arXiv ID / URL lookup
  if (isLikelyArxivId(query)) {
    var aid = normalizeArxivId(query);
    var url = ARXIV_API + "?id_list=" + encodeURIComponent(aid);
    try {
      var res = sip.http.fetch({
        url: url,
        method: "GET",
        headers: { Accept: "application/atom+xml, */*", "User-Agent": USER_AGENT }
      });
      if (res.ok) {
        var exact = parseArxivAtom(res.body || "");
        if (exact.length > 0) {
          return { path: "search:" + query, items: enrichPapersWithZh(exact, settings), hasMore: false };
        }
      }
    } catch (_e) { /* fall through */ }
    return {
      path: "search:" + query,
      items: [{
        id: "arxiv:" + aid,
        name: "arXiv " + aid,
        isFolder: false,
        path: "arxiv:" + aid,
        format: "pdf",
        author: "点击导入书架直接从 arXiv 下载 PDF",
        size: aid,
        supported: true
      }],
      hasMore: false
    };
  }

  // 2. Match curated 122 AI classic papers (from local cache, instant)
  var results = [];
  var qLower = query.toLowerCase();
  try {
    var curated = loadCuratedIndex(false);
    var curatedHits = curated.papers.filter(function (p) {
      var hay = (p.title + " " + p.intro + " " + p.reason + " " + p.series + " " + p.sectionName).toLowerCase();
      return hay.indexOf(qLower) !== -1;
    }).slice(0, 10);
    for (var i = 0; i < curatedHits.length; i++) {
      results.push(curatedPaperToItem(curatedHits[i]));
    }
  } catch (_e) { /* non-fatal */ }

  // 3. Cross-industry OpenAlex open-access PDF search (100% live)
  var searchEn = translateQueryToEn(query);
  var oaParams = "search=" + encodeURIComponent(searchEn) +
    "&filter=" + encodeURIComponent("open_access.is_oa:true") +
    "&per-page=35&select=id,display_name,publication_year,cited_by_count,authorships,best_oa_location,abstract_inverted_index";
  try {
    var oaItems = fetchOpenAlexWorks(oaParams, settings);
    for (var j = 0; j < oaItems.length; j++) {
      results.push(oaItems[j]);
    }
  } catch (_e) { /* keep curated results */ }

  return {
    path: "search:" + query,
    items: results,
    hasMore: false
  };
}

function catalogResolveDownload(ctx, input) {
  var rawId = String((input && input.id) || "").trim();
  var displayName = String((input && input.name) || "").trim();

  if (rawId.indexOf("gh-pdf:") === 0) {
    var fileName = decodeURIComponent(rawId.slice("gh-pdf:".length));
    if (!fileName || fileName.indexOf("..") !== -1) {
      throw new Error("无效的论文文件名");
    }
    return {
      url: CURATED_BASE_URL + encodeURIComponent(fileName),
      fileName: fileName,
      headers: { "User-Agent": USER_AGENT }
    };
  }

  if (rawId.indexOf("url-pdf:") === 0) {
    var pdfUrl = decodeURIComponent(rawId.slice("url-pdf:".length));
    if (pdfUrl.indexOf("https://") !== 0) {
      throw new Error("仅支持 HTTPS 论文 PDF 直链");
    }
    return {
      url: pdfUrl,
      fileName: sanitizePdfFileName(displayName, ""),
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/pdf,*/*"
      }
    };
  }

  var arxivId = normalizeArxivId(rawId);
  if (!arxivId) {
    throw new Error("缺少有效的论文下载标识");
  }
  return {
    url: "https://arxiv.org/pdf/" + arxivId + ".pdf",
    fileName: sanitizePdfFileName(displayName, arxivId),
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/pdf,*/*"
    }
  };
}

globalThis.plugin = {
  testConnection: testConnection,
  catalogList: catalogList,
  catalogSearch: catalogSearch,
  catalogResolveDownload: catalogResolveDownload
};
