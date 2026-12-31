// 点云 GLSL 源码
//
// 橘色点云（未开奖组合）：一个顶点 = 一个组合。
// uSphereMode = 1 时，position 是量化到 0..65535 的单位球方向，着色器解码后乘 uRadius
// 展开到球面上；uSphereMode = 0 时用于标记点，position 为普通局部坐标（由 world 平移）。
// aFeat 是打包后的红球组合特征（和值 / 连号 / 同尾）。
// 点大小随透视距离变化：2 * uDensity * uPxScale / 深度。
// 球面点云 LOD：按 uKeep 用整数哈希抽样，远景稀疏成带间距的点阵、拉近逐步加密（筛选命中点不抽样）。
// 球面假光照：正对相机处最亮、轮廓与背面渐隐，让点云呈现球体体积感。
// 筛选开启时：命中点放大并换成高亮色，其余点大幅暗化；被查询/选中的未开奖点单独放大脉动。

export const ORANGE_VS = `
precision highp float;

attribute vec3 position;
attribute float aFeat;

uniform mat4 world;
uniform mat4 viewProjection;
uniform float uPxScale;
uniform float uDpr;
uniform float uDensity;
uniform float uTime;
uniform float uFilterOn;
uniform float uSumMin;
uniform float uSumMax;
uniform float uConsec;
uniform float uTail;
uniform vec3 uFocusPos;
uniform float uHasFocus;
uniform float uSphereMode;
uniform float uRadius;
uniform vec3 uCamPos;
uniform float uKeep;
uniform float uHitKeep;

varying float vShade;
varying float vHit;
varying float vFocus;
varying float vLight;

void main(void) {
  vec3 dir = vec3(0.0, 1.0, 0.0);
  vec4 worldPos;
  if (uSphereMode > 0.5) {
    dir = normalize(position * (2.0 / 65535.0) - 1.0);
    worldPos = world * vec4(dir * uRadius, 1.0);
  } else {
    worldPos = world * vec4(position, 1.0);
  }

  float hit = 0.0;
  if (uFilterOn > 0.5) {
    float f = aFeat;
    float sum = mod(f, 256.0);
    float consec = floor(mod(f, 1024.0) / 256.0);
    float tail = floor(mod(f, 4096.0) / 1024.0);

    float okSum = step(uSumMin, sum) * step(sum, uSumMax);
    float okConsec = 1.0;
    if (uConsec > 0.5) {
      if (uConsec < 1.5) okConsec = 1.0 - step(0.5, consec);
      else if (uConsec < 2.5) okConsec = step(0.5, consec);
      else okConsec = step(1.5, consec);
    }
    float okTail = 1.0;
    if (uTail > 0.5) {
      if (uTail < 1.5) okTail = 1.0 - step(0.5, tail);
      else if (uTail < 2.5) okTail = step(0.5, tail);
      else okTail = step(1.5, tail);
    }
    hit = okSum * okConsec * okTail;
  }
  vHit = hit;

  float focus = 0.0;
  if (uHasFocus > 0.5) {
    focus = 1.0 - step(0.5, distance(worldPos.xyz, uFocusPos));
  }
  vFocus = focus;

  // 球面点云 LOD：按整数哈希抽样，保持点与点之间有可见间距；拉近后逐步显出更多点。
  // 哈希只用 float32 可精确表示的整数运算，在各 GPU 上结果稳定一致。
  float h1 = mod(position.x * 13.0 + position.y * 37.0 + position.z * 71.0, 1009.0);
  float h2 = mod(position.x * 29.0 + position.y * 61.0 + position.z * 17.0, 887.0);
  float sel = mod(h1 * 977.0 + h2 * 131.0, 65521.0) / 65521.0;
  float keepLimit = mix(uKeep, uHitKeep, hit);
  if (uSphereMode > 0.5 && focus < 0.5 && sel > keepLimit) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  vec4 clip = viewProjection * worldPos;
  gl_Position = clip;

  float dist = max(clip.w, 0.001);
  float pxPerUnit = uPxScale / dist;

  vLight = 1.0;
  if (uSphereMode > 0.5) {
    vec3 viewDir = normalize(uCamPos - worldPos.xyz);
    float facing = dot(dir, viewDir);
    // 相机在球内时看到的是内壁，法线朝外与视线相反，反转符号使内壁同样正面受光
    if (length(uCamPos) < uRadius) facing = -facing;
    vLight = pow(max(facing, 0.0), 1.1);
  }

  float size = 2.0 * uDensity * uPxScale / dist;
  size *= mix(1.0, 1.5, hit);
  float pulse = 1.0 + 0.1 * sin(uTime * 4.4);
  float focusPx = max(15.0 * pxPerUnit * pulse, 16.0 * uDpr * pulse);
  size = mix(size, max(size, focusPx), focus);
  gl_PointSize = clamp(size, 2.0, 64.0);

  float h = fract(sin(dot(position, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  vShade = 0.78 + 0.22 * h;
}
`;

export const ORANGE_FS = `
precision highp float;

varying float vShade;
varying float vHit;
varying float vFocus;
varying float vLight;

uniform vec3 uColor;
uniform vec3 uHitColor;
uniform vec3 uFocusColor;
uniform float uAlpha;
uniform float uFilterOn;

void main(void) {
  vec2 p = gl_PointCoord - vec2(0.5);
  float d = length(p) * 2.0;
  float mask = 1.0 - smoothstep(0.66, 1.0, d);
  if (mask < 0.03) discard;

  vec3 col = uColor * vShade;
  float alpha = uAlpha * mask;

  // 球面假光照：正面明亮，轮廓与背面渐隐
  col *= 0.55 + 0.45 * vLight;
  alpha *= 0.12 + 0.88 * vLight;

  if (uFilterOn > 0.5) {
    col = mix(col, uHitColor * (0.82 + 0.18 * vShade), vHit);
    float hitAlpha = max(uAlpha, 0.58) * mask;
    alpha = mix(alpha * 0.08, hitAlpha, vHit);
  }

  col = mix(col, uFocusColor, vFocus);
  alpha = mix(alpha, mask, vFocus);

  gl_FragColor = vec4(col, alpha);
}
`;

// 红色点云（已开奖组合）：世界坐标直接给 float 位置。
// 圆点 = 柔光晕 + 亮核；aCount 记录同一组合被开出的次数（越多越大越亮）；
// 被选中的组合（uFocusPos）显著放大并脉动；最新一期（uLatestPos）带一圈光环；
// 材质 depthFunction = ALWAYS，保证红点始终浮在橘色点海之上。

export const RED_VS = `
precision highp float;

attribute vec3 position;
attribute float aCount;

uniform mat4 world;
uniform mat4 viewProjection;
uniform float uPxScale;
uniform float uDpr;
uniform float uTime;
uniform vec3 uFocusPos;
uniform float uHasFocus;
uniform vec3 uLatestPos;
uniform float uHasLatest;
uniform vec3 uCamPos;

varying float vFocus;
varying float vTone;
varying float vBoost;
varying float vLatest;
varying float vFacing;

void main(void) {
  vec4 worldPos = world * vec4(position, 1.0);
  vec4 clip = viewProjection * worldPos;
  gl_Position = clip;

  float dist = max(clip.w, 0.001);
  float pxPerUnit = uPxScale / dist;

  // 红点铺在球面上：朝相机的半球才明显，背面与极边缘渐隐，避免轮廓堆积成暗环
  vec3 nrm = normalize(worldPos.xyz + vec3(1e-5));
  vec3 vdir = normalize(uCamPos - worldPos.xyz);
  float facing = dot(nrm, vdir);
  if (length(uCamPos) < length(worldPos.xyz)) facing = -facing;
  vFacing = facing;

  vFocus = 0.0;
  if (uHasFocus > 0.5) {
    vFocus = 1.0 - step(0.5, distance(worldPos.xyz, uFocusPos));
  }
  vLatest = 0.0;
  if (uHasLatest > 0.5) {
    vLatest = 1.0 - step(0.5, distance(worldPos.xyz, uLatestPos));
  }

  float cnt = max(aCount, 1.0);
  float boost = min(log2(cnt), 2.6);
  vBoost = boost;
  float grow = 1.0 + 0.34 * boost;

  float basePx = min(max(5.4 * pxPerUnit * grow, 4.2 * uDpr * grow), 30.0 * uDpr * grow);
  float pulse = 1.0 + 0.12 * sin(uTime * 4.4);
  float focusPx = max(16.0 * pxPerUnit * pulse, 18.0 * uDpr * pulse);
  float px = mix(basePx, max(focusPx, basePx), vFocus);

  float latestPulse = 1.0 + 0.08 * sin(uTime * 2.8);
  float latestPx = max(9.0 * pxPerUnit * latestPulse, 9.0 * uDpr * latestPulse);
  px = mix(px, max(px, latestPx), vLatest);

  gl_PointSize = clamp(px, 2.0 * uDpr, 58.0 * uDpr);

  float h = fract(sin(dot(position, vec3(7.13, 91.7, 23.3))) * 9123.17);
  vTone = 0.84 + 0.16 * h;
}
`;

export const RED_FS = `
precision highp float;

varying float vFocus;
varying float vTone;
varying float vBoost;
varying float vLatest;
varying float vFacing;

uniform vec3 uColorCore;
uniform vec3 uColorHalo;
uniform vec3 uLatestRing;

void main(void) {
  vec2 p = gl_PointCoord - vec2(0.5);
  float d = length(p) * 2.0;
  if (d > 1.0) discard;

  float halo = pow(max(1.0 - d, 0.0), 2.4) * (1.0 + 0.22 * vBoost);
  float core = 1.0 - smoothstep(0.16, 0.46, d);
  float alpha = clamp(core + halo * 0.66, 0.0, 1.0);

  vec3 col = mix(uColorHalo, uColorCore, core) * min(vTone * (1.0 + 0.2 * vBoost), 1.65);
  col = min(col, vec3(1.0));
  col = mix(col, min(col * 1.35 + vec3(0.22, 0.07, 0.03), vec3(1.0)), vFocus);
  alpha = mix(alpha, min(alpha * 1.25, 1.0), vFocus);

  if (vLatest > 0.0) {
    float ring = 1.0 - smoothstep(0.0, 0.09, abs(d - 0.72));
    col = mix(col, uLatestRing, ring * vLatest);
    alpha = max(alpha, ring * 0.95 * vLatest);
  }

  // 背面红点极淡，正面保持明亮；聚焦点 / 最新一期不受衰减影响
  float face = smoothstep(-0.02, 0.32, vFacing);
  alpha *= mix(0.05 + 0.95 * face, 1.0, max(vFocus, vLatest));

  gl_FragColor = vec4(col, alpha);
}
`;
