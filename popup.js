const api = typeof browser !== "undefined" ? browser : chrome;

const els = {
  rule: document.getElementById("rule"),
  threshold: document.getElementById("threshold"),
  pageHome: document.getElementById("pageHome"),
  pageSidebar: document.getElementById("pageSidebar"),
  pageSearch: document.getElementById("pageSearch"),
  parseMode: document.getElementById("parseMode"),
  save: document.getElementById("save"),
  reset: document.getElementById("reset"),
  status: document.getElementById("status"),
};

const DEFAULTS = {
  threshold: 10000,
  rule: "below",
  pages: { home: true, sidebar: true, search: true },
  parseMode: "us",
};

function setStatus(msg, ms = 1400) {
  els.status.textContent = msg;
  if (ms) setTimeout(() => (els.status.textContent = ""), ms);
}

function wireTabs() {
  const tabs = [...document.querySelectorAll(".tab")];
  const panes = {
    filter: document.getElementById("pane-filter"),
    pages: document.getElementById("pane-pages"),
    language: document.getElementById("pane-language"),
  };

  tabs.forEach(t => {
    t.addEventListener("click", () => {
      tabs.forEach(x => x.classList.remove("active"));
      t.classList.add("active");

      Object.values(panes).forEach(p => p.classList.remove("active"));
      panes[t.dataset.tab].classList.add("active");
    });
  });
}

async function load() {
  const stored = await api.storage.local.get(["threshold", "rule", "pages", "parseMode"]);

  const threshold = (typeof stored.threshold === "number") ? stored.threshold : DEFAULTS.threshold;
  const rule = stored.rule || DEFAULTS.rule;
  const pages = stored.pages || DEFAULTS.pages;
  const parseMode = stored.parseMode || DEFAULTS.parseMode;

  els.threshold.value = threshold;
  els.rule.value = rule;
  els.pageHome.checked = !!pages.home;
  els.pageSidebar.checked = !!pages.sidebar;
  els.pageSearch.checked = !!pages.search;
  els.parseMode.value = parseMode;
}

async function save() {
  const threshold = parseInt(els.threshold.value, 10);
  if (!Number.isFinite(threshold) || threshold < 0) {
    setStatus("Enter a valid threshold (0+).", 2000);
    return;
  }

  const rule = els.rule.value === "above" ? "above" : "below";
  const pages = {
    home: !!els.pageHome.checked,
    sidebar: !!els.pageSidebar.checked,
    search: !!els.pageSearch.checked,
  };
  const parseMode = els.parseMode.value;

  await api.storage.local.set({ threshold, rule, pages, parseMode });
  setStatus("Saved!");
}

async function reset() {
  await api.storage.local.set({ ...DEFAULTS });
  await load();
  setStatus("Reset!");
}

wireTabs();
load();

els.save.addEventListener("click", save);
els.reset.addEventListener("click", reset);