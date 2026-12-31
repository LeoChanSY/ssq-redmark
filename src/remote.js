// 进入页面时尝试从数据源仓库拉取一次最新开奖数据，
// 与本地快照 public/data/ssq.json 合并；失败（离线 / 超时 / 仓库不可达）时返回 null，由调用方回退本地快照。
const REPO = "wangdaodao/DoubleColorBall";
const BRANCH = "main";
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/data`;
const TIMEOUT_MS = 2500;

function validDraw(d) {
  if (!d || typeof d.code !== "string" || !/^\d{7}$/.test(d.code)) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date || "")) return false;
  if (!Array.isArray(d.red) || d.red.length !== 6) return false;
  for (let i = 0; i < 6; i++) {
    const n = d.red[i];
    if (!Number.isInteger(n) || n < 1 || n > 33) return false;
    if (i > 0 && n <= d.red[i - 1]) return false;
  }
  return Number.isInteger(d.blue) && d.blue >= 1 && d.blue <= 16;
}

async function getJson(url, signal) {
  const res = await fetch(url, { cache: "no-store", signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function refreshLatestData(localData) {
  if (!localData || !Array.isArray(localData.draws) || localData.draws.length === 0) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const index = await getJson(`${RAW_BASE}/index.json`, ctrl.signal);
    if (!index || !Array.isArray(index.years)) return null;
    // 只需补拉本地快照最后一年及之后的年度文件（新开奖通常追加在当前年份）
    const lastLocal = localData.draws[localData.draws.length - 1];
    const lastYear = String(lastLocal.code || "").slice(0, 4);
    const years = index.years
      .map((y) => String(y.year))
      .filter((y) => /^\d{4}$/.test(y) && y >= lastYear)
      .sort();
    if (years.length === 0) return null;

    const byCode = new Map(localData.draws.map((d) => [d.code, d]));
    let changed = false;
    for (const year of years) {
      if (ctrl.signal.aborted) break;
      let y = null;
      try {
        y = await getJson(`${RAW_BASE}/${year}.json`, ctrl.signal);
      } catch {
        continue;
      }
      const rows = y && Array.isArray(y.data) ? y.data : [];
      for (const d of rows) {
        if (!validDraw(d)) continue;
        const prev = byCode.get(d.code);
        if (
          !prev ||
          prev.date !== d.date ||
          prev.blue !== d.blue ||
          prev.red.length !== 6 ||
          prev.red.some((n, i) => n !== d.red[i])
        ) {
          byCode.set(d.code, { code: d.code, date: d.date, red: d.red.slice(), blue: d.blue, sum: d.sum });
          changed = true;
        }
      }
    }
    if (!changed) return null;
    const draws = [...byCode.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    return {
      ...localData,
      fetchedAt: new Date().toISOString(),
      dataUpdatedAt: index.updatedAt || localData.dataUpdatedAt,
      endYear: index.endYear || localData.endYear,
      totalCount: draws.length,
      draws,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
