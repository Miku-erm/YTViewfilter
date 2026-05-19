const api = typeof browser !== "undefined" ? browser : chrome;

const DEFAULTS = {
  threshold: 10000,
  rule: "below", // "below" | "above"
  pages: { home: true, sidebar: true, search: true },
  parseMode: "us", // "us" | "de" | "ru" | "ea" | "kr"
};

const VALID_PARSE_MODES = new Set(["us", "de", "ru", "ea", "kr"]);
const VALID_RULES = new Set(["below", "above"]);

const CARD_SELECTOR = [
  "ytd-rich-item-renderer",
  "ytd-rich-grid-media",
  "ytd-video-renderer",
  "ytd-compact-video-renderer",
  "ytd-compact-radio-renderer",
  "ytd-playlist-panel-video-renderer",
  "yt-lockup-view-model",
].join(", ");

const VIEW_TEXT_SELECTORS = [
  "span.yt-content-metadata-view-model__metadata-text",
  "#metadata-line span",
  "span.inline-metadata-item",
  "ytd-video-meta-block #metadata-line span",
  "yt-content-metadata-view-model span",
];

const EXT_HIDDEN_ATTR = "data-yt-view-filter-hidden";
const PERIODIC_RESCAN_MS = 5000; // user-requested rescan cadence
const MUTATION_DEBOUNCE_MS = 120;
const BURST_INTERVAL_MS = 250;
const BURST_RUNS = 14;
const CARD_FALLBACK_NODE_LIMIT = 30;
const WARMUP_RESCAN_DELAYS_MS = [1000, 2500, 5000, 9000];

let SETTINGS = { ...DEFAULTS };
let mutationDebounceId = null;
let periodicRescanId = null;
let observerStarted = false;

function isHomePage() {
  return location.pathname === "/";
}

function isWatchPage() {
  return location.pathname === "/watch";
}

function isSearchPage() {
  return location.pathname === "/results";
}

function shouldRunOnThisPage() {
  const { pages } = SETTINGS;
  if (isHomePage()) return !!pages.home;
  if (isWatchPage()) return !!pages.sidebar;
  if (isSearchPage()) return !!pages.search;
  return false;
}

function normalizeText(raw) {
  let t = String(raw || "");
  if (typeof t.normalize === "function") t = t.normalize("NFKC");
  return t.replace(/\u00A0/g, " ").trim();
}

function normalizeNumberStr(s, decimalComma) {
  let x = normalizeText(s);
  x = x.replace(/\s+/g, "");

  if (decimalComma) {
    x = x.replace(/\./g, "");
    x = x.replace(/,/g, ".");
  } else {
    x = x.replace(/,/g, "");
  }

  return x;
}

function parseCompactNumber(raw, decimalComma) {
  const num = parseFloat(normalizeNumberStr(raw, decimalComma));
  return Number.isFinite(num) ? num : null;
}

function looksLikeViewText(text) {
  const raw = normalizeText(text);
  if (!raw || !/\d/.test(raw)) return false;

  const t = raw.toLowerCase();

  // Reject obvious durations like 12:34 or 1:02:03.
  if (/\b\d{1,2}:\d{2}(?::\d{2})?\b/.test(t)) return false;

  if (/\b\d+(?:[.,]\d+)?\s*(k|m|b)\b/i.test(t)) return true;

  const markers = [
    "view",
    "aufruf",
    "\u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440", // просмотр
    "\u043c\u043b\u043d", // млн
    "\u043c\u043b\u0440\u0434", // млрд
    "\u0442\u044b\u0441", // тыс
    "\u4e07", // 万
    "\u4ebf", // 亿
    "\u5104", // 億
    "\ub9cc", // 만
    "\uc5b5", // 억
    "\uc870\ud68c", // 조회
  ];

  return markers.some((m) => t.includes(m));
}

function isExplicitZeroViews(tRaw, mode) {
  const t = tRaw.toLowerCase();

  // English fallback (common even on non-English UIs).
  if (/\bno\s+views?\b/i.test(t) || /\b0\s+views?\b/i.test(t)) return true;

  if (mode === "de") {
    if (/keine\s+aufrufe?/i.test(t) || /\b0\s+aufrufe?\b/i.test(t)) return true;
  }

  if (mode === "ru") {
    if (/\u043d\u0435\u0442\s+\u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440(?:\u0430|\u043e\u0432)?/i.test(t)) return true; // нет просмотров
    if (/\b0\s+\u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440/i.test(t)) return true;
  }

  if (mode === "ea") {
    if (/\u8996\u8074\u56de\u6570\u306a\u3057/.test(tRaw)) return true; // 視聴回数なし
    if (/\u6ca1\u6709\u89c2\u770b\u6b21\u6570/.test(tRaw) || /\u6682\u65e0\u89c2\u770b\u6b21\u6570/.test(tRaw)) return true;
    if (/0\s*(\u6b21\u64ad\u653e|\u6b21\u89c2\u770b|\u56de\u8996\u8074)/.test(tRaw)) return true;
  }

  if (mode === "kr") {
    if (/\uc870\ud68c\uc218\s+\uc5c6\uc74c/.test(tRaw) || /\uc870\ud68c\s+\uc5c6\uc74c/.test(tRaw)) return true; // 조회수 없음
    if (/0\s*\uc870\ud68c/.test(tRaw)) return true;
  }

  return false;
}

function parseViews(text) {
  if (!text) return null;

  const mode = SETTINGS.parseMode;
  const tRaw = normalizeText(text);
  if (!tRaw) return null;
  const t = tRaw.toLowerCase();

  // Treat explicit zero-view phrases as 0; keep unknown texts as null.
  if (isExplicitZeroViews(tRaw, mode)) return 0;

  if (mode === "us") {
    const m1 = t.match(/(\d+(?:[.,]\d+)?)(\s*)(k|m|b)\b/i);
    if (m1) {
      const num = parseCompactNumber(m1[1], false);
      if (num === null) return null;
      const suf = m1[3].toLowerCase();
      const mult = suf === "k" ? 1e3 : suf === "m" ? 1e6 : 1e9;
      return Math.round(num * mult);
    }

    if (t.includes("view")) {
      const m2 = t.match(/(\d[\d,\. ]*)/);
      if (m2) {
        const num = parseCompactNumber(m2[1], false);
        if (num !== null) return Math.round(num);
      }
    }

    return null;
  }

  if (mode === "de") {
    const mMio = t.match(/(\d+(?:[.,]\d+)?)(\s*)(mio)\b/i);
    if (mMio) {
      const num = parseCompactNumber(mMio[1], true);
      if (num === null) return null;
      return Math.round(num * 1e6);
    }

    const mMrd = t.match(/(\d+(?:[.,]\d+)?)(\s*)(mrd)\b/i);
    if (mMrd) {
      const num = parseCompactNumber(mMrd[1], true);
      if (num === null) return null;
      return Math.round(num * 1e9);
    }

    const mTsd = t.match(/(\d+(?:[.,]\d+)?)(\s*)(tsd)\b/i);
    if (mTsd) {
      const num = parseCompactNumber(mTsd[1], true);
      if (num === null) return null;
      return Math.round(num * 1e3);
    }

    if (t.includes("aufruf")) {
      const m = t.match(/(\d[\d\.\s,]*)/);
      if (m) {
        const num = parseCompactNumber(m[1], true);
        if (num !== null) return Math.round(num);
      }
    }

    return null;
  }

  if (mode === "ru") {
    const mMln = t.match(/(\d+(?:[.,]\d+)?)(\s*)(\u043c\u043b\u043d)\b/i);
    if (mMln) {
      const num = parseCompactNumber(mMln[1], true);
      if (num === null) return null;
      return Math.round(num * 1e6);
    }

    const mMlrd = t.match(/(\d+(?:[.,]\d+)?)(\s*)(\u043c\u043b\u0440\u0434)\b/i);
    if (mMlrd) {
      const num = parseCompactNumber(mMlrd[1], true);
      if (num === null) return null;
      return Math.round(num * 1e9);
    }

    const mTys = t.match(/(\d+(?:[.,]\d+)?)(\s*)(\u0442\u044b\u0441)\b/i);
    if (mTys) {
      const num = parseCompactNumber(mTys[1], true);
      if (num === null) return null;
      return Math.round(num * 1e3);
    }

    if (t.includes("\u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440")) {
      const m = t.match(/(\d[\d\.\s,]*)/);
      if (m) {
        const num = parseCompactNumber(m[1], true);
        if (num !== null) return Math.round(num);
      }
    }

    return null;
  }

  if (mode === "ea") {
    const mWan = tRaw.match(/(\d+(?:[.,]\d+)?)[\s]*\u4e07/);
    if (mWan) {
      const decimalComma = /,\d/.test(mWan[1]) && !/\.\d/.test(mWan[1]);
      const num = parseCompactNumber(mWan[1], decimalComma);
      if (num === null) return null;
      return Math.round(num * 1e4);
    }

    const mYi = tRaw.match(/(\d+(?:[.,]\d+)?)[\s]*(\u4ebf|\u5104)/);
    if (mYi) {
      const decimalComma = /,\d/.test(mYi[1]) && !/\.\d/.test(mYi[1]);
      const num = parseCompactNumber(mYi[1], decimalComma);
      if (num === null) return null;
      return Math.round(num * 1e8);
    }

    if (tRaw.includes("\u6b21\u64ad\u653e") || tRaw.includes("\u6b21\u89c2\u770b") || tRaw.includes("\u56de\u8996\u8074")) {
      const m = tRaw.match(/(\d[\d\.\s,]*)/);
      if (m) {
        const decimalComma = /,\d/.test(m[1]) && !/\.\d/.test(m[1]);
        const num = parseCompactNumber(m[1], decimalComma);
        if (num !== null) return Math.round(num);
      }
    }

    return null;
  }

  if (mode === "kr") {
    const mMan = tRaw.match(/(\d+(?:[.,]\d+)?)[\s]*\ub9cc/);
    if (mMan) {
      const decimalComma = /,\d/.test(mMan[1]) && !/\.\d/.test(mMan[1]);
      const num = parseCompactNumber(mMan[1], decimalComma);
      if (num === null) return null;
      return Math.round(num * 1e4);
    }

    const mEok = tRaw.match(/(\d+(?:[.,]\d+)?)[\s]*\uc5b5/);
    if (mEok) {
      const decimalComma = /,\d/.test(mEok[1]) && !/\.\d/.test(mEok[1]);
      const num = parseCompactNumber(mEok[1], decimalComma);
      if (num === null) return null;
      return Math.round(num * 1e8);
    }

    if (t.includes("\uc870\ud68c")) {
      const m = t.match(/(\d[\d,\. ]*)/);
      if (m) {
        const num = parseCompactNumber(m[1], false);
        if (num !== null) return Math.round(num);
      }
    }

    return null;
  }

  return null;
}

function shouldHide(views) {
  const thr = SETTINGS.threshold;
  if (SETTINGS.rule === "above") return views > thr;
  return views < thr;
}

function findCard(node) {
  if (!node || typeof node.closest !== "function") return null;
  return node.closest(CARD_SELECTOR);
}

function scanRoots() {
  const roots = [];

  if (isWatchPage()) {
    const secondary = document.querySelector("#secondary");
    if (secondary) roots.push(secondary);
  }

  if (isHomePage() || isSearchPage()) {
    const contents = document.querySelector("#contents");
    if (contents) roots.push(contents);
  }

  if (roots.length === 0) {
    const app = document.querySelector("ytd-app");
    if (app) roots.push(app);
  }

  return roots;
}

function collectCards(root) {
  const cards = new Set();

  if (root instanceof Element && root.matches(CARD_SELECTOR)) cards.add(root);

  if (root && typeof root.querySelectorAll === "function") {
    for (const card of root.querySelectorAll(CARD_SELECTOR)) {
      cards.add(card);
    }
  }

  return [...cards];
}

function collectCandidateTextNodes(card) {
  const candidates = [];

  for (const selector of VIEW_TEXT_SELECTORS) {
    candidates.push(...card.querySelectorAll(selector));
  }

  if (candidates.length === 0) {
    const broad = card.querySelectorAll("span, yt-formatted-string");
    let scanned = 0;
    for (const node of broad) {
      if (scanned >= CARD_FALLBACK_NODE_LIMIT) break;
      scanned += 1;
      if (looksLikeViewText(node.textContent || "")) candidates.push(node);
    }
  }

  return [...new Set(candidates)].filter((n) => (n.textContent || "").trim().length > 0);
}

function getCardViews(card) {
  const nodes = collectCandidateTextNodes(card);
  for (const node of nodes) {
    const views = parseViews(node.textContent);
    if (views !== null) return views;
  }
  return null;
}

function applyCardVisibility(card, hide) {
  if (hide) {
    card.style.display = "none";
    card.setAttribute(EXT_HIDDEN_ATTR, "1");
    return;
  }

  if (card.hasAttribute(EXT_HIDDEN_ATTR)) {
    card.style.display = "";
    card.removeAttribute(EXT_HIDDEN_ATTR);
  }
}

function filterCard(card) {
  const views = getCardViews(card);
  if (views === null) {
    applyCardVisibility(card, false);
    return;
  }

  applyCardVisibility(card, shouldHide(views));
}

function filterOnce() {
  if (!shouldRunOnThisPage()) return;

  const roots = scanRoots();
  for (const root of roots) {
    const cards = collectCards(root);
    for (const card of cards) {
      filterCard(card);
    }
  }
}

function runBurst() {
  let runs = 0;
  const iv = setInterval(() => {
    filterOnce();
    runs += 1;
    if (runs >= BURST_RUNS) clearInterval(iv);
  }, BURST_INTERVAL_MS);
}

function runWarmupRescans() {
  for (const delay of WARMUP_RESCAN_DELAYS_MS) {
    setTimeout(() => {
      filterOnce();
    }, delay);
  }
}

function scheduleMutationScan() {
  if (mutationDebounceId !== null) return;
  mutationDebounceId = setTimeout(() => {
    mutationDebounceId = null;
    filterOnce();
  }, MUTATION_DEBOUNCE_MS);
}

function startPeriodicRescan() {
  if (periodicRescanId !== null) clearInterval(periodicRescanId);
  periodicRescanId = setInterval(() => {
    filterOnce();
  }, PERIODIC_RESCAN_MS);
}

async function loadSettings() {
  const stored = await api.storage.local.get(["threshold", "rule", "pages", "parseMode"]);
  const storedPages = (stored.pages && typeof stored.pages === "object") ? stored.pages : {};

  SETTINGS = {
    threshold: (typeof stored.threshold === "number") ? stored.threshold : DEFAULTS.threshold,
    rule: VALID_RULES.has(stored.rule) ? stored.rule : DEFAULTS.rule,
    pages: { ...DEFAULTS.pages, ...storedPages },
    parseMode: VALID_PARSE_MODES.has(stored.parseMode) ? stored.parseMode : DEFAULTS.parseMode,
  };
}

function observe() {
  if (observerStarted) return;

  // At document_start, body/ytd-app may not exist yet. Observe the document root
  // so early page construction is still captured on the first load.
  const target = document.documentElement || document.body;
  if (!target) {
    document.addEventListener("readystatechange", observe, { once: true });
    return;
  }

  observerStarted = true;

  const obs = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === "characterData") {
        const card = findCard(m.target.parentElement);
        if (card) {
          filterCard(card);
          return;
        }
        scheduleMutationScan();
        return;
      }

      if (m.type === "childList" && (m.addedNodes.length || m.removedNodes.length)) {
        scheduleMutationScan();
        return;
      }
    }
  });

  obs.observe(target, { childList: true, subtree: true, characterData: true });

  window.addEventListener("yt-navigate-finish", () => {
    setTimeout(() => {
      filterOnce();
      runBurst();
      runWarmupRescans();
    }, 400);
  });

  window.addEventListener("focus", scheduleMutationScan);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleMutationScan();
  });
}

function attachRuntimeHandlers() {
  if (!api.runtime || !api.runtime.onMessage) return;

  api.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== "object") return undefined;

    if (msg.type === "ytvf_ping") {
      return Promise.resolve({ ok: true });
    }

    if (msg.type === "ytvf_rescan") {
      filterOnce();
      runBurst();
      runWarmupRescans();
      return Promise.resolve({ ok: true });
    }

    return undefined;
  });
}

async function init() {
  attachRuntimeHandlers();
  observe();
  startPeriodicRescan();
  filterOnce();
  runBurst();
  runWarmupRescans();

  try {
    await loadSettings();
  } catch (err) {
    // Keep filtering alive even if storage read fails transiently.
    SETTINGS = { ...DEFAULTS };
    console.warn("[yt-view-filter] loadSettings failed, using defaults:", err);
  }

  filterOnce();
  runBurst();
  runWarmupRescans();

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;

    const needsReload = changes.threshold || changes.rule || changes.pages || changes.parseMode;

    if (needsReload) {
      loadSettings()
        .catch((err) => {
          SETTINGS = { ...DEFAULTS };
          console.warn("[yt-view-filter] settings reload failed, using defaults:", err);
        })
        .then(() => {
          filterOnce();
          runBurst();
          runWarmupRescans();
          startPeriodicRescan();
        });
    }
  });
}

if (window.__ytViewFilterInitialized) {
  if (typeof window.__ytViewFilterRescan === "function") {
    window.__ytViewFilterRescan();
  }
} else {
  window.__ytViewFilterInitialized = true;
  window.__ytViewFilterRescan = () => {
    filterOnce();
    runBurst();
    runWarmupRescans();
  };
  init();
}
