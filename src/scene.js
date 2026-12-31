// Babylon.js 场景：17,721,088 个双色球组合的三维点云
//
// 布局：全部组合均匀铺在一个球面上（Fibonacci 球面），每个点 = 一个组合，
// 世界坐标由 indexToWorld 给出（全局索引 → 黄金角螺旋方向 → 半径 SPHERE_RADIUS 的球面）。
// 橘色点云顶点存 Uint16 量化的单位球方向（0..65535），着色器解码后展开到球面，
// 按全局索引分 128 块，每块带真实包围盒以支持视锥剔除。
// 已开奖组合单独成红色点云，渲染组 1 + depthFunction=ALWAYS 保证始终浮在橘色点海之上。

import { Engine } from "@babylonjs/core/Engines/engine";
import { Scene } from "@babylonjs/core/scene";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Constants } from "@babylonjs/core/Engines/constants";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";

import {
  comboIndex,
  indexToWorld,
  GOLDEN_ANGLE,
  SPHERE_RADIUS,
  RED_COMBOS,
  TOTAL_COMBOS,
} from "./ssq.js";
import { ORANGE_FS, ORANGE_VS, RED_FS, RED_VS } from "./shaders.js";

const CHUNKS_PER_LAYER = 8;
const CHUNK_SIZE = RED_COMBOS / CHUNKS_PER_LAYER; // 138,446
const TOTAL_CHUNKS = TOTAL_COMBOS / CHUNK_SIZE; // 128
const DUMMY_INDICES = new Uint16Array([0, 1, 2]);

const HOME_ALPHA = -Math.PI * 0.68;
const HOME_BETA = 1.1;
const HOME_RADIUS = 3050;
const INTRO_START_SCALE = 1.42;
const FOCUS_RADIUS = 130;
const FLY_DURATION = 1700;
const RESET_DURATION = 1500;
const INTRO_DURATION = 2200;

const FOCUS_NONE = new Vector3(1e9, 1e9, 1e9);

// 点云 LOD：全部点铺满球面时相邻点的世界间距（约 0.758），
// 按相机距离抽样使屏幕上的相邻点保持 LOD_SPACING_PX 的目标间距；
// 近景也保留 LOD_MAX_KEEP 的抽样上限，避免放大后 2x 点径重新糊成一片。
const POINT_SPACING = Math.sqrt((4 * Math.PI * SPHERE_RADIUS * SPHERE_RADIUS) / TOTAL_COMBOS);
const LOD_SPACING_PX = 5.5;
const LOD_MAX_KEEP = 0.16;

// 配色方案：dark / light 主题 × 普通 / 色觉友好（正常红绿区分困难时，已开奖改用蓝色）
// alpha 为橘色点云的透明度：LOD 稀疏点之间不叠亮，单个点需要较高的不透明度
const PALETTES = {
  dark: {
    orange: [1.0, 0.56, 0.12],
    hit: [0.55, 0.92, 1.0],
    focusOrange: [1.0, 0.95, 0.74],
    pick: [0.18, 0.95, 0.45],
    redCore: [1.0, 0.3, 0.22],
    redHalo: [1.0, 0.1, 0.06],
    ring: [1.0, 0.97, 0.92],
    alpha: 0.9,
  },
  "dark-cvd": {
    orange: [1.0, 0.58, 0.12],
    hit: [1.0, 1.0, 1.0],
    focusOrange: [1.0, 1.0, 1.0],
    pick: [0.18, 0.95, 0.45],
    redCore: [0.42, 0.72, 1.0],
    redHalo: [0.12, 0.4, 1.0],
    ring: [1.0, 1.0, 1.0],
    alpha: 0.9,
  },
  light: {
    orange: [0.93, 0.45, 0.04],
    hit: [0.02, 0.42, 0.85],
    focusOrange: [0.85, 0.28, 0.0],
    pick: [0.02, 0.6, 0.23],
    redCore: [0.92, 0.12, 0.1],
    redHalo: [0.95, 0.25, 0.12],
    ring: [0.1, 0.14, 0.22],
    alpha: 0.95,
  },
  "light-cvd": {
    orange: [0.93, 0.47, 0.04],
    hit: [0.72, 0.05, 0.6],
    focusOrange: [0.5, 0.15, 0.0],
    pick: [0.02, 0.6, 0.23],
    redCore: [0.07, 0.4, 1.0],
    redHalo: [0.22, 0.55, 1.0],
    ring: [0.08, 0.12, 0.2],
    alpha: 0.95,
  },
};

function rgb(arr) {
  return new Color3(arr[0], arr[1], arr[2]);
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function createViewer(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

  const engine = new Engine(
    canvas,
    true,
    {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    },
    false
  );
  engine.setHardwareScalingLevel(1 / dpr);
  engine.resize();

  const scene = new Scene(engine);
  scene.clearColor = new Color4(0, 0, 0, 0);
  scene.skipPointerMovePicking = true;

  const camera = new ArcRotateCamera(
    "orbit",
    HOME_ALPHA,
    HOME_BETA,
    HOME_RADIUS,
    Vector3.Zero(),
    scene
  );
  scene.activeCamera = camera;
  camera.fov = 0.8;
  camera.minZ = 1;
  camera.maxZ = 16000;
  camera.lowerRadiusLimit = 16;
  camera.upperRadiusLimit = 5200;
  camera.lowerBetaLimit = 0.06;
  camera.upperBetaLimit = Math.PI - 0.06;
  camera.wheelDeltaPercentage = 0.02;
  camera.pinchDeltaPercentage = 0.02;
  camera.panningSensibility = 1800;
  camera.inertia = 0.86;
  camera.attachControl(canvas, true);

  // ---------- 橘色点云材质（未开奖组合） ----------

  const orangeMaterial = new ShaderMaterial(
    "orange-mat",
    scene,
    { vertexSource: ORANGE_VS, fragmentSource: ORANGE_FS },
    {
      attributes: ["position", "aFeat"],
      uniforms: [
        "world",
        "viewProjection",
        "uPxScale",
        "uDpr",
        "uDensity",
        "uTime",
        "uFilterOn",
        "uSumMin",
        "uSumMax",
        "uConsec",
        "uTail",
        "uFocusPos",
        "uHasFocus",
        "uSphereMode",
        "uRadius",
        "uCamPos",
        "uKeep",
        "uHitKeep",
        "uColor",
        "uHitColor",
        "uFocusColor",
        "uAlpha",
      ],
      needAlphaBlending: true,
    }
  );
  orangeMaterial.pointsCloud = true;
  orangeMaterial.backFaceCulling = false;
  orangeMaterial.disableDepthWrite = true;
  orangeMaterial.setFloat("uDpr", dpr);
  orangeMaterial.setFloat("uDensity", 0.6);
  orangeMaterial.setFloat("uTime", 0);
  orangeMaterial.setFloat("uFilterOn", 0);
  orangeMaterial.setFloat("uSumMin", 21);
  orangeMaterial.setFloat("uSumMax", 183);
  orangeMaterial.setFloat("uConsec", 0);
  orangeMaterial.setFloat("uTail", 0);
  orangeMaterial.setVector3("uFocusPos", FOCUS_NONE);
  orangeMaterial.setFloat("uHasFocus", 0);
  orangeMaterial.setFloat("uSphereMode", 1);
  orangeMaterial.setFloat("uRadius", SPHERE_RADIUS);
  orangeMaterial.setVector3("uCamPos", Vector3.Zero());
  orangeMaterial.setFloat("uKeep", 1);
  orangeMaterial.setFloat("uHitKeep", 1);
  orangeMaterial.setFloat("uAlpha", 0.9);
  orangeMaterial.setColor3("uColor", rgb(PALETTES.dark.orange));
  orangeMaterial.setColor3("uHitColor", rgb(PALETTES.dark.hit));
  orangeMaterial.setColor3("uFocusColor", rgb(PALETTES.dark.focusOrange));

  // ---------- 红色点云材质（已开奖组合） ----------

  const redMaterial = new ShaderMaterial(
    "red-mat",
    scene,
    { vertexSource: RED_VS, fragmentSource: RED_FS },
    {
      attributes: ["position", "aCount"],
      uniforms: [
        "world",
        "viewProjection",
        "uPxScale",
        "uDpr",
        "uTime",
        "uFocusPos",
        "uHasFocus",
        "uLatestPos",
        "uHasLatest",
        "uCamPos",
        "uColorCore",
        "uColorHalo",
        "uLatestRing",
      ],
      needAlphaBlending: true,
    }
  );
  redMaterial.pointsCloud = true;
  redMaterial.backFaceCulling = false;
  redMaterial.disableDepthWrite = true;
  redMaterial.depthFunction = Constants.ALWAYS;
  redMaterial.setFloat("uDpr", dpr);
  redMaterial.setFloat("uTime", 0);
  redMaterial.setVector3("uFocusPos", FOCUS_NONE);
  redMaterial.setFloat("uHasFocus", 0);
  redMaterial.setVector3("uLatestPos", FOCUS_NONE);
  redMaterial.setFloat("uHasLatest", 0);
  redMaterial.setVector3("uCamPos", Vector3.Zero());
  redMaterial.setColor3("uColorCore", rgb(PALETTES.dark.redCore));
  redMaterial.setColor3("uColorHalo", rgb(PALETTES.dark.redHalo));
  redMaterial.setColor3("uLatestRing", rgb(PALETTES.dark.ring));

  // 标记点材质工厂（未开奖聚焦点 / 点击绿色点共用）：普通局部坐标单点，
  // 复用橘色点云着色器的 focus 通道；uSphereMode = 0，不走球面展开与光照衰减。
  function createMarkerMaterial(name) {
    const mat = new ShaderMaterial(
      name,
      scene,
      { vertexSource: ORANGE_VS, fragmentSource: ORANGE_FS },
      {
        attributes: ["position", "aFeat"],
        uniforms: [
          "world",
          "viewProjection",
          "uPxScale",
          "uDpr",
          "uDensity",
          "uTime",
          "uFilterOn",
          "uSumMin",
          "uSumMax",
          "uConsec",
          "uTail",
          "uFocusPos",
          "uHasFocus",
          "uSphereMode",
          "uRadius",
          "uCamPos",
          "uKeep",
          "uHitKeep",
          "uColor",
          "uHitColor",
          "uFocusColor",
          "uAlpha",
        ],
        needAlphaBlending: true,
      }
    );
    mat.pointsCloud = true;
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.setFloat("uDpr", dpr);
    mat.setFloat("uDensity", 0.6);
    mat.setFloat("uTime", 0);
    mat.setFloat("uFilterOn", 0);
    mat.setFloat("uSumMin", 21);
    mat.setFloat("uSumMax", 183);
    mat.setFloat("uConsec", 0);
    mat.setFloat("uTail", 0);
    mat.setVector3("uFocusPos", Vector3.Zero());
    mat.setFloat("uHasFocus", 1);
    mat.setFloat("uSphereMode", 0);
    mat.setFloat("uRadius", SPHERE_RADIUS);
    mat.setVector3("uCamPos", Vector3.Zero());
    mat.setFloat("uKeep", 1);
    mat.setFloat("uHitKeep", 1);
    mat.setFloat("uAlpha", 1);
    return mat;
  }

  function createMarkerMesh(name, material, group) {
    const mesh = new Mesh(name, scene);
    mesh.material = material;
    mesh.renderingGroupId = group;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.isPickable = false;
    const posVb = new VertexBuffer(
      engine,
      new Float32Array(9),
      VertexBuffer.PositionKind,
      { size: 3 }
    );
    mesh.setVerticesBuffer(posVb, true, 3);
    const featVb = new VertexBuffer(engine, new Uint16Array(3), "aFeat", { size: 1 });
    mesh.setVerticesBuffer(featVb, true, 3);
    mesh.setIndices(DUMMY_INDICES);
    mesh.setEnabled(false);
    return mesh;
  }

  // 未开奖组合的聚焦标记：单独一份单点网格，画在渲染组 1（橘色点海之上），
  // 避免被周围橘色点叠盖而发花；顶点局部为原点，世界位置由 mesh.position 平移。
  const focusMaterial = createMarkerMaterial("focus-mat");
  focusMaterial.setColor3("uColor", rgb(PALETTES.dark.focusOrange));
  focusMaterial.setColor3("uHitColor", rgb(PALETTES.dark.focusOrange));
  focusMaterial.setColor3("uFocusColor", rgb(PALETTES.dark.focusOrange));
  const orangeFocusMesh = createMarkerMesh("orange-focus-marker", focusMaterial, 1);

  // 点击选中的组合标记：单独一份绿色单点网格，画在渲染组 2（最顶层），
  // 任何距离下都保持清晰醒目。
  const pickMaterial = createMarkerMaterial("pick-mat");
  pickMaterial.setColor3("uColor", rgb(PALETTES.dark.pick));
  pickMaterial.setColor3("uHitColor", rgb(PALETTES.dark.pick));
  pickMaterial.setColor3("uFocusColor", rgb(PALETTES.dark.pick));
  const pickMarker = createMarkerMesh("pick-marker", pickMaterial, 2);

  // ---------- 状态 ----------

  const tmpWorld = [0, 0, 0];
  const orangeChunks = [];
  let redMesh = null;
  let redPointCount = 0;
  let cloudReady = false;
  const latestPos = new Vector3();

  let tween = null;
  const tweenTarget = new Vector3();

  let palette = PALETTES.dark;
  let manualScale = 1;
  let adaptiveScale = 1;
  let lastAdaptCheck = 0;
  let slowTicks = 0;
  let orangeDensity = 0.6;
  const redPickList = [];
  let filterFraction = 1;

  // ---------- 橘色点云构建 ----------

  async function buildOrangeCloud(onProgress, featureTable) {
    // 全局 17,721,088 个组合按索引顺序分 128 块（每块 138,446 点），
    // 顶点为量化到 0..65535 的球面单位方向 (x, y, z)，着色器解码后乘 SPHERE_RADIUS 展开。
    // 方向按 Fibonacci 球面公式生成：y 线性分布、方位角按黄金角递推旋转，避免逐点三角函数。
    const featTable = featureTable || new Uint16Array(RED_COMBOS);
    const Q = 32767.5; // 0..65535 ↔ -1..1
    const cosStep = Math.cos(GOLDEN_ANGLE);
    const sinStep = Math.sin(GOLDEN_ANGLE);

    let built = 0;
    let made = 0;
    for (let chunk = 0; chunk < TOTAL_CHUNKS; chunk++) {
      const layer = Math.floor(chunk / CHUNKS_PER_LAYER);
      const c = chunk % CHUNKS_PER_LAYER;
      const gStart = chunk * CHUNK_SIZE;
      const arr = new Uint16Array(CHUNK_SIZE * 3);
      let ct = Math.cos(GOLDEN_ANGLE * (gStart + 0.5));
      let st = Math.sin(GOLDEN_ANGLE * (gStart + 0.5));
      let minX = 65535, maxX = 0;
      let minY = 65535, maxY = 0;
      let minZ = 65535, maxZ = 0;
      let p = 0;
      for (let j = 0; j < CHUNK_SIZE; j++) {
        const y = 1 - (2 * (gStart + j + 0.5)) / TOTAL_COMBOS;
        const rad = Math.sqrt(Math.max(0, 1 - y * y));
        const qx = Math.round((ct * rad + 1) * Q);
        const qy = Math.round((y + 1) * Q);
        const qz = Math.round((st * rad + 1) * Q);
        arr[p++] = qx;
        arr[p++] = qy;
        arr[p++] = qz;
        if (qx < minX) minX = qx;
        if (qx > maxX) maxX = qx;
        if (qy < minY) minY = qy;
        if (qy > maxY) maxY = qy;
        if (qz < minZ) minZ = qz;
        if (qz > maxZ) maxZ = qz;
        const nct = ct * cosStep - st * sinStep;
        st = st * cosStep + ct * sinStep;
        ct = nct;
      }

      const mesh = new Mesh(`combos-${layer}-${c}`, scene);
      mesh.material = orangeMaterial;
      mesh.isPickable = false;
      mesh.alwaysSelectAsActiveMesh = false;

      const vb = new VertexBuffer(engine, arr, VertexBuffer.PositionKind, { size: 3 });
      mesh.setVerticesBuffer(vb, true, CHUNK_SIZE);
      const localStart = c * CHUNK_SIZE;
      const featVb = new VertexBuffer(
        engine,
        featTable.subarray(localStart, localStart + CHUNK_SIZE),
        "aFeat",
        { size: 1 }
      );
      mesh.setVerticesBuffer(featVb, true, CHUNK_SIZE);
      mesh.setIndices(DUMMY_INDICES);

      // 顶点是量化方向，Babylon 无法自动推导位置；手动给出该块在球面上的包围盒用于视锥剔除
      const pad = 1.04;
      const w = (q) => (q / Q - 1) * SPHERE_RADIUS * pad;
      mesh.setBoundingInfo(
        new BoundingInfo(
          new Vector3(w(minX), w(minY), w(minZ)),
          new Vector3(w(maxX), w(maxY), w(maxZ))
        )
      );
      mesh.freezeWorldMatrix();

      orangeChunks.push(mesh);
      built += CHUNK_SIZE;
      made++;
      if (onProgress) onProgress(built);
      if (made % 4 === 0 && made < TOTAL_CHUNKS) {
        await nextFrame();
      }
    }
    cloudReady = true;
  }

  // ---------- 红色点云构建 ----------

  function buildRedPoints(draws) {
    // 同一组合可能被开出多次：按全局索引聚合，记录出现次数（aCount）与最新一期位置
    const counts = new Map();
    let latestIdx = -1;
    for (let i = 0; i < draws.length; i++) {
      const d = draws[i];
      const idx = d.idx !== undefined ? d.idx : comboIndex(d.red, d.blue);
      counts.set(idx, (counts.get(idx) || 0) + 1);
      latestIdx = idx;
    }
    redPointCount = counts.size;
    redPickList.length = 0;
    if (redMesh) {
      redMesh.dispose();
      redMesh = null;
    }
    if (redPointCount === 0) {
      redMaterial.setFloat("uHasLatest", 0);
      return 0;
    }

    const data = new Float32Array(redPointCount * 3);
    const countData = new Float32Array(redPointCount);
    let k = 0;
    for (const [idx, n] of counts) {
      indexToWorld(idx, tmpWorld);
      data[k * 3] = tmpWorld[0];
      data[k * 3 + 1] = tmpWorld[1];
      data[k * 3 + 2] = tmpWorld[2];
      countData[k] = n;
      redPickList.push({ idx, x: tmpWorld[0], y: tmpWorld[1], z: tmpWorld[2], count: n });
      k++;
    }

    const mesh = new Mesh("drawn-points", scene);
    mesh.material = redMaterial;
    mesh.renderingGroupId = 1;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.isPickable = false;

    const vb = new VertexBuffer(engine, data, VertexBuffer.PositionKind, { size: 3 });
    mesh.setVerticesBuffer(vb, true, redPointCount);
    const countVb = new VertexBuffer(engine, countData, "aCount", { size: 1 });
    mesh.setVerticesBuffer(countVb, true, redPointCount);
    mesh.setIndices(DUMMY_INDICES);
    mesh.freezeWorldMatrix();

    if (latestIdx >= 0) {
      indexToWorld(latestIdx, tmpWorld);
      latestPos.set(tmpWorld[0], tmpWorld[1], tmpWorld[2]);
      redMaterial.setVector3("uLatestPos", latestPos);
      redMaterial.setFloat("uHasLatest", 1);
    } else {
      redMaterial.setFloat("uHasLatest", 0);
    }

    redMesh = mesh;
    return redPointCount;
  }

  // ---------- 相机补间 ----------

  function startTween(toTarget, toRadius, duration, onArrive) {
    camera.inertialAlphaOffset = 0;
    camera.inertialBetaOffset = 0;
    camera.inertialRadiusOffset = 0;
    camera.inertialPanningX = 0;
    camera.inertialPanningY = 0;
    camera.detachControl();
    tween = {
      fromTarget: camera.target.clone(),
      fromRadius: camera.radius,
      toTarget: toTarget.clone(),
      toRadius,
      start: performance.now(),
      duration,
      onArrive,
    };
  }

  function flyTo(index, kind, onArrive) {
    indexToWorld(index, tmpWorld);
    const target = new Vector3(tmpWorld[0], tmpWorld[1], tmpWorld[2]);
    if (kind === "undrawn") {
      // 未开奖组合在橘色点云里高亮（另加一份顶层标记点），同时取消红色点云的聚焦
      orangeMaterial.setVector3("uFocusPos", target);
      orangeMaterial.setFloat("uHasFocus", 1);
      focusMaterial.setVector3("uFocusPos", target);
      orangeFocusMesh.position.copyFrom(target);
      orangeFocusMesh.setEnabled(true);
      redMaterial.setVector3("uFocusPos", FOCUS_NONE);
      redMaterial.setFloat("uHasFocus", 0);
    } else {
      redMaterial.setVector3("uFocusPos", target);
      redMaterial.setFloat("uHasFocus", 1);
      orangeMaterial.setVector3("uFocusPos", FOCUS_NONE);
      orangeMaterial.setFloat("uHasFocus", 0);
      orangeFocusMesh.setEnabled(false);
    }
    startTween(target, FOCUS_RADIUS, FLY_DURATION, onArrive);
  }

  function resetView(onArrive) {
    redMaterial.setVector3("uFocusPos", FOCUS_NONE);
    redMaterial.setFloat("uHasFocus", 0);
    orangeMaterial.setVector3("uFocusPos", FOCUS_NONE);
    orangeMaterial.setFloat("uHasFocus", 0);
    focusMaterial.setVector3("uFocusPos", FOCUS_NONE);
    orangeFocusMesh.setEnabled(false);
    startTween(Vector3.Zero(), HOME_RADIUS, RESET_DURATION, onArrive);
  }

  // ---------- 筛选 / 主题 / 性能模式 ----------

  function applyFilter(filter) {
    const on = !!(filter && filter.active);
    filterFraction = on && typeof filter.hitFraction === "number" ? filter.hitFraction : 1;
    orangeMaterial.setFloat("uFilterOn", on ? 1 : 0);
    if (filter) {
      orangeMaterial.setFloat("uSumMin", filter.sumMin);
      orangeMaterial.setFloat("uSumMax", filter.sumMax);
      orangeMaterial.setFloat("uConsec", filter.consec);
      orangeMaterial.setFloat("uTail", filter.tail);
    }
  }

  function setPalette(themeName, colorBlind) {
    const key = `${themeName === "light" ? "light" : "dark"}${colorBlind ? "-cvd" : ""}`;
    palette = PALETTES[key] || PALETTES.dark;
    orangeMaterial.setColor3("uColor", rgb(palette.orange));
    orangeMaterial.setColor3("uHitColor", rgb(palette.hit));
    orangeMaterial.setColor3("uFocusColor", rgb(palette.focusOrange));
    focusMaterial.setColor3("uColor", rgb(palette.focusOrange));
    focusMaterial.setColor3("uHitColor", rgb(palette.focusOrange));
    focusMaterial.setColor3("uFocusColor", rgb(palette.focusOrange));
    redMaterial.setColor3("uColorCore", rgb(palette.redCore));
    redMaterial.setColor3("uColorHalo", rgb(palette.redHalo));
    redMaterial.setColor3("uLatestRing", rgb(palette.ring));
    pickMaterial.setColor3("uColor", rgb(palette.pick));
    pickMaterial.setColor3("uFocusColor", rgb(palette.pick));
  }

  // 点击选中的点显示为绿色（pickMarker 与着色器 focus 位置同步）；取消选中时隐藏
  function setPickMarker(index) {
    indexToWorld(index, tmpWorld);
    pickMarker.position.set(tmpWorld[0], tmpWorld[1], tmpWorld[2]);
    pickMaterial.setVector3("uFocusPos", pickMarker.position);
    pickMarker.setEnabled(true);
  }

  function clearPickMarker() {
    if (pickMarker.isEnabled()) pickMarker.setEnabled(false);
  }

  function applyRenderScale() {
    const eff = Math.max(0.4, manualScale * adaptiveScale);
    engine.setHardwareScalingLevel(1 / (dpr * eff));
    engine.resize();
  }

  function setPerformanceMode(on) {
    manualScale = on ? 0.62 : 1;
    orangeDensity = on ? 0.45 : 0.6;
    orangeMaterial.setFloat("uDensity", orangeDensity);
    slowTicks = 0;
    applyRenderScale();
  }

  function playIntro(onArrive) {
    camera.radius = HOME_RADIUS * INTRO_START_SCALE;
    startTween(Vector3.Zero(), HOME_RADIUS, INTRO_DURATION, onArrive);
  }

  function isFlying() {
    return tween !== null;
  }

  // ---------- 每帧更新 ----------

  scene.onBeforeRenderObservable.add(() => {
    const now = performance.now();
    const rh = engine.getRenderHeight();
    const pxScale = rh / (2 * Math.tan(camera.fov * 0.5));

    orangeMaterial.setFloat("uPxScale", pxScale);
    redMaterial.setFloat("uPxScale", pxScale);
    pickMaterial.setFloat("uPxScale", pxScale);
    focusMaterial.setFloat("uPxScale", pxScale);
    const tSec = now * 0.001;
    redMaterial.setFloat("uTime", tSec);
    orangeMaterial.setFloat("uTime", tSec);
    pickMaterial.setFloat("uTime", tSec);
    focusMaterial.setFloat("uTime", tSec);
    orangeMaterial.setVector3("uCamPos", camera.position);
    redMaterial.setVector3("uCamPos", camera.position);

    // 橘色点云 LOD：按视野中心到球面的距离稀疏抽样，使屏幕上的相邻点保持目标间距（远景点阵、拉近逐步加密）
    let lodDist = camera.radius;
    {
      const dx = camera.target.x - camera.position.x;
      const dy = camera.target.y - camera.position.y;
      const dz = camera.target.z - camera.position.z;
      const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dl > 1e-4) {
        const rx = dx / dl, ry = dy / dl, rz = dz / dl;
        const bx = camera.position.x, by = camera.position.y, bz = camera.position.z;
        const b = 2 * (bx * rx + by * ry + bz * rz);
        const c0 = bx * bx + by * by + bz * bz - SPHERE_RADIUS * SPHERE_RADIUS;
        const disc = b * b - 4 * c0;
        if (disc >= 0) {
          const sq = Math.sqrt(disc);
          const t1 = (-b - sq) / 2;
          const t2 = (-b + sq) / 2;
          const tHit = t1 > 0 ? t1 : t2;
          if (tHit > 1) lodDist = tHit;
        }
      }
    }
    const rawKeep = Math.pow((POINT_SPACING * pxScale) / (LOD_SPACING_PX * Math.max(lodDist, 1)), 2);
    const lodKeep = Math.min(LOD_MAX_KEEP, rawKeep);
    // 筛选命中点不按固定比例保留：按其占比放大保留率，使高亮子集也保持同样疏密的目标间距
    const hitKeep = Math.min(1, lodKeep / Math.max(filterFraction, 1e-6));
    orangeMaterial.setFloat("uKeep", lodKeep);
    orangeMaterial.setFloat("uHitKeep", Math.max(lodKeep, hitKeep));
    orangeMaterial.setFloat("uAlpha", palette.alpha);

    if (tween) {
      const k = Math.min(1, (now - tween.start) / tween.duration);
      const e = easeInOutCubic(k);
      Vector3.LerpToRef(tween.fromTarget, tween.toTarget, e, tweenTarget);
      camera.setTarget(tweenTarget, false, false, true);
      camera.radius = tween.fromRadius + (tween.toRadius - tween.fromRadius) * e;
      if (k >= 1) {
        const done = tween;
        tween = null;
        camera.setTarget(done.toTarget, false, false, true);
        camera.radius = done.toRadius;
        camera.attachControl(canvas, true);
        if (done.onArrive) done.onArrive();
      }
    }

    // 低帧率保护：连续几秒低于 24 FPS 时逐级降低渲染分辨率（叠加在性能模式之上）
    if (cloudReady && !tween && now - lastAdaptCheck >= 1000) {
      lastAdaptCheck = now;
      if (engine.getFps() < 24) slowTicks++;
      else slowTicks = Math.max(0, slowTicks - 1);
      if (slowTicks >= 3 && manualScale * adaptiveScale > 0.41) {
        adaptiveScale = Math.max(0.35, adaptiveScale * 0.8);
        applyRenderScale();
        slowTicks = 0;
      }
    }
  });

  // ---------- 世界坐标 → CSS 像素（用于 3D 跟随标签） ----------

  const projIn = new Vector3();
  const projOut = new Vector3();
  const projResult = { x: 0, y: 0, visible: false };

  function projectToCss(x, y, z) {
    const rw = engine.getRenderWidth() || 1;
    const rh = engine.getRenderHeight() || 1;
    projIn.set(x, y, z);
    Vector3.ProjectToRef(
      projIn,
      Matrix.IdentityReadOnly,
      scene.getTransformMatrix(),
      camera.viewport.toGlobal(rw, rh),
      projOut
    );
    const cw = canvas.clientWidth || 1;
    const ch = canvas.clientHeight || 1;
    projResult.x = (projOut.x / rw) * cw;
    projResult.y = (projOut.y / rh) * ch;
    projResult.visible =
      projOut.z >= 0 &&
      projOut.z <= 1 &&
      projResult.x >= -60 &&
      projResult.x <= cw + 60 &&
      projResult.y >= -60 &&
      projResult.y <= ch + 60;
    return projResult;
  }

  // ---------- 点选拾取：屏幕坐标 → 对应的红色点 / 橘色点组合索引 ----------

  const pickNear = new Vector3();
  const pickFar = new Vector3();

  function pickAt(cssX, cssY) {
    if (!cloudReady) return null;
    const cw = canvas.clientWidth || 1;
    const ch = canvas.clientHeight || 1;
    if (cssX < 0 || cssY < 0 || cssX > cw || cssY > ch) return null;
    const rw = engine.getRenderWidth() || 1;
    const rh = engine.getRenderHeight() || 1;
    const nx = (cssX / cw) * 2 - 1;
    const ny = 1 - (cssY / ch) * 2;
    const invVP = Matrix.Invert(scene.getTransformMatrix());
    Vector3.TransformCoordinatesFromFloatsToRef(nx, ny, 0, invVP, pickNear);
    Vector3.TransformCoordinatesFromFloatsToRef(nx, ny, 1, invVP, pickFar);

    const cam = camera.position;
    const tanHalf = Math.tan(camera.fov * 0.5);
    // 距离 d（世界单位）处 1 个世界单位对应的 CSS 像素数
    const cssPerUnit = (d) => (ch * 0.5) / (tanHalf * Math.max(d, 1e-3));

    // 1) 红色点（已开奖）画在最上层，优先匹配
    let bestRed = null;
    for (let i = 0; i < redPickList.length; i++) {
      const rp = redPickList[i];
      const p = projectToCss(rp.x, rp.y, rp.z);
      if (!p.visible) continue;
      const dx = p.x - cssX;
      const dy = p.y - cssY;
      const dpx = Math.sqrt(dx * dx + dy * dy);
      if (dpx > 48) continue;
      const dist = Math.sqrt(
        (rp.x - cam.x) ** 2 + (rp.y - cam.y) ** 2 + (rp.z - cam.z) ** 2
      );
      // 背面红点被朝向衰减隐藏，不参与拾取（最新一期始终显示，不受限制）；相机在球内时朝向相反
      const rpLen = Math.sqrt(rp.x * rp.x + rp.y * rp.y + rp.z * rp.z) || 1;
      let cosFacing =
        ((cam.x - rp.x) * rp.x + (cam.y - rp.y) * rp.y + (cam.z - rp.z) * rp.z) /
        (dist * rpLen);
      if (Math.sqrt(cam.x * cam.x + cam.y * cam.y + cam.z * cam.z) < SPHERE_RADIUS) {
        cosFacing = -cosFacing;
      }
      const isLatest =
        Math.abs(rp.x - latestPos.x) +
          Math.abs(rp.y - latestPos.y) +
          Math.abs(rp.z - latestPos.z) <
        1e-3;
      if (cosFacing < 0.03 && !isLatest) continue;
      const boost = Math.min(Math.log2(Math.max(rp.count, 1)), 2.6);
      const grow = 1 + 0.34 * boost;
      const sizePx = Math.min(Math.max(5.4 * cssPerUnit(dist) * grow, 4.2 * grow), 30 * grow);
      const thresh = Math.max(9, sizePx * 0.55 + 5);
      if (dpx <= thresh && (!bestRed || dpx < bestRed.dpx)) {
        bestRed = { idx: rp.idx, dpx };
      }
    }
    if (bestRed) return { kind: "red", idx: bestRed.idx };

    // 2) 橘色点：视线与球面求交得到球面方向，按 Fibonacci 球面公式定位索引，
    //    再在邻域索引窗口内按屏幕距离挑最近的点（与 LOD 渲染无关，始终落到球面上的对应格点）
    const dirX = pickFar.x - pickNear.x;
    const dirY = pickFar.y - pickNear.y;
    const dirZ = pickFar.z - pickNear.z;
    const dLen = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ);
    if (dLen < 1e-6) return null;
    const rx = dirX / dLen;
    const ry = dirY / dLen;
    const rz = dirZ / dLen;
    const camX = cam.x, camY = cam.y, camZ = cam.z;
    const b = 2 * (camX * rx + camY * ry + camZ * rz);
    const c0 = camX * camX + camY * camY + camZ * camZ - SPHERE_RADIUS * SPHERE_RADIUS;
    const disc = b * b - 4 * c0;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    const t1 = (-b - sq) / 2;
    const t2 = (-b + sq) / 2;
    // 相机在球外取近端交点（正面球面），相机在球内取远端交点
    const tHit = t1 > 0 ? t1 : t2;
    if (tHit <= 0) return null;
    const hx = camX + rx * tHit;
    const hy = camY + ry * tHit;
    const hz = camZ + rz * tHit;
    const hLen = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
    const uy = hy / hLen;
    const iBase = Math.round(((1 - uy) / 2) * TOTAL_COMBOS - 0.5);

    // 以球面交点的 y 反解出最近纬度的索引 iBase；最近格点与 iBase 的索引差
    // 可达数千（黄金角螺旋相邻圈之间），直接在 iBase 附近连续扫描一个窗口
    let best = null;
    const consider = (idx) => {
      if (idx < 0 || idx >= TOTAL_COMBOS) return;
      indexToWorld(idx, tmpWorld);
      const p = projectToCss(tmpWorld[0], tmpWorld[1], tmpWorld[2]);
      if (!p.visible) return;
      const dx = p.x - cssX;
      const dy = p.y - cssY;
      const dpx = Math.sqrt(dx * dx + dy * dy);
      const dist = Math.sqrt(
        (tmpWorld[0] - camX) ** 2 + (tmpWorld[1] - camY) ** 2 + (tmpWorld[2] - camZ) ** 2
      );
      const sizePx = Math.max(2, Math.min(64, 2 * orangeDensity * cssPerUnit(dist)));
      const thresh = Math.max(7, sizePx * 0.6 + 5);
      if (dpx > thresh) return;
      if (!best || dpx < best.dpx - 0.5 || (Math.abs(dpx - best.dpx) <= 0.5 && dist < best.dist)) {
        best = { idx, dpx, dist };
      }
    };
    consider(iBase);
    const RANGE = 9000;
    for (let d = -RANGE; d <= RANGE; d++) consider(iBase + d);
    return best ? { kind: "orange", idx: best.idx } : null;
  }

  // ---------- 尺寸与渲染循环 ----------

  let resizeQueued = false;
  function onResize() {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => {
      resizeQueued = false;
      engine.resize();
    });
  }
  window.addEventListener("resize", onResize);

  engine.runRenderLoop(() => {
    scene.render();
  });

  function dispose() {
    window.removeEventListener("resize", onResize);
    engine.stopRenderLoop();
    scene.dispose();
    engine.dispose();
  }

  return {
    engine,
    scene,
    camera,
    buildOrangeCloud,
    buildRedPoints,
    flyTo,
    resetView,
    playIntro,
    applyFilter,
    setPalette,
    setPerformanceMode,
    setPickMarker,
    clearPickMarker,
    isFlying,
    projectToCss,
    pickAt,
    getActiveMeshCount: () => {
      // 仅统计 128 个橘色点云块（不包含红色点云与聚焦标记）
      const list = scene.getActiveMeshes();
      const n = list.length;
      let count = 0;
      for (let i = 0; i < n; i++) {
        const m = list.data[i];
        if (m && m.name && m.name.indexOf("combos-") === 0) count++;
      }
      return count;
    },
    getFps: () => engine.getFps(),
    getRedPointCount: () => redPointCount,
    dispose,
  };
}
