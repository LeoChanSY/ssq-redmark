// 双色球组合数学：常数、colex 排名（组合数系统）与全局索引
// 规则：红球 33 选 6（不计顺序），蓝球 16 选 1

export const RED_MAX = 33;
export const RED_PICK = 6;
export const BLUE_MAX = 16;

/** C(33,6) = 1,107,568 */
export const RED_COMBOS = 1107568;
/** C(33,6) × 16 = 17,721,088 */
export const TOTAL_COMBOS = RED_COMBOS * BLUE_MAX;

// 二项式系数表 C[n][k]，n ∈ [0,33]，k ∈ [0,6]
const BINOM = Array.from({ length: RED_MAX + 1 }, () => new Array(RED_PICK + 1).fill(0));
for (let n = 0; n <= RED_MAX; n++) {
  BINOM[n][0] = 1;
  for (let k = 1; k <= Math.min(n, RED_PICK); k++) {
    BINOM[n][k] = (n === k ? 1 : (BINOM[n - 1][k - 1] || 0) + (BINOM[n - 1][k] || 0));
  }
}
export { BINOM };

/**
 * 红球组合 → colex 排名（0 .. 1,107,567）
 * rank = Σ C(c_i, i+1)，其中 c_i 为 0-based 升序红球
 * @param {number[]} red 1-based 升序 6 个红球
 */
export function redRank(red) {
  let rank = 0;
  for (let i = 0; i < RED_PICK; i++) {
    rank += BINOM[red[i] - 1][i + 1] || 0;
  }
  return rank;
}

/**
 * colex 排名 → 红球组合（1-based 升序）
 * @param {number} rank 0 .. 1,107,567
 */
export function rankToRed(rank) {
  const red = new Array(RED_PICK);
  let r = rank;
  for (let i = RED_PICK; i >= 1; i--) {
    let c = RED_MAX - 1;
    while (BINOM[c][i] > r) c--;
    red[i - 1] = c + 1;
    r -= BINOM[c][i];
  }
  return red;
}

/**
 * (红球, 蓝球) → 全局组合索引 0 .. 17,721,087
 * index = (blue - 1) * 1,107,568 + redRank(red)
 */
export function comboIndex(red, blue) {
  return (blue - 1) * RED_COMBOS + redRank(red);
}

/** 全局索引 → { red, blue } */
export function indexToCombo(index) {
  const blue = Math.floor(index / RED_COMBOS) + 1;
  const red = rankToRed(index % RED_COMBOS);
  return { red, blue };
}

// ---------- 红球组合特征（筛选 / 高亮） ----------
// 打包到 16 位整数，按 colex 排名索引：
//   bits 0..7   红球和值（21..183）
//   bits 8..9   连号等级：0 无连号 / 1 二连号 / 2 三连及以上
//   bits 10..11 同尾等级：0 无同尾 / 1 两个同尾 / 2 三个同尾及以上

export function redFeatures(red) {
  let sum = 0;
  let run = 1;
  let maxRun = 1;
  const tails = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < RED_PICK; i++) {
    const n = red[i];
    sum += n;
    if (i > 0) {
      if (n === red[i - 1] + 1) {
        run++;
        if (run > maxRun) maxRun = run;
      } else {
        run = 1;
      }
    }
    tails[n % 10]++;
  }
  let maxTail = 1;
  for (let t = 0; t < 10; t++) if (tails[t] > maxTail) maxTail = tails[t];
  const consec = maxRun >= 3 ? 2 : maxRun === 2 ? 1 : 0;
  const tail = maxTail >= 3 ? 2 : maxTail === 2 ? 1 : 0;
  return sum | (consec << 8) | (tail << 10);
}

/** 枚举全部 C(33,6) 个红球组合，写入按 colex 排名索引的特征表 */
export function buildFeatureTable() {
  const table = new Uint16Array(RED_COMBOS);
  const c = [1, 2, 3, 4, 5, 6];
  for (;;) {
    table[redRank(c)] = redFeatures(c);
    let i = RED_PICK - 1;
    while (i >= 0 && c[i] === RED_MAX - RED_PICK + i + 1) i--;
    if (i < 0) break;
    c[i]++;
    for (let j = i + 1; j < RED_PICK; j++) c[j] = c[j - 1] + 1;
  }
  return table;
}

/**
 * 特征匹配（与着色器里的判断保持一致）
 * filter: { sumMin, sumMax, consec, tail }
 * consec / tail 选项：0 不限 / 1 无 / 2 至少满足 / 3 高强度（三连或三同尾及以上）
 */
export function featureMatches(packed, filter) {
  const sum = packed & 0xff;
  if (sum < filter.sumMin || sum > filter.sumMax) return false;
  if (filter.consec) {
    const c = (packed >> 8) & 3;
    if (filter.consec === 1 && c !== 0) return false;
    if (filter.consec === 2 && c < 1) return false;
    if (filter.consec === 3 && c < 2) return false;
  }
  if (filter.tail) {
    const t = (packed >> 10) & 3;
    if (filter.tail === 1 && t !== 0) return false;
    if (filter.tail === 2 && t < 1) return false;
    if (filter.tail === 3 && t < 2) return false;
  }
  return true;
}

// ---------- 3D 布局（与着色器 / 场景约定一致） ----------
// 全部 17,721,088 个组合均匀铺在一个球面上（Fibonacci 球面）：
// 全局索引按黄金角螺旋展开，y 从北极到南极线性分布，每个点就是一个组合。
export const SPHERE_RADIUS = 900; // 球半径（世界单位）
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5)); // ≈ 2.39996 弧度

/** 全局索引 → 世界坐标（与点云着色器里的球面展开保持一致） */
export function indexToWorld(index, out = [0, 0, 0]) {
  const k = index + 0.5;
  const y = 1 - (2 * k) / TOTAL_COMBOS;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = GOLDEN_ANGLE * k;
  out[0] = SPHERE_RADIUS * Math.cos(theta) * r;
  out[1] = SPHERE_RADIUS * y;
  out[2] = SPHERE_RADIUS * Math.sin(theta) * r;
  return out;
}
