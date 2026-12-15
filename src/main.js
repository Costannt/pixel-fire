// 主循环、事件绑定与工具系统
let sim = null;
let renderer = null;
let dial = null;
let running = false;
let fpsFrames = 0, fpsTime = 0;

// 运行时参数
let mainRuntime = {
  windSpeed: 5, windDirDeg: 0,
  fireWindScale: 1  // 火风强度倍率
};

// 物品注册表：工具栏槽位由它生成。common=true 的放外面（常用），
// 其余收进「更多物品」。fuelName 对应 rules.fuelTypes 的键，用来涂对应燃料。
const ITEMS = [
  { key: "ignite", label: "点火", common: true },
  { key: "grass", label: "草地", common: true, fuelName: "grass" },
  { key: "water", label: "水", common: true },
  { key: "erase", label: "橡皮擦", common: true },
  { key: "extinguish", label: "灭火器", common: true },
  { key: "shrub", label: "灌木", fuelName: "shrub" },
  { key: "forest", label: "林地", fuelName: "forest" },
  { key: "explosive", label: "小型炸药", fuelName: "explosive" },
  { key: "tnt", label: "重型炸药", fuelName: "tnt" },
  { key: "fireworks", label: "烟花", fuelName: "fireworks" },
  { key: "ash", label: "灰烬" },
  { key: "ashAir", label: "空播灰烬" },
  { key: "fan", label: "风扇" }
];

// 工具状态
const tool = {
  mode: "ignite",
  brushShape: "circle", // 笔刷形状：circle/square/diamond/triangle/invTriangle/cross/star/ring
  size: 3
};

// 风扇状态：范围跟随光标，形状与半径沿用当前笔刷
const fan = {
  on: false,
  cx: 0, cy: 0,
  speed: 8,
  mode: "out"
};

// 交给模拟器的风扇规格（复用对象，避免每帧产生垃圾）
const fanSpec = { cx: 0, cy: 0, r: 3, shape: "circle", speed: 8, mode: "out" };

async function init() {
  const rules = await loadRules();

  const canvas = document.getElementById("view");
  const cs = rules.cell.size;
  canvas.width = rules.grid.width * cs;
  canvas.height = rules.grid.height * cs;
  renderer = new FireRenderer(canvas, cs);
  renderer.buildFuelPalettes(FUEL_COLORS);
  renderer.setFireStyle(FIRE_STYLES.classic.fire);

  sim = new FireSimulation(rules, (Math.random() * 0xFFFFFFFF) >>> 0);
  renderer.render(sim);

  // ---- 风控制 ----
  const speedInput = document.getElementById("windSpeedInput");
  const dirInput = document.getElementById("windDirInput");
  // 仪表盘满杆 = maxSpeed，输入框可超配至 maxSpeedOverride
  const speedCap = rules.wind.maxSpeedOverride || rules.wind.maxSpeed;

  dial = new WindDial(document.getElementById("windDial"), rules.wind.maxSpeed, (speed, deg) => {
    mainRuntime.windSpeed = speed;
    mainRuntime.windDirDeg = deg;
    speedInput.value = Math.round(speed);
    dirInput.value = Math.round(deg);
    syncLabels();
  });

  speedInput.addEventListener("change", () => {
    const v = Math.min(speedCap, Math.max(0, Number(speedInput.value) || 0));
    speedInput.value = v;
    mainRuntime.windSpeed = v;
    // 超出仪表盘满杆时控制点钉在边缘
    dial.set(Math.min(v, rules.wind.maxSpeed), mainRuntime.windDirDeg);
    syncLabels();
  });
  dirInput.addEventListener("change", () => {
    let d = Number(dirInput.value) || 0;
    d = ((Math.round(d) % 360) + 360) % 360;
    dirInput.value = d;
    mainRuntime.windDirDeg = d;
    dial.set(mainRuntime.windSpeed, d);
    syncLabels();
  });
  speedInput.value = mainRuntime.windSpeed;
  dirInput.value = mainRuntime.windDirDeg;

  // ---- 火风强度 ----
  const fireWindScale = document.getElementById("fireWindScale");
  fireWindScale.addEventListener("input", () => {
    mainRuntime.fireWindScale = Number(fireWindScale.value);
    document.getElementById("fireWindLabel").textContent = mainRuntime.fireWindScale;
  });

  // ---- 随机气流强度 ----
  const gustScale = document.getElementById("gustScale");
  gustScale.addEventListener("input", () => {
    mainRuntime.gustScale = Number(gustScale.value);
    document.getElementById("gustScaleLabel").textContent = mainRuntime.gustScale;
  });
  mainRuntime.gustScale = 1;

  // ---- 温度显示粒度：滑块与整数输入双向同步 ----
  const tempGran = document.getElementById("tempGran");
  const tempGranInput = document.getElementById("tempGranInput");
  const setTempGran = (v) => {
    const g = Math.min(16, Math.max(1, Math.round(Number(v) || 4)));
    tempGran.value = g;
    tempGranInput.value = g;
    // 真正改温度求解的块大小（格/块）；渲染按 1 格逐格画，颜色随求解粒度成小方块
    sim.tempBlock = g;
    renderer.tempGranularity = 1;
  };
  tempGran.addEventListener("input", () => setTempGran(tempGran.value));
  tempGranInput.addEventListener("change", () => setTempGran(tempGranInput.value));
  setTempGran((rules.temp && rules.temp.blockCells) || 4);

  // ---- 吹灰阈值：滑块与输入双向同步，直接改运行中的规则 ----
  const ashBlow = document.getElementById("ashBlow");
  const ashBlowInput = document.getElementById("ashBlowInput");
  const setAshBlow = (v) => {
    const a = Math.min(30, Math.max(0, Number(v) || 0));
    ashBlow.value = a;
    ashBlowInput.value = a;
    sim.rules.wind.ashBlow = a;
  };
  ashBlow.addEventListener("input", () => setAshBlow(ashBlow.value));
  ashBlowInput.addEventListener("change", () => setAshBlow(ashBlowInput.value));
  setAshBlow(rules.wind.ashBlow);

  // ---- 开关 ----
  // 关仪表盘前的基础风，重开时恢复（声明须在 windFuncFn 之前以便闭包共用）
  let dialSavedSpeed = mainRuntime.windSpeed;
  let dialSavedDir = mainRuntime.windDirDeg;

  // ---- 风向函数编辑器 ----
  // 用户输入 f(t) 表达式（t 为秒），编译后风向 = f(模拟时间) mod 360
  // 白名单函数：sin cos tan abs sqrt exp log pow floor ceil round min max
  let windFuncFn = null;
  const windFuncInput = document.getElementById("windFunc");
  const windFuncHint = document.getElementById("windFuncHint");
  document.getElementById("windFuncApply").addEventListener("click", () => {
    const expr = windFuncInput.value.trim();
    if (!expr) { windFuncFn = null; windFuncHint.textContent = "已清除，恢复手动风向"; return; }
    // 只允许白名单标识符和数字/运算符，防注入
    if (!/^[0-9+\-*/(),.\s tTFREE_FUNCS]*$/.test(expr.replace(/[a-z]+/g, m => {
      return ["sin","cos","tan","abs","sqrt","exp","log","pow","floor","ceil","round","min","max","t"].includes(m) ? m : "@" + m;
    })) || expr.includes("@")) {
      windFuncHint.textContent = "含不支持的表达式";
      return;
    }
    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function("t", "with (Math) { return (" + expr + "); }");
      const test = fn(0);
      if (typeof test !== "number" || !isFinite(test)) throw new Error("bad");
      windFuncFn = fn;
      windFuncHint.textContent = "已应用: dir = " + expr;
    } catch (e) {
      windFuncHint.textContent = "表达式错误: " + e.message;
    }
  });

  // ---- 开关 ----
  document.getElementById("showWind").addEventListener("change", e => {
    renderer.showWind = e.target.checked;
  });
  document.getElementById("showTemp").addEventListener("change", e => {
    renderer.showTemp = e.target.checked;
  });
  document.getElementById("showDial").addEventListener("change", e => {
    const on = e.target.checked;
    document.getElementById("windControls").style.display = on ? "" : "none";
    // 仪表盘关闭时归零基础风（保留火风/爆炸气流/随机气流），重开时恢复原值
    if (!on) {
      dialSavedSpeed = mainRuntime.windSpeed;
      dialSavedDir = mainRuntime.windDirDeg;
      mainRuntime.windSpeed = 0;
      speedInput.value = 0;
      if (windFuncFn) { windFuncFn = null; windFuncInput.value = ""; windFuncHint.textContent = "仪表盘已关闭，风向函数已清除"; }
    } else {
      mainRuntime.windSpeed = dialSavedSpeed;
      mainRuntime.windDirDeg = dialSavedDir;
      speedInput.value = Math.round(mainRuntime.windSpeed);
      dirInput.value = Math.round(mainRuntime.windDirDeg);
      dial.set(mainRuntime.windSpeed, mainRuntime.windDirDeg);
    }
    syncLabels();
  });
  document.getElementById("showRandomGust").addEventListener("change", e => {
    sim.enableRandomGust = e.target.checked;
  });

  // ---- 物品栏（常用在外，其余收进「更多物品」，每个槽位一张贴图）----
  const itemBarCommon = document.getElementById("itemBarCommon");
  const itemBarMore = document.getElementById("itemBarMore");
  const moreToggle = document.getElementById("moreToggle");
  const fanControls = document.getElementById("fanControls");
  const ghost = document.getElementById("cursorGhost");
  const ghostCanvas = document.getElementById("cursorGhostCanvas");
  const ghostCtx = ghostCanvas.getContext("2d");
  const itemButtons = {};

  // 把燃料名映射到类型编号（rules.fuelTypes 顺序）
  ITEMS.forEach(it => {
    if (it.fuelName) {
      const idx = sim.typeKeys.indexOf(it.fuelName);
      it.typeIndex = idx >= 0 ? idx : 0;
    }
  });

  function makeSlot(def) {
    const btn = document.createElement("button");
    btn.className = "itemSlot";
    btn.dataset.item = def.key;
    btn.title = def.label;
    const cv = document.createElement("canvas");
    cv.width = 26;
    cv.height = 26;
    paintIcon(cv.getContext("2d"), def.key, 26);
    const span = document.createElement("span");
    span.textContent = def.label;
    btn.appendChild(cv);
    btn.appendChild(span);
    btn.addEventListener("click", () => selectItem(def.key));
    itemButtons[def.key] = btn;
    return btn;
  }
  ITEMS.forEach(def => {
    (def.common ? itemBarCommon : itemBarMore).appendChild(makeSlot(def));
  });

  function selectItem(key) {
    tool.mode = key;
    if (key !== "fan") fan.on = false;
    fanControls.style.display = key === "fan" ? "" : "none";
    Object.keys(itemButtons).forEach(k => itemButtons[k].classList.toggle("active", k === key));
    // 光标贴着当前物品的贴图
    paintCursorIcon(ghostCtx, key, ghostCanvas.width);
  }
  selectItem("ignite");

  moreToggle.addEventListener("click", () => {
    const open = itemBarMore.style.display === "none";
    itemBarMore.style.display = open ? "" : "none";
    moreToggle.textContent = open ? "更多物品 ▴" : "更多物品 ▾";
  });

  // ---- 风扇参数 ----
  const fanSpeed = document.getElementById("fanSpeed");
  fanSpeed.addEventListener("input", () => {
    fan.speed = Number(fanSpeed.value);
    document.getElementById("fanSpeedLabel").textContent = fan.speed;
  });
  fan.speed = Number(fanSpeed.value);
  const fanMode = document.getElementById("fanMode");
  fan.mode = fanMode.value;
  fanMode.addEventListener("change", () => { fan.mode = fanMode.value; });

  const brushSize = document.getElementById("brushSize");
  brushSize.addEventListener("input", () => {
    tool.size = Number(brushSize.value);
    document.getElementById("brushSizeLabel").textContent = tool.size;
  });

  // 笔刷形状
  const brushShape = document.getElementById("brushShape");
  brushShape.addEventListener("change", () => {
    tool.brushShape = brushShape.value;
  });

  // ---- 预制状态 ----
  document.getElementById("fillBtn").addEventListener("click", () => {
    sim.fillAll(0);
    running = false;
    renderer.render(sim);
  });
  document.getElementById("clearBtn").addEventListener("click", () => {
    sim.clearAll();
    running = false;
    renderer.render(sim);
  });
  // ---- 地图选择与随机生成 ----
  const mapSelect = document.getElementById("mapSelect");
  const genMapBtn = document.getElementById("genMapBtn");
  const randomMapBtn = document.getElementById("randomMapBtn");
  const applyMap = (key) => {
    if (typeof generateMapData !== "function") return;
    const data = generateMapData(key, sim.width, sim.height);
    sim.loadMap(data);
    running = false;
    renderer.render(sim);
  };
  for (const key of Object.keys(MAPS)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = MAPS[key].name;
    mapSelect.appendChild(opt);
  }
  mapSelect.value = "world";
  genMapBtn.addEventListener("click", () => applyMap(mapSelect.value));
  randomMapBtn.addEventListener("click", () => {
    const keys = Object.keys(MAPS);
    const r = keys[(Math.random() * keys.length) | 0];
    mapSelect.value = r;
    applyMap(r);
  });
  // 默认载入世界地图，省得刚打开是一片空
  applyMap("world");

  // ---- 配色 ----
  const styleSelect = document.getElementById("fireStyle");
  for (const key of Object.keys(FIRE_STYLES)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = FIRE_STYLES[key].name;
    styleSelect.appendChild(opt);
  }
  styleSelect.addEventListener("change", () => {
    renderer.setFireStyle((FIRE_STYLES[styleSelect.value] || FIRE_STYLES.classic).fire);
    renderer.render(sim);
  });

  // ---- 画布交互 ----
  let painting = false;
  const applyTool = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) / cs);
    const y = Math.floor((e.clientY - rect.top) / cs);
    const mode = tool.mode;
    if (mode === "ignite") {
      if (sim.ignite(x, y)) running = true;
    } else if (mode === "erase") {
      sim.erase(x, y, tool.size, tool.brushShape);
    } else if (mode === "extinguish") {
      sim.extinguish(x, y, tool.size, tool.brushShape);
    } else if (mode === "water") {
      sim.paintWater(x, y, tool.size, tool.brushShape);
    } else if (mode === "ash") {
      sim.paintAsh(x, y, tool.size, tool.brushShape);
    } else if (mode === "ashAir") {
      sim.sprinkleAsh(x, y, tool.size, Math.max(2, tool.size * 2), tool.brushShape);
    } else if (mode === "fan") {
      // 风扇不落笔，只在主循环里把位置交给模拟器
    } else {
      // 其余带 fuelName 的物品都是涂对应燃料
      const def = ITEMS.find(it => it.key === mode);
      if (def && def.typeIndex !== undefined) {
        sim.brush(x, y, tool.size, def.typeIndex, tool.brushShape);
      }
    }
  };

  // 光标贴图跟随鼠标
  const moveGhost = (e) => {
    ghost.style.left = e.clientX + "px";
    ghost.style.top = e.clientY + "px";
  };

  // 记录光标所在的格坐标，风扇范围跟着它走
  const trackCursor = (e) => {
    const rect = canvas.getBoundingClientRect();
    fan.cx = Math.floor((e.clientX - rect.left) / cs);
    fan.cy = Math.floor((e.clientY - rect.top) / cs);
    if (tool.mode === "fan") fan.on = true;
    moveGhost(e);
  };

  canvas.addEventListener("pointerenter", (e) => { ghost.style.display = "block"; moveGhost(e); });
  canvas.addEventListener("pointerdown", (e) => {
    painting = true;
    canvas.setPointerCapture(e.pointerId);
    trackCursor(e);
    applyTool(e);
  });
  canvas.addEventListener("pointermove", (e) => {
    trackCursor(e);
    if (painting && tool.mode !== "ignite" && tool.mode !== "fan") applyTool(e);
  });
  canvas.addEventListener("pointerup", () => { painting = false; });
  canvas.addEventListener("pointerleave", () => { fan.on = false; ghost.style.display = "none"; });

  // ---- 主循环 ----
  // 无条件步进：无火时温度冷却、灰烬飘动、随机气流仍持续演化
  let acc = 0, last = performance.now();

  function frame(now) {
    const dt = Math.min(100, now - last) / 1000;
    last = now;

    // 风向函数生效时按模拟时间驱动风向，并同步 UI
    if (windFuncFn) {
      const d = windFuncFn(sim.time);
      if (typeof d === "number" && isFinite(d)) {
        mainRuntime.windDirDeg = ((d % 360) + 360) % 360;
        dirInput.value = Math.round(mainRuntime.windDirDeg);
        dial.set(mainRuntime.windSpeed, mainRuntime.windDirDeg);
      }
    }

    // 风扇：步进前把规格交给模拟器（作为流体场的动量源），
    // 渲染时再在画布上补一圈虚线范围
    if (tool.mode === "fan" && fan.on && fan.speed > 0 && tool.size > 0) {
      fanSpec.cx = fan.cx;
      fanSpec.cy = fan.cy;
      fanSpec.r = tool.size;
      fanSpec.shape = tool.brushShape;
      fanSpec.speed = fan.speed;
      fanSpec.mode = fan.mode;
      sim.fan = fanSpec;
    } else {
      sim.fan = null;
    }

    acc += dt;
    const step = 1 / rules.sim.ticksPerSecond;
    while (acc >= step) {
      acc -= step;
      sim.step(step, mainRuntime);
    }
    renderer.render(sim);
    if (sim.fan) renderer.renderFan(sim.fan);

    fpsFrames++; fpsTime += dt;
    if (fpsTime >= 500) {
      document.getElementById("fps").textContent = "FPS " + Math.round(fpsFrames * 1000 / fpsTime);
      fpsFrames = 0; fpsTime = 0;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  syncLabels();
}

function syncLabels() {
  document.getElementById("windLabel").textContent =
    "风速 " + Math.round(mainRuntime.windSpeed) + " / 风向 " + Math.round(mainRuntime.windDirDeg) + "°";
}

init();
