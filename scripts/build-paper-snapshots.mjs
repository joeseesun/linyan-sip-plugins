#!/usr/bin/env node
// Builds pre-translated static JSON snapshots for arxiv-paper-catalog.
// Runs daily in GitHub Actions (zero npm dependencies, Node 22 built-in fetch).
// Uses DeepSeek (deepseek-chat) as primary incremental translator with Google Translate fallback.

import fs from "node:fs";
import path from "node:path";

const USER_AGENT = "Sip-Paper-Catalog-Snapshot/1.0 (+https://github.com/joeseesun/linyan-sip-plugins)";
const HF_DAILY_API = "https://huggingface.co/api/daily_papers";
const ARXIV_API = "https://export.arxiv.org/api/query";
const OPENALEX_API = "https://api.openalex.org/works";
const CURATED_BASE_URL = "https://raw.githubusercontent.com/joeseesun/AI_Papers_2025/main/";
const CURATED_README_URL = CURATED_BASE_URL + "README.md";
const GOOGLE_TX_API = "https://translate.googleapis.com/translate_a/single";
const DEEPSEEK_API = "https://api.deepseek.com/chat/completions";

const CLASSICS_TTL_MS = 7 * 86400 * 1000;
const PER_LIST_LIMIT = 30;
const DEEPSEEK_BATCH_SIZE = 12;
const DEEPSEEK_CONCURRENCY = 3;

const OPENALEX_FIELDS = [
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
  { id: "12", name: "人文与艺术", desc: "历史、哲学、语言学、文学与设计理论", query: "philosophy history linguistics" },
];

const ARXIV_CATEGORIES = [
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
  { id: "math", name: "数学 · math.*", desc: "数学与理论研究开放论文" },
];

function parseArgs(argv) {
  let outDir = "snapshots/papers";
  let cacheDir = "";
  let refreshClassics = false;
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out-dir" && argv[i + 1]) outDir = argv[++i];
    else if (a === "--cache-dir" && argv[i + 1]) cacheDir = argv[++i];
    else if (a === "--refresh-classics") refreshClassics = true;
  }
  return { outDir, cacheDir, refreshClassics };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function hasCjk(text) {
  return /[\u3400-\u9fff]/.test(String(text || ""));
}

function cleanSingleLine(s, maxLen) {
  let out = String(s || "").replace(/\s+/g, " ").trim();
  if (maxLen && out.length > maxLen) out = out.slice(0, maxLen).trim() + "…";
  return out;
}

function firstSentence(s, maxLen) {
  const clean = cleanSingleLine(s, 0);
  if (!clean) return "";
  const m = clean.match(/^(.{25,180}?[.!?])(?:\s|$)/);
  if (m) return m[1];
  return cleanSingleLine(clean, maxLen || 140);
}

function formatCites(n) {
  const num = Number(n || 0);
  if (!num || num <= 0) return "";
  if (num >= 10000) return (num / 10000).toFixed(1) + "万引用";
  return num + " 引用";
}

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
  const re = new RegExp(
    `<(?:[a-z0-9_-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?${tag}>`,
    "i"
  );
  const m = String(xml || "").match(re);
  return m ? decodeXml(m[1].replace(/<[^>]+>/g, " ")) : "";
}

function extractAuthorsFromXml(entryXml) {
  const out = [];
  const re = /<author(?:\s[^>]*)?>([\s\S]*?)<\/author>/gi;
  let m;
  while ((m = re.exec(String(entryXml || ""))) !== null) {
    const name = extractTag(m[1], "name");
    if (name) out.push(name);
    if (out.length >= 3) break;
  }
  return out;
}

function normalizeArxivId(raw) {
  let s = String(raw || "").trim();
  if (s.startsWith("arxiv:")) s = s.slice(6);
  const fromUrl = s.match(/arxiv\.org\/(?:abs|pdf)\/([a-z0-9._/-]+?)(?:\.pdf)?(?:[?#]|$)/i);
  if (fromUrl) return fromUrl[1];
  return s.replace(/^arxiv:/i, "").replace(/\.pdf$/i, "").trim();
}

function reconstructAbstract(inv, maxWords = 180, maxChars = 950) {
  if (!inv || typeof inv !== "object") return "";
  const words = [];
  for (const [word, posArr] of Object.entries(inv)) {
    if (!Array.isArray(posArr)) continue;
    for (const pos of posArr) {
      if (pos >= 0 && pos < maxWords) words[pos] = word;
    }
  }
  return cleanSingleLine(words.filter(Boolean).join(" "), maxChars);
}

function readJsonSafe(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch (err) {
    console.warn(`Failed to read JSON ${filePath}: ${err.message}`);
  }
  return null;
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data), "utf8");
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---- Translation (DeepSeek primary + Google Translate fallback) ----

async function translateBatchDeepSeek(items, apiKey) {
  const payloadItems = items.map((it) => ({
    id: it.id,
    title: cleanSingleLine(it.enTitle, 200),
    intro: cleanSingleLine(it.enIntro, 220),
  }));
  const systemPrompt =
    "你是严谨的学术编辑。将每篇英文论文的 title 和 intro 翻译成简洁自然的简体中文。" +
    "要求：1. 专有名词和模型名（如 Transformer、LLM、RAG、CRISPR、Adam）可保留英文；" +
    "2. zhTitle 准确简洁；3. zhIntro 一句话自然中文导读（50字以内，无翻译腔）；" +
    '4. 只返回 JSON 对象：{"items":[{"id":"...","zhTitle":"...","zhIntro":"..."}]}。';

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(
        DEEPSEEK_API,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: "deepseek-chat",
            temperature: 0.2,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: JSON.stringify(payloadItems) },
            ],
          }),
        },
        45000
      );
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 0) {
          await sleep(1500);
          continue;
        }
        return new Map();
      }
      if (!res.ok) {
        console.warn(`DeepSeek HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
        return new Map();
      }
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content || "{}";
      const parsed = JSON.parse(content);
      const out = new Map();
      const list = Array.isArray(parsed.items) ? parsed.items : [];
      for (const row of list) {
        if (row && row.id && hasCjk(row.zhTitle)) {
          out.set(String(row.id), {
            zhTitle: cleanSingleLine(row.zhTitle, 180),
            zhIntro: cleanSingleLine(row.zhIntro || "", 180),
            engine: "deepseek",
          });
        }
      }
      return out;
    } catch (err) {
      if (attempt === 0) {
        await sleep(1500);
        continue;
      }
      console.warn(`DeepSeek batch error: ${err.message}`);
    }
  }
  return new Map();
}

async function translateGoogleChunk(lines) {
  if (!lines.length) return lines;
  const joined = lines.map((l) => String(l || "").replace(/\r?\n/g, " ").trim()).join("\n");
  const url = `${GOOGLE_TX_API}?client=gtx&sl=en&tl=zh-CN&dt=t&q=${encodeURIComponent(joined)}`;
  const res = await fetchWithTimeout(
    url,
    { headers: { Accept: "application/json", "User-Agent": USER_AGENT } },
    20000
  );
  if (!res.ok) return lines;
  const parsed = await res.json();
  if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) return lines;
  let full = "";
  for (const seg of parsed[0]) {
    if (Array.isArray(seg) && typeof seg[0] === "string") full += seg[0];
  }
  const parts = full.split("\n");
  if (parts.length !== lines.length) return lines;
  return parts.map((p, idx) => String(p || "").trim() || lines[idx]);
}

async function translateWithCache(papers, txCache, apiKey, stats) {
  const uniqueMissing = new Map();
  for (const p of papers) {
    if (!p || !p.id || !p.enTitle) continue;
    if (hasCjk(p.enTitle)) {
      p.zhTitle = p.enTitle;
      p.zhIntro = p.enIntro || "";
      continue;
    }
    const cached = txCache[p.id];
    if (
      cached &&
      cached.enTitle === p.enTitle &&
      cached.enIntro === (p.enIntro || "") &&
      hasCjk(cached.zhTitle)
    ) {
      p.zhTitle = cached.zhTitle;
      p.zhIntro = cached.zhIntro || p.enIntro || "";
      stats.cacheHits += 1;
      continue;
    }
    if (!uniqueMissing.has(p.id)) {
      uniqueMissing.set(p.id, p);
    }
  }

  const missingList = Array.from(uniqueMissing.values());
  const nowIso = new Date().toISOString();

  // Primary: DeepSeek batches
  if (apiKey && missingList.length > 0) {
    const batches = [];
    for (let i = 0; i < missingList.length; i += DEEPSEEK_BATCH_SIZE) {
      batches.push(missingList.slice(i, i + DEEPSEEK_BATCH_SIZE));
    }
    for (let i = 0; i < batches.length; i += DEEPSEEK_CONCURRENCY) {
      const wave = batches.slice(i, i + DEEPSEEK_CONCURRENCY);
      const results = await Promise.all(wave.map((b) => translateBatchDeepSeek(b, apiKey)));
      for (const map of results) {
        for (const [id, val] of map.entries()) {
          const src = uniqueMissing.get(id);
          if (!src) continue;
          txCache[id] = {
            enTitle: src.enTitle,
            enIntro: src.enIntro || "",
            zhTitle: val.zhTitle,
            zhIntro: val.zhIntro || "",
            engine: "deepseek",
            updatedAt: nowIso,
          };
          stats.deepseekTranslated += 1;
        }
      }
    }
  }

  // Fallback: Google Translate for any still untranslated papers
  const stillMissing = missingList.filter((p) => {
    const c = txCache[p.id];
    return !(c && c.enTitle === p.enTitle && hasCjk(c.zhTitle));
  });
  if (stillMissing.length > 0) {
    for (let i = 0; i < stillMissing.length; i += 8) {
      const chunk = stillMissing.slice(i, i + 8);
      try {
        const titles = await translateGoogleChunk(chunk.map((p) => cleanSingleLine(p.enTitle, 180)));
        const intros = await translateGoogleChunk(chunk.map((p) => cleanSingleLine(p.enIntro || "", 180)));
        for (let j = 0; j < chunk.length; j++) {
          const src = chunk[j];
          const zt = cleanSingleLine(titles[j], 180);
          const zi = cleanSingleLine(intros[j], 180);
          if (hasCjk(zt)) {
            txCache[src.id] = {
              enTitle: src.enTitle,
              enIntro: src.enIntro || "",
              zhTitle: zt,
              zhIntro: hasCjk(zi) ? zi : (src.enIntro || ""),
              engine: "google",
              updatedAt: nowIso,
            };
            stats.googleFallback += 1;
          }
        }
      } catch (err) {
        console.warn(`Google fallback error: ${err.message}`);
      }
    }
  }

  // Apply resolved translations back onto papers
  for (const p of papers) {
    if (p.zhTitle) continue;
    const c = txCache[p.id];
    if (c && c.enTitle === p.enTitle && hasCjk(c.zhTitle)) {
      p.zhTitle = c.zhTitle;
      p.zhIntro = c.zhIntro || p.enIntro || "";
    } else {
      p.zhTitle = "";
      p.zhIntro = p.enIntro || "";
    }
  }
}

// ---- Fetchers ----

function parseCuratedMarkdown(md) {
  const lines = String(md || "").split(/\r?\n/);
  const sections = [];
  const papers = [];
  let currentSec = null;
  let currentSeries = "";
  let currentPaper = null;

  for (const raw of lines) {
    const line = raw.trim();
    const secM = line.match(/^##\s+(\d+)\.\s*(.+)$/);
    if (secM) {
      if (line.includes("使用说明")) {
        currentSec = null;
        currentPaper = null;
        continue;
      }
      const secTitle = secM[2].trim();
      const parts = secTitle.split(/\s+-\s+/);
      const shortZh = parts.length > 1 ? parts[1].trim() : secTitle;
      currentSec = { id: secM[1], title: shortZh, fullTitle: secTitle, count: 0 };
      sections.push(currentSec);
      currentSeries = "";
      currentPaper = null;
      continue;
    }
    if (!currentSec) continue;

    const serM = line.match(/^###\s+(.+)$/);
    if (serM) {
      currentSeries = serM[1].trim();
      currentPaper = null;
      continue;
    }

    const paperM = line.match(/^####\s+(⭐+)?\s*\[([^\]]+)\]\(([^)]+\.pdf)\)/i);
    if (paperM) {
      const stars = (paperM[1] || "").length || 3;
      const fileName = paperM[3].trim();
      currentPaper = {
        id: "gh-pdf:" + encodeURIComponent(fileName),
        fileName,
        title: paperM[2].trim(),
        stars,
        sectionId: currentSec.id,
        sectionName: currentSec.title,
        series: currentSeries,
        intro: "",
        reason: "",
      };
      papers.push(currentPaper);
      currentSec.count += 1;
      continue;
    }

    if (currentPaper) {
      const introM = line.match(/^\*\*一句话介绍\*\*[:：]\s*(.+)$/);
      if (introM) currentPaper.intro = introM[1].trim();
      const reasonM = line.match(/^\*\*推荐理由\*\*[:：]\s*(.+)$/);
      if (reasonM) currentPaper.reason = reasonM[1].trim();
    }
  }
  return { sections, papers };
}

async function fetchCurated() {
  const res = await fetchWithTimeout(CURATED_README_URL, {
    headers: { Accept: "text/plain", "User-Agent": USER_AGENT },
  });
  if (!res.ok) throw new Error(`Curated README HTTP ${res.status}`);
  return parseCuratedMarkdown(await res.text());
}

async function fetchHuggingFaceDaily() {
  const res = await fetchWithTimeout(`${HF_DAILY_API}?limit=${PER_LIST_LIMIT}`, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
  });
  if (!res.ok) throw new Error(`HuggingFace HTTP ${res.status}`);
  const list = await res.json();
  if (!Array.isArray(list)) return [];
  const papers = [];
  for (const row of list) {
    const p = row?.paper || {};
    const arxivId = normalizeArxivId(p.id || "");
    const title = cleanSingleLine(row?.title || p.title || "", 180);
    if (!arxivId || !title) continue;
    const authors = Array.isArray(p.authors)
      ? p.authors.slice(0, 3).map((a) => a?.name).filter(Boolean)
      : [];
    const upvotes = Number(p.upvotes || 0);
    const fullSummary = cleanSingleLine(p.summary || row?.summary || "", 950);
    const pubDate = String(row?.publishedAt || p.publishedAt || "").slice(0, 10);
    const sizeParts = [];
    if (upvotes > 0) sizeParts.push(`${upvotes} 赞`);
    sizeParts.push(arxivId);
    papers.push({
      id: `arxiv:${arxivId}`,
      path: `arxiv:${arxivId}`,
      enTitle: title,
      enIntro: firstSentence(fullSummary, 160),
      enSummary: fullSummary,
      authorsText: authors.join(", "),
      stats: upvotes > 0 ? `${upvotes} 赞` : "",
      badge: upvotes >= 50 ? "热榜精选" : "",
      publishedAt: pubDate,
      tags: ["HuggingFace", "AI 前沿"],
      webUrl: `https://huggingface.co/papers/${arxivId}`,
      meta: [
        { label: "来源", value: "HuggingFace Daily Papers" },
        { label: "arXiv 编号", value: arxivId },
        { label: "PDF 直链", value: `https://arxiv.org/pdf/${arxivId}.pdf` },
      ],
      size: sizeParts.join(" · "),
    });
  }
  return papers;
}

async function fetchOpenAlexWorks(params) {
  const res = await fetchWithTimeout(`${OPENALEX_API}?${params}`, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
  });
  if (!res.ok) throw new Error(`OpenAlex HTTP ${res.status}`);
  const data = await res.json();
  const works = Array.isArray(data.results) ? data.results : [];
  const papers = [];
  for (const w of works) {
    if (papers.length >= PER_LIST_LIMIT) break;
    const loc = w?.best_oa_location || {};
    const pdfUrl = String(loc.pdf_url || "").trim();
    if (!pdfUrl.startsWith("https://")) continue;
    const title = cleanSingleLine(w?.display_name || "", 180);
    if (!title) continue;
    const authors = Array.isArray(w.authorships)
      ? w.authorships.slice(0, 3).map((a) => a?.author?.display_name).filter(Boolean)
      : [];
    const fullAbs = reconstructAbstract(w.abstract_inverted_index, 180, 950);
    const cites = formatCites(w.cited_by_count);
    const pubYear = w.publication_year ? String(w.publication_year) : "";
    const metaParts = [];
    if (pubYear) metaParts.push(pubYear);
    if (cites) metaParts.push(cites);
    const metaFields = [{ label: "来源", value: "OpenAlex 开放学术库" }];
    if (pubYear) metaFields.push({ label: "发表年份", value: pubYear });
    if (cites) metaFields.push({ label: "引用次数", value: cites });
    const landingUrl = String(loc.landing_page_url || pdfUrl).trim();
    const encoded = encodeURIComponent(pdfUrl);
    papers.push({
      id: `url-pdf:${encoded}`,
      path: `url-pdf:${encoded}`,
      enTitle: title,
      enIntro: firstSentence(fullAbs, 160),
      enSummary: fullAbs,
      authorsText: authors.join(", "),
      publishedAt: pubYear,
      stats: cites,
      tags: ["开放获取", "OpenAlex"],
      webUrl: landingUrl.startsWith("https://") ? landingUrl : pdfUrl,
      meta: metaFields,
      size: metaParts.join(" · "),
    });
  }
  return papers;
}

async function fetchOpenAlexField(fieldId) {
  const params =
    `filter=${encodeURIComponent(`open_access.is_oa:true,primary_topic.field.id:fields/${fieldId}`)}` +
    "&sort=cited_by_count:desc&per-page=45&select=id,display_name,publication_year,cited_by_count,authorships,best_oa_location,abstract_inverted_index";
  return fetchOpenAlexWorks(params);
}

function parseArxivAtom(xml) {
  const out = [];
  const re = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi;
  let m;
  while ((m = re.exec(String(xml || ""))) !== null) {
    const block = m[1];
    const arxivId = normalizeArxivId(extractTag(block, "id"));
    const title = extractTag(block, "title");
    if (!arxivId || !title || title === "Error") continue;
    const published = extractTag(block, "published").slice(0, 10);
    const fullSummary = cleanSingleLine(extractTag(block, "summary"), 950);
    const authors = extractAuthorsFromXml(block);
    const meta = [];
    if (published) meta.push(published);
    meta.push(arxivId);
    out.push({
      id: `arxiv:${arxivId}`,
      path: `arxiv:${arxivId}`,
      enTitle: title,
      enIntro: firstSentence(fullSummary, 160),
      enSummary: fullSummary,
      authorsText: authors.join(", "),
      publishedAt: published,
      tags: ["arXiv"],
      webUrl: `https://arxiv.org/abs/${arxivId}`,
      meta: [
        { label: "来源", value: "arXiv 预印本" },
        { label: "arXiv 编号", value: arxivId },
        { label: "PDF 直链", value: `https://arxiv.org/pdf/${arxivId}.pdf` },
      ],
      size: meta.join(" · "),
    });
  }
  return out;
}

function buildArxivCatQuery(catId) {
  if (["physics", "math", "q-fin", "q-bio", "econ"].includes(catId)) {
    return `cat:${catId}.*`;
  }
  return `cat:${catId}`;
}

async function fetchArxivCategory(catObj) {
  const url =
    `${ARXIV_API}?search_query=${encodeURIComponent(buildArxivCatQuery(catObj.id))}` +
    `&start=0&max_results=${PER_LIST_LIMIT}&sortBy=submittedDate&sortOrder=descending`;
  try {
    const res = await fetchWithTimeout(url, {
      headers: { Accept: "application/atom+xml, application/xml, */*", "User-Agent": USER_AGENT },
    });
    if (res.ok) {
      const parsed = parseArxivAtom(await res.text());
      if (parsed.length > 0) return parsed;
    } else {
      console.warn(`arXiv ${catObj.id} HTTP ${res.status}, falling back to OpenAlex`);
    }
  } catch (err) {
    console.warn(`arXiv ${catObj.id} failed (${err.message}), falling back to OpenAlex`);
  }
  const fallbackQuery = `${catObj.id} ${catObj.name}`;
  const params =
    `search=${encodeURIComponent(fallbackQuery)}` +
    `&filter=${encodeURIComponent("open_access.is_oa:true")}` +
    "&sort=publication_date:desc&per-page=40&select=id,display_name,publication_year,cited_by_count,authorships,best_oa_location,abstract_inverted_index";
  return fetchOpenAlexWorks(params);
}

async function main() {
  const args = parseArgs(process.argv);
  const now = new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const apiKey = String(process.env.DEEPSEEK_API_KEY || "").trim();
  const txStats = { cacheHits: 0, deepseekTranslated: 0, googleFallback: 0 };

  fs.mkdirSync(args.outDir, { recursive: true });
  const prevMeta = args.cacheDir ? readJsonSafe(path.join(args.cacheDir, "meta.json")) : null;
  const txCache = (args.cacheDir && readJsonSafe(path.join(args.cacheDir, "translations-cache.json"))) || {};
  const counts = {};

  const shouldRefreshClassics =
    args.refreshClassics ||
    !prevMeta?.classicsUpdatedAt ||
    nowMs - Date.parse(prevMeta.classicsUpdatedAt) >= CLASSICS_TTL_MS;

  console.log(
    `Snapshot build start | deepseek=${apiKey ? "enabled" : "absent"} | refreshClassics=${shouldRefreshClassics} | prevTxCache=${Object.keys(txCache).length}`
  );

  // 1. Curated 122 AI Classic Papers
  try {
    const curated = await fetchCurated();
    writeJson(path.join(args.outDir, "curated.json"), { generatedAt: nowIso, ...curated });
    counts.curated = curated.papers.length;
    console.log(`curated.json: ${curated.papers.length} papers`);
  } catch (err) {
    console.warn(`curated fetch failed: ${err.message}`);
    const prev = args.cacheDir ? readJsonSafe(path.join(args.cacheDir, "curated.json")) : null;
    if (prev) {
      writeJson(path.join(args.outDir, "curated.json"), prev);
      counts.curated = prev.papers?.length || 0;
    }
  }

  // 2. HuggingFace Daily Papers
  try {
    const dailyPapers = await fetchHuggingFaceDaily();
    await translateWithCache(dailyPapers, txCache, apiKey, txStats);
    writeJson(path.join(args.outDir, "hf-daily.json"), { generatedAt: nowIso, papers: dailyPapers });
    counts["hf:daily"] = dailyPapers.length;
    console.log(`hf-daily.json: ${dailyPapers.length} papers`);
  } catch (err) {
    console.warn(`hf-daily fetch failed: ${err.message}`);
    const prev = args.cacheDir ? readJsonSafe(path.join(args.cacheDir, "hf-daily.json")) : null;
    if (prev) {
      writeJson(path.join(args.outDir, "hf-daily.json"), prev);
      counts["hf:daily"] = prev.papers?.length || 0;
    }
  }

  // 3. OpenAlex 14 Fields (reused up to 7 days unless --refresh-classics)
  let classicsUpdatedAt = prevMeta?.classicsUpdatedAt || nowIso;
  let anyClassicRefreshed = false;
  for (const field of OPENALEX_FIELDS) {
    const fileName = `oa-field-${field.id}.json`;
    const prevFile = args.cacheDir ? readJsonSafe(path.join(args.cacheDir, fileName)) : null;
    if (!shouldRefreshClassics && prevFile && Array.isArray(prevFile.papers) && prevFile.papers.length > 0) {
      writeJson(path.join(args.outDir, fileName), prevFile);
      counts[`oa-field:${field.id}`] = prevFile.papers.length;
      continue;
    }
    try {
      const papers = await fetchOpenAlexField(field.id);
      await translateWithCache(papers, txCache, apiKey, txStats);
      writeJson(path.join(args.outDir, fileName), { generatedAt: nowIso, fieldId: field.id, papers });
      counts[`oa-field:${field.id}`] = papers.length;
      anyClassicRefreshed = true;
      console.log(`${fileName}: ${papers.length} papers`);
    } catch (err) {
      console.warn(`${fileName} failed: ${err.message}`);
      if (prevFile) {
        writeJson(path.join(args.outDir, fileName), prevFile);
        counts[`oa-field:${field.id}`] = prevFile.papers?.length || 0;
      }
    }
    await sleep(300);
  }
  if (anyClassicRefreshed) classicsUpdatedAt = nowIso;

  // 4. arXiv 12 Categories (with polite 1s delay + OpenAlex fallback)
  for (const cat of ARXIV_CATEGORIES) {
    const fileName = `arxiv-${cat.id}.json`;
    const prevFile = args.cacheDir ? readJsonSafe(path.join(args.cacheDir, fileName)) : null;
    try {
      const papers = await fetchArxivCategory(cat);
      await translateWithCache(papers, txCache, apiKey, txStats);
      writeJson(path.join(args.outDir, fileName), { generatedAt: nowIso, category: cat.id, papers });
      counts[`cat:${cat.id}`] = papers.length;
      console.log(`${fileName}: ${papers.length} papers`);
    } catch (err) {
      console.warn(`${fileName} failed: ${err.message}`);
      if (prevFile) {
        writeJson(path.join(args.outDir, fileName), prevFile);
        counts[`cat:${cat.id}`] = prevFile.papers?.length || 0;
      }
    }
    await sleep(1000);
  }

  writeJson(path.join(args.outDir, "translations-cache.json"), txCache);
  writeJson(path.join(args.outDir, "meta.json"), {
    version: 1,
    generatedAt: nowIso,
    classicsUpdatedAt,
    translator: apiKey ? "deepseek-chat+google-fallback" : "google-translate",
    txStats,
    txCacheSize: Object.keys(txCache).length,
    counts,
  });

  console.log("Snapshot build complete:", JSON.stringify({ txStats, txCacheSize: Object.keys(txCache).length }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
