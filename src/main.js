// 界面与交互：统计、图例、开奖记录抽屉、组合查询、特征筛选、聚焦卡片、主题与偏好
// 样式表由 index.html 的 <link> 同步加载，避免首屏闪出未样式化 HTML

import { createViewer } from "./scene.js";
import { refreshLatestData } from "./remote.js";
import {
  RED_COMBOS,
  BLUE_MAX,
  TOTAL_COMBOS,
  comboIndex,
  indexToCombo,
  indexToWorld,
  redRank,
  buildFeatureTable,
  featureMatches,
} from "./ssq.js";

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toLocaleString("en-US");
const pad2 = (n) => String(n).padStart(2, "0");

const canvas = $("scene");
const loader = $("loader");
const loaderBar = $("loaderBar");
const loaderNum = $("loaderNum");
const focusTag = $("focusTag");
const focusTagText = $("focusTagText");
const focusCard = $("focusCard");
const drawer = $("drawer");

let draws = [];
let years = [];
let activeYear = "";
let distinctCount = 0;
let currentGid = -1;
let focusKind = null; // "drawn" | "undrawn" | null
let focusActive = false;
let flyTarget = null;
let focusToken = 0;
let featureTable = null;
const idxToGid = new Map();
const occurrenceByIdx = new Map();
const tmpTarget = [0, 0, 0];

// 显示偏好（localStorage 持久化）
let theme = "dark";
let cvd = false;
let perfMode = false;

const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* 忽略隐私模式等不可用场景 */
    }
  },
};

let viewer = null;
try {
  viewer = createViewer(canvas);
} catch (err) {
  fatal(err);
}

if (viewer) {
  readPrefs();
  applyPreferences();
  viewer.setPerformanceMode(perfMode);
  updatePrefButtons();
  main().catch(fatal);
}

function readPrefs() {
  theme = storage.get("ssq.theme") === "light" ? "light" : "dark";
  cvd = storage.get("ssq.cvd") === "1";
  const savedPerf = storage.get("ssq.perf");
  if (savedPerf === "1") perfMode = true;
  else if (savedPerf === "0") perfMode = false;
  else {
    // 首次访问：触屏 / 低核心 / 低内存设备默认开启流畅模式
    const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    const cores = navigator.hardwareConcurrency || 8;
    const mem = navigator.deviceMemory || 8;
    perfMode = Boolean(coarse || cores <= 4 || mem <= 4);
  }
}

function applyPreferences() {
  const root = document.documentElement;
  root.classList.toggle("theme-light", theme === "light");
  root.classList.toggle("cvd", cvd);
  $("legendCvdNote").hidden = !cvd;
  if (viewer) viewer.setPalette(theme, cvd);
  updatePrefButtons();
}

function updatePrefButtons() {
  $("themeBtn").textContent = theme === "light" ? "深色主题" : "亮色主题";
  $("cvdBtn").classList.toggle("active", cvd);
  $("perfBtn").classList.toggle("active", perfMode);
}

function fatal(err) {
  console.error(err);
  const title = loader && loader.querySelector(".loader-title");
  if (title) title.textContent = "无法加载三维场景";
  if (loaderBar && loaderBar.parentElement) loaderBar.parentElement.style.display = "none";
  if (loaderNum) loaderNum.textContent = (err && err.message) || String(err);
}

async function main() {
  const data = await loadData();
  hydrate(data);
  featureTable = buildFeatureTable();

  viewer.buildRedPoints(draws);
  renderStats();
  renderMeta(data);
  renderLegend();
  buildYears();
  renderList();
  bindEvents();
  startPerfLoop();

  await viewer.buildOrangeCloud(onBuildProgress, featureTable);

  loader.classList.add("done");
  setTimeout(() => loader.remove(), 700);
  viewer.playIntro();
}

async function loadData() {
  let res;
  try {
    res = await fetch("./data/ssq.json", { cache: "no-cache" });
  } catch {
    throw new Error("无法请求开奖数据，请检查网络或重新执行 npm run fetch-data");
  }
  if (!res.ok) throw new Error(`开奖数据请求失败（HTTP ${res.status}）`);
  const data = await res.json();
  if (!data || !Array.isArray(data.draws) || data.draws.length === 0) {
    throw new Error("开奖数据为空或格式不正确");
  }
  // 进入页面时尝试拉取一次最新开奖数据；失败或超时则继续使用本地快照
  const fresh = await refreshLatestData(data);
  return fresh || data;
}

function hydrate(data) {
  draws = data.draws.map((d, i) => ({ ...d, gid: i, idx: comboIndex(d.red, d.blue) }));
  idxToGid.clear();
  occurrenceByIdx.clear();
  for (const d of draws) {
    idxToGid.set(d.idx, d.gid); // 重复组合取最近一期
    occurrenceByIdx.set(d.idx, (occurrenceByIdx.get(d.idx) || 0) + 1);
  }
  distinctCount = occurrenceByIdx.size;
  const yearSet = new Set(draws.map((d) => String(d.code).slice(0, 4)));
  years = [...yearSet].sort((a, b) => Number(b) - Number(a));
  activeYear = years[0] || "";
}

// ---------- 统计 / 图例 / 元信息 ----------

function statHtml(cls, label, value, unit) {
  const unitHtml = unit ? `<span class="unit">${unit}</span>` : "";
  return `<div class="stat ${cls}"><span class="label">${label}</span><span class="value">${value}${unitHtml}</span></div>`;
}

function renderStats() {
  const undrawn = TOTAL_COMBOS - distinctCount;
  const coverage = ((distinctCount / TOTAL_COMBOS) * 100).toFixed(5);
  $("stats").innerHTML = [
    statHtml("is-total", "组合总数", fmt(TOTAL_COMBOS)),
    statHtml("is-red", "红色组合 · 已开出", fmt(distinctCount), "种"),
    statHtml("is-orange", "橘色组合 · 未开出", fmt(undrawn), "种"),
    statHtml("is-total", "累计开奖", fmt(draws.length), "期"),
    statHtml("is-total", "覆盖率", coverage, "%"),
    `<div class="stat is-perf"><span class="label">实时渲染</span><span class="value" id="perfValue">—</span></div>`,
  ].join("");
}

function renderMeta(data) {
  const updated = String(data.dataUpdatedAt || "").replace("T", " ").slice(0, 16);
  const dup = draws.length - distinctCount;
  $("dataMeta").innerHTML =
    `来源 <a href="https://github.com/wangdaodao/DoubleColorBall" target="_blank" rel="noreferrer">wangdaodao/DoubleColorBall</a>` +
    ` · 更新于 ${updated || "—"}` +
    (dup > 0 ? ` · 重复组合 ${dup} 期` : "");
}

function renderLegend() {
  $("legendUndrawn").textContent = fmt(TOTAL_COMBOS - distinctCount);
  $("legendDrawn").textContent = fmt(distinctCount);
}

// ---------- 开奖记录列表 ----------

function buildYears() {
  $("years").innerHTML = years
    .map((y) => `<button class="year-chip" type="button" data-year="${y}">${y}</button>`)
    .join("");
  syncYearChips();
}

function syncYearChips() {
  $("years")
    .querySelectorAll(".year-chip")
    .forEach((el) => el.classList.toggle("active", el.dataset.year === activeYear));
}

function ballsHtml(d) {
  const reds = d.red.map((n) => `<span class="ball red">${pad2(n)}</span>`).join("");
  return `${reds}<span class="ball-sep">+</span><span class="ball blue">${pad2(d.blue)}</span>`;
}

function drawItemHtml(d) {
  const active = d.gid === currentGid ? " active" : "";
  const times = occurrenceByIdx.get(d.idx) || 1;
  let badges = "";
  if (d.gid === draws.length - 1) badges += `<span class="di-badge is-latest">最新</span>`;
  if (times > 1) badges += `<span class="di-badge is-dup">×${times}</span>`;
  return (
    `<button class="draw-item${active}" type="button" data-gid="${d.gid}">` +
    `<span class="di-top">` +
    `<span class="di-code">${d.code}</span>` +
    `<span class="di-date">${d.date}</span>` +
    badges +
    `<span class="di-go">定位 →</span>` +
    `</span>` +
    `<span class="balls small">${ballsHtml(d)}</span>` +
    `</button>`
  );
}

function renderList() {
  const rows = draws.filter((d) => String(d.code).startsWith(activeYear)).reverse();
  $("drawList").innerHTML = rows.map(drawItemHtml).join("");
  syncYearChips();
  updateActiveItem(true);
}

function updateActiveItem(scroll) {
  $("drawList")
    .querySelectorAll(".draw-item")
    .forEach((el) => {
      const on = Number(el.dataset.gid) === currentGid;
      el.classList.toggle("active", on);
      if (on && scroll) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
}

// ---------- 聚焦交互 ----------

function fillFocusCard(d) {
  const times = occurrenceByIdx.get(d.idx) || 1;
  const isLatest = d.gid === draws.length - 1;
  $("fcCode").textContent = `${d.code} 期`;
  $("fcDate").textContent = d.date + (isLatest ? " · 最新一期" : "");
  $("fcBalls").innerHTML = ballsHtml(d);
  $("fcIndex").textContent = `#${fmt(d.idx + 1)}`;
  $("fcLayer").textContent = pad2(d.blue);
  $("fcRank").textContent = `${fmt(redRank(d.red))} / ${fmt(RED_COMBOS - 1)}`;
  $("fcPrev").disabled = currentGid <= 0;
  $("fcNext").disabled = currentGid >= draws.length - 1;
  const timesWrap = $("fcTimesWrap");
  timesWrap.hidden = times <= 1;
  $("fcTimes").textContent = times > 1 ? `${times} 次` : "";
}

function fillUndrawnCard(rec) {
  $("fcCode").textContent = "未开奖组合";
  $("fcDate").textContent = "尚未开出 · 橘色点";
  $("fcBalls").innerHTML = ballsHtml(rec);
  $("fcIndex").textContent = `#${fmt(rec.idx + 1)}`;
  $("fcLayer").textContent = pad2(rec.blue);
  $("fcRank").textContent = `${fmt(redRank(rec.red))} / ${fmt(RED_COMBOS - 1)}`;
  $("fcPrev").disabled = true;
  $("fcNext").disabled = true;
  $("fcTimesWrap").hidden = true;
}

function selectDraw(gid) {
  const d = draws[gid];
  if (!d) return;

  hidePickPop();
  currentGid = gid;
  focusKind = "drawn";
  focusToken++;
  const token = focusToken;
  const year = String(d.code).slice(0, 4);
  if (year !== activeYear) {
    activeYear = year;
    renderList();
  } else {
    updateActiveItem(true);
  }

  focusCard.classList.remove("is-undrawn");
  fillFocusCard(d);
  focusCard.hidden = false;

  focusActive = false;
  focusTag.hidden = true;
  focusTag.style.visibility = "";
  focusTag.classList.remove("is-undrawn");

  indexToWorld(d.idx, tmpTarget);
  const target = { x: tmpTarget[0], y: tmpTarget[1], z: tmpTarget[2] };
  focusTagText.textContent = `${d.code} 期`;

  viewer.flyTo(d.idx, "drawn", () => {
    if (token !== focusToken) return;
    flyTarget = target;
    focusActive = true;
    focusTag.hidden = false;
    updateFocusTagPosition();
  });

  if (window.matchMedia("(max-width: 960px)").matches) {
    drawer.classList.remove("open");
  }
}

function focusUndrawn(rec) {
  hidePickPop();
  currentGid = -1;
  focusKind = "undrawn";
  focusToken++;
  const token = focusToken;

  updateActiveItem(false);
  focusCard.classList.add("is-undrawn");
  fillUndrawnCard(rec);
  focusCard.hidden = false;

  focusActive = false;
  focusTag.hidden = true;
  focusTag.style.visibility = "";
  focusTag.classList.add("is-undrawn");
  focusTagText.textContent = "未开奖组合";

  indexToWorld(rec.idx, tmpTarget);
  const target = { x: tmpTarget[0], y: tmpTarget[1], z: tmpTarget[2] };

  viewer.flyTo(rec.idx, "undrawn", () => {
    if (token !== focusToken) return;
    flyTarget = target;
    focusActive = true;
    focusTag.hidden = false;
    updateFocusTagPosition();
  });

  if (window.matchMedia("(max-width: 960px)").matches) {
    drawer.classList.remove("open");
  }
}

function resetFocus() {
  if (!focusKind) return;
  hidePickPop();
  focusKind = null;
  currentGid = -1;
  focusToken++;
  focusActive = false;
  flyTarget = null;
  focusCard.hidden = true;
  focusCard.classList.remove("is-undrawn");
  focusTag.hidden = true;
  focusTag.style.visibility = "";
  focusTag.classList.remove("is-undrawn");
  updateActiveItem(false);
  viewer.resetView();
}

function updateFocusTagPosition() {
  if (!focusActive || !flyTarget) return;
  const p = viewer.projectToCss(flyTarget.x, flyTarget.y, flyTarget.z);
  if (!p.visible) {
    focusTag.style.visibility = "hidden";
    return;
  }
  focusTag.style.visibility = "visible";
  focusTag.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
}

// ---------- 点击点云：显示该点的组合 ----------

function hidePickPop() {
  const pop = $("pickPop");
  if (pop && !pop.hidden) pop.hidden = true;
  if (viewer) viewer.clearPickMarker();
}

function showPickPop(hit, clientX, clientY) {
  const drawnGid = idxToGid.get(hit.idx);
  const isDrawn = drawnGid !== undefined;
  let title = "未开奖组合 · 橘色点";
  let sub = `组合序号 #${fmt(hit.idx + 1)}`;
  if (isDrawn) {
    const d = draws[drawnGid];
    const times = occurrenceByIdx.get(hit.idx) || 1;
    const isLatest = drawnGid === draws.length - 1;
    title = `${d.code} 期 · ${d.date}`;
    sub = `已开出 ${times} 次 · 组合序号 #${fmt(hit.idx + 1)}` + (isLatest ? " · 最新一期" : "");
  }
  const combo = indexToCombo(hit.idx);
  $("pickTitle").textContent = title;
  $("pickSub").textContent = sub;
  $("pickBalls").innerHTML = ballsHtml(combo);
  const pop = $("pickPop");
  pop.classList.toggle("is-drawn", isDrawn);
  pop.hidden = false;
  viewer.setPickMarker(hit.idx);

  // 跟随点击位置，自动避开视口边缘
  const rect = pop.getBoundingClientRect();
  const pad = 10;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let x = clientX + 16;
  let y = clientY + 16;
  if (x + rect.width > vw - pad) x = clientX - rect.width - 16;
  if (y + rect.height > vh - pad) y = clientY - rect.height - 16;
  x = Math.max(pad, Math.min(vw - rect.width - pad, x));
  y = Math.max(pad, Math.min(vh - rect.height - pad, y));
  pop.style.left = `${Math.round(x)}px`;
  pop.style.top = `${Math.round(y)}px`;
}

function handleCanvasClick(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const hit = viewer.pickAt(clientX - rect.left, clientY - rect.top);
  if (!hit) {
    hidePickPop();
    return;
  }
  showPickPop(hit, clientX, clientY);
}

// ---------- 组合查询（任意 6 红 + 1 蓝） ----------

function comboFields() {
  return [...document.querySelectorAll(".combo-digit")];
}

function parseComboInput() {
  const vals = comboFields().map((el) => el.value.trim());
  if (vals.some((v) => v === "")) {
    return { error: "请填满 7 个框：6 个红球 + 1 个蓝球，每框一个号码" };
  }
  if (vals.some((v) => !/^\d{1,2}$/.test(v))) {
    return { error: "每个框只能填 1–2 位数字" };
  }
  const nums = vals.map(Number);
  const redRaw = nums.slice(0, 6);
  const blue = nums[6];
  for (const n of redRaw) {
    if (n < 1 || n > 33) return { error: "红球必须是 1–33 的整数" };
  }
  if (blue < 1 || blue > 16) return { error: "蓝球必须是 1–16 的整数" };
  const red = [...redRaw].sort((a, b) => a - b);
  for (let i = 1; i < red.length; i++) {
    if (red[i] === red[i - 1]) return { error: "红球不能重复" };
  }
  return { red, blue };
}

function showComboHint(text, isError) {
  const hint = $("comboHint");
  hint.hidden = false;
  hint.className = "combo-hint" + (isError ? " is-error" : " is-ok");
  hint.textContent = text;
}

function runComboQuery() {
  const parsed = parseComboInput();
  if (parsed.error) {
    showComboHint(parsed.error, true);
    return;
  }
  const idx = comboIndex(parsed.red, parsed.blue);
  const gid = idxToGid.get(idx);
  if (gid !== undefined) {
    const d = draws[gid];
    const times = occurrenceByIdx.get(idx) || 1;
    showComboHint(`已开出 ${times} 次，最近为 ${d.code} 期（${d.date}），已定位至红色点`, false);
    selectDraw(gid);
  } else {
    showComboHint(`该组合尚未开出，是橘色点，已定位（#${fmt(idx + 1)}）`, false);
    focusUndrawn({ red: parsed.red, blue: parsed.blue, idx });
  }
}

// ---------- 特征筛选（和值 / 连号 / 同尾号） ----------

function readFilterUi() {
  const norm = (value, lo, hi, dflt) => {
    const n = parseInt(value, 10);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(hi, Math.max(lo, n));
  };
  let sumMin = norm($("sumMin").value, 21, 183, 21);
  let sumMax = norm($("sumMax").value, 21, 183, 183);
  if (sumMin > sumMax) {
    const t = sumMin;
    sumMin = sumMax;
    sumMax = t;
  }
  $("sumMin").value = sumMin;
  $("sumMax").value = sumMax;
  const consec = Math.min(3, Math.max(0, parseInt($("consecSel").value, 10) || 0));
  const tail = Math.min(3, Math.max(0, parseInt($("tailSel").value, 10) || 0));
  const active = sumMin > 21 || sumMax < 183 || consec !== 0 || tail !== 0;
  return { active, sumMin, sumMax, consec, tail };
}

function applyFilter() {
  const f = readFilterUi();

  let totalHit = TOTAL_COMBOS;
  let drawnHit = draws.length;
  if (f.active) {
    let local = 0;
    for (let r = 0; r < RED_COMBOS; r++) {
      if (featureMatches(featureTable[r], f)) local++;
    }
    totalHit = local * BLUE_MAX;
    drawnHit = 0;
    for (const d of draws) {
      if (featureMatches(featureTable[redRank(d.red)], f)) drawnHit++;
    }
  }
  // 命中占比交给渲染器：高亮子集按同一目标点距抽样，避免命中较多时糊成实心一片
  viewer.applyFilter({ ...f, hitFraction: f.active ? totalHit / TOTAL_COMBOS : 1 });

  $("legendHitRow").hidden = !f.active;
  $("legendHit").textContent = f.active ? fmt(totalHit) : "—";
  $("filterSummary").textContent = f.active ? `已高亮 ${fmt(totalHit)} 种` : "";
  $("filterCount").textContent = f.active
    ? totalHit > 0
      ? `命中 ${fmt(totalHit)} 种组合（占全部 ${((totalHit / TOTAL_COMBOS) * 100).toFixed(3)}%），其中已开奖 ${fmt(drawnHit)} 期；其余组合暗化`
      : "没有任何组合满足当前条件"
    : "未启用筛选：所有橘色点保持默认样式";
}

function clearFilter() {
  $("sumMin").value = 21;
  $("sumMax").value = 183;
  $("consecSel").value = "0";
  $("tailSel").value = "0";
  applyFilter();
}

// ---------- 事件 ----------

function bindEvents() {
  $("years").addEventListener("click", (e) => {
    const chip = e.target.closest(".year-chip");
    if (!chip) return;
    const y = chip.dataset.year;
    if (y === activeYear) return;
    activeYear = y;
    renderList();
  });

  $("drawList").addEventListener("click", (e) => {
    const item = e.target.closest(".draw-item");
    if (!item) return;
    selectDraw(Number(item.dataset.gid));
  });

  $("randomBtn").addEventListener("click", () => {
    if (!draws.length) return;
    selectDraw(Math.floor(Math.random() * draws.length));
  });

  $("latestBtn").addEventListener("click", () => {
    if (draws.length) selectDraw(draws.length - 1);
  });

  $("fcPrev").addEventListener("click", () => {
    if (currentGid > 0) selectDraw(currentGid - 1);
  });

  $("fcNext").addEventListener("click", () => {
    if (currentGid >= 0 && currentGid < draws.length - 1) selectDraw(currentGid + 1);
  });

  $("fcReset").addEventListener("click", resetFocus);

  $("drawerFab").addEventListener("click", () => {
    drawer.classList.toggle("open");
  });

  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    hidePickPop();
    if (focusKind) resetFocus();
  });

  // 点击点云（区分拖拽与点击）：显示该点对应的组合
  let pickStart = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pickStart = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, type: e.pointerType };
    hidePickPop();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!pickStart || pickStart.id !== e.pointerId) return;
    const start = pickStart;
    pickStart = null;
    if (start.type === "mouse" && e.button !== 0) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const limit = start.type === "touch" ? 10 : 5;
    if (Math.hypot(dx, dy) > limit || performance.now() - start.t > 600) return;
    handleCanvasClick(e.clientX, e.clientY);
  });
  canvas.addEventListener("pointercancel", () => {
    pickStart = null;
  });
  canvas.addEventListener("wheel", hidePickPop, { passive: true });
  window.addEventListener("resize", hidePickPop);

  // 组合查询：6 红 + 1 蓝，每框一个号码（密码框掩码）
  $("comboBtn").addEventListener("click", runComboQuery);
  const comboEls = comboFields();
  const hideComboHint = () => {
    const hint = $("comboHint");
    if (!hint.hidden) hint.hidden = true;
  };
  const focusCombo = (el) => {
    if (!el) return;
    el.focus();
    el.select();
  };
  comboEls.forEach((el, i) => {
    el.addEventListener("focus", () => el.select());
    el.addEventListener("click", () => el.select());
    el.addEventListener("input", () => {
      const v = el.value.replace(/\D/g, "").slice(0, 2);
      el.value = v;
      hideComboHint();
      // 输满 2 位自动跳到下一框
      if (v.length === 2 && i < comboEls.length - 1) focusCombo(comboEls[i + 1]);
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        runComboQuery();
      } else if (e.key === " " || e.key === "," || e.key === "+" || e.key === "-") {
        // 空格 / 逗号 / 加号等作分隔符：当前框已有号码才跳下一框；
        // 空框（刚自动跳过来）忽略，避免连按空格多跳一格
        e.preventDefault();
        if (el.value !== "" && i < comboEls.length - 1) focusCombo(comboEls[i + 1]);
      } else if (e.key === "Backspace" && el.value === "" && i > 0) {
        e.preventDefault();
        focusCombo(comboEls[i - 1]);
      } else if (e.key === "ArrowLeft" && i > 0 && (el.value === "" || el.selectionStart === 0)) {
        e.preventDefault();
        focusCombo(comboEls[i - 1]);
      } else if (e.key === "ArrowRight" && i < comboEls.length - 1 && el.selectionStart === el.value.length) {
        e.preventDefault();
        focusCombo(comboEls[i + 1]);
      }
    });
    el.addEventListener("paste", (e) => {
      const text = e.clipboardData ? e.clipboardData.getData("text") : "";
      const tokens = text.match(/\d+/g) || [];
      if (tokens.length <= 1) return; // 单个数字走默认粘贴
      // 多段数字：从第一个框起依次铺开，支持整串粘贴 “2 6 17 19 24 27 + 12”
      e.preventDefault();
      hideComboHint();
      comboEls.forEach((f, k) => {
        f.value = tokens[k] ? tokens[k].slice(0, 2) : "";
      });
      focusCombo(comboEls[Math.min(comboEls.length - 1, tokens.length)]);
    });
  });

  // 特征筛选
  $("filterBtn").addEventListener("click", () => {
    const box = $("filterBox");
    const open = box.hidden;
    box.hidden = !open;
    const btn = $("filterBtn");
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.textContent = open ? "收起筛选 ▴" : "特征筛选 ▾";
  });
  $("filterApply").addEventListener("click", applyFilter);
  $("filterClear").addEventListener("click", clearFilter);
  for (const id of ["sumMin", "sumMax"]) {
    $(id).addEventListener("keydown", (e) => {
      if (e.key === "Enter") applyFilter();
    });
  }

  // 显示偏好
  $("themeBtn").addEventListener("click", () => {
    theme = theme === "light" ? "dark" : "light";
    storage.set("ssq.theme", theme);
    applyPreferences();
  });
  $("cvdBtn").addEventListener("click", () => {
    cvd = !cvd;
    storage.set("ssq.cvd", cvd ? "1" : "0");
    applyPreferences();
  });
  $("perfBtn").addEventListener("click", () => {
    perfMode = !perfMode;
    storage.set("ssq.perf", perfMode ? "1" : "0");
    viewer.setPerformanceMode(perfMode);
    updatePrefButtons();
  });

  viewer.scene.onAfterRenderObservable.add(updateFocusTagPosition);
}

// ---------- 加载进度 / 性能 ----------

function onBuildProgress(built) {
  const ratio = Math.max(0, Math.min(1, built / TOTAL_COMBOS));
  loaderBar.style.width = `${(ratio * 100).toFixed(2)}%`;
  loaderNum.textContent = `${fmt(Math.min(built, TOTAL_COMBOS))} / ${fmt(TOTAL_COMBOS)}`;
}

function startPerfLoop() {
  const perfValue = $("perfValue");
  if (!perfValue) return;
  window.setInterval(() => {
    if (!viewer) return;
    const fps = viewer.getFps();
    const visibleChunks = viewer.getActiveMeshCount();
    perfValue.innerHTML = `${fps.toFixed(0)}<span class="unit">FPS</span> · ${visibleChunks}<span class="unit">/128 块</span>`;
  }, 500);
}
