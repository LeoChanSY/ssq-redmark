// 从 wangdaodao/DoubleColorBall 仓库拉取全部年份的双色球开奖数据，合并为 public/data/ssq.json
// 数据源：https://github.com/wangdaodao/DoubleColorBall
// 手动执行 npm run fetch-data 时更新本地快照；带 --optional 时拉取失败则沿用现有快照，不报错退出
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'wangdaodao/DoubleColorBall';
const BRANCH = 'main';
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/data`;

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_FILE = resolve(__dirname, '../public/data/ssq.json');

async function fetchJson(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
}

function validateDraw(d, year) {
  if (!d || typeof d.code !== 'string') throw new Error(`[${year}] 缺少期号`);
  if (!Array.isArray(d.red) || d.red.length !== 6) throw new Error(`[${d.code}] 红球数量异常`);
  for (let i = 0; i < 6; i++) {
    if (!Number.isInteger(d.red[i]) || d.red[i] < 1 || d.red[i] > 33) {
      throw new Error(`[${d.code}] 红球取值非法: ${d.red[i]}`);
    }
    if (i > 0 && d.red[i] <= d.red[i - 1]) throw new Error(`[${d.code}] 红球非升序或重复`);
  }
  if (!Number.isInteger(d.blue) || d.blue < 1 || d.blue > 16) {
    throw new Error(`[${d.code}] 蓝球取值非法: ${d.blue}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) throw new Error(`[${d.code}] 日期非法: ${d.date}`);
}

async function main() {
  console.log(`拉取索引: ${RAW_BASE}/index.json`);
  const index = await fetchJson(`${RAW_BASE}/index.json`);
  const years = index.years.map((y) => y.year);
  console.log(`年份范围: ${index.startYear}-${index.endYear}，共 ${years.length} 个年度文件`);

  const draws = [];
  for (const year of years) {
    const y = await fetchJson(`${RAW_BASE}/${year}.json`);
    const rows = Array.isArray(y.data) ? y.data : [];
    for (const d of rows) {
      validateDraw(d, year);
      draws.push({ code: d.code, date: d.date, red: d.red, blue: d.blue, sum: d.sum });
    }
    console.log(`  ${year}: ${rows.length} 期`);
  }

  // 按开奖日期升序整体排列
  draws.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  // 简单去重校验
  const seenCode = new Set();
  for (const d of draws) {
    if (seenCode.has(d.code)) throw new Error(`期号重复: ${d.code}`);
    seenCode.add(d.code);
  }

  const out = {
    source: `https://github.com/${REPO}`,
    branch: BRANCH,
    fetchedAt: new Date().toISOString(),
    dataUpdatedAt: index.updatedAt,
    startYear: index.startYear,
    endYear: index.endYear,
    totalCount: draws.length,
    draws,
  };

  await mkdir(dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(out), 'utf8');
  console.log(`已写入 ${OUT_FILE}`);
  console.log(`共 ${draws.length} 期；首期 ${draws[0].code} (${draws[0].date})，末期 ${draws[draws.length - 1].code} (${draws[draws.length - 1].date})`);
}

const optional = process.argv.includes('--optional');
main().catch((err) => {
  if (optional && existsSync(OUT_FILE)) {
    console.warn(`警告: 拉取最新开奖数据失败，沿用现有快照继续构建（${err && err.message ? err.message : err}）`);
    process.exit(0);
  }
  console.error('抓取失败:', err);
  process.exit(1);
});
