// 校验开奖数据与组合排名算法；输出统计信息
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RED_COMBOS, TOTAL_COMBOS, redRank, rankToRed, comboIndex, indexToCombo, indexToWorld,
} from '../src/ssq.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_FILE = resolve(__dirname, '../public/data/ssq.json');

const data = JSON.parse(await readFile(DATA_FILE, 'utf8'));
const draws = data.draws;

// 1) 算法双射抽样验证
let checked = 0;
for (let rank = 0; rank < RED_COMBOS; rank += 9973) {
  const red = rankToRed(rank);
  if (redRank(red) !== rank) throw new Error(`rank 往返失败: ${rank}`);
  if (red[0] < 1 || red[5] > 33) throw new Error(`越界: ${rank}`);
  checked++;
}
// 边界值
for (const rank of [0, 1, RED_COMBOS - 1]) {
  const red = rankToRed(rank);
  if (redRank(red) !== rank) throw new Error(`边界 rank 失败: ${rank}`);
}
console.log(`算法抽样验证通过：${checked} + 边界 3 组`);

// 2) 数据 → 组合索引
const byCombo = new Map(); // index -> [codes]
const byBlue = new Array(16).fill(0);
for (const d of draws) {
  const idx = comboIndex(d.red, d.blue);
  if (!Number.isInteger(idx) || idx < 0 || idx >= TOTAL_COMBOS) throw new Error(`索引越界: ${d.code}`);
  if (indexToCombo(idx).blue !== d.blue) throw new Error(`蓝球往返失败: ${d.code}`);
  if (byCombo.has(idx)) byCombo.get(idx).push(d.code);
  else byCombo.set(idx, [d.code]);
  byBlue[d.blue - 1]++;
}

const dups = [...byCombo.entries()].filter(([, codes]) => codes.length > 1);
console.log(`总期数: ${draws.length}`);
console.log(`去重后已开奖组合: ${byCombo.size}`);
console.log(`重复组合数: ${dups.length}`);
for (const [idx, codes] of dups) console.log(`  组合 #${idx} 开出 ${codes.length} 次: ${codes.join(', ')}`);
console.log(`未开奖组合: ${(TOTAL_COMBOS - byCombo.size).toLocaleString('en-US')}`);
console.log(`开奖覆盖率: ${(byCombo.size / TOTAL_COMBOS * 100).toFixed(5)}%`);
console.log(`各蓝球层已开奖数: ${byBlue.join(', ')}`);

// 3) 抽样世界坐标范围
const w0 = indexToWorld(0);
const wLast = indexToWorld(TOTAL_COMBOS - 1);
console.log(`世界坐标示例: index 0 -> [${w0.map((v) => v.toFixed(1))}], last -> [${wLast.map((v) => v.toFixed(1))}]`);
console.log('数据校验通过 ✓');
