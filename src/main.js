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

// 工具状态
const tool = {
  mode: "ignite",
  brushType: 0,   // 燃料编号或 "ash" / "ashAir"
  size: 3
};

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

  dial = new WindDial(document.getElementById("windDial"), rules.wind.maxSpeed, (speed, deg) => {
    mainRuntime.windSpeed = speed;
    mainRuntime.windDirDeg = deg;
    speedInput.value = Math.round(speed);
    dirInput.value = Math.round(deg);
    syncLabels();
  });

  speedInput.addEventListener("change", () => {
    const v = Math.min(rules.wind.maxSpeed, Math.max(0, Number(speedInput.value) || 0));
    speedInput.value = v;
    mainRuntime.windSpeed = v;
    dial.set(v, mainRuntime.windDirDeg);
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

  // ---- 开关 ----
  document.getElementById("showWind").addEventListener("change", e => {
    renderer.showWind = e.target.checked;
  });
  document.getElementById("showTemp").addEventListener("change", e => {
    renderer.showTemp = e.target.checked;
  });
  document.getElementById("showDial").addEventListener("change", e => {
    document.getElementById("windControls").style.display = e.target.checked ? "" : "none";
  });
  document.getElementById("showRandomGust").addEventListener("change", e => {
    sim.enableRandomGust = e.target.checked;
  });

  // ---- 工具栏 ----
  document.querySelectorAll("[data-tool]").forEach(btn => {
    btn.addEventListener("click", () => {
      tool.mode = btn.dataset.tool;
      document.querySelectorAll("[data-tool]").forEach(b => b.classList.toggle("active", b === btn));
    });
  });
  document.querySelector('[data-tool="ignite"]').classList.add("active");

  const brushType = document.getElementById("brushType");
  sim.typeKeys.forEach((key, idx) => {
    const opt = document.createElement("option");
    opt.value = idx;
    opt.textContent = sim.typeDefs[idx].name;
    brushType.appendChild(opt);
  });
  // 灰烬作为可绘制材料加入选择框（含空播两种方式）
  const ashOpt = document.createElement("option");
  ashOpt.value = "ash";
  ashOpt.textContent = "灰烬（地面）";
  brushType.appendChild(ashOpt);
  const ashAirOpt = document.createElement("option");
  ashAirOpt.value = "ashAir";
  ashAirOpt.textContent = "灰烬（空中播撒）";
  brushType.appendChild(ashAirOpt);
  brushType.addEventListener("change", () => {
    tool.brushType = brushType.value === "ash" || brushType.value === "ashAir"
      ? brushType.value : Number(brushType.value);
  });

  const brushSize = document.getElementById("brushSize");
  brushSize.addEventListener("input", () => {
    tool.size = Number(brushSize.value);
    document.getElementById("brushSizeLabel").textContent = tool.size;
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
  document.getElementById("resetBtn").addEventListener("click", () => {
    sim.reset((Math.random() * 0xFFFFFFFF) >>> 0);
    running = false;
    renderer.render(sim);
  });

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
    if (tool.mode === "ignite") {
      if (sim.ignite(x, y)) running = true;
    } else if (tool.mode === "brush") {
      sim.brush(x, y, tool.size, tool.brushType);
    } else if (tool.mode === "erase") {
      sim.erase(x, y, tool.size);
    } else if (tool.mode === "extinguish") {
      sim.extinguish(x, y, tool.size);
    }
  };

  canvas.addEventListener("pointerdown", (e) => {
    painting = true;
    canvas.setPointerCapture(e.pointerId);
    applyTool(e);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (painting && tool.mode !== "ignite") applyTool(e);
  });
  canvas.addEventListener("pointerup", () => { painting = false; });

  // ---- 主循环 ----
  let acc = 0, last = performance.now();

  function frame(now) {
    const dt = Math.min(100, now - last) / 1000;
    last = now;

    if (running) {
      acc += dt;
      const step = 1 / rules.sim.ticksPerSecond;
      while (acc >= step) {
        acc -= step;
        const stats = sim.step(step, mainRuntime);
        if (stats.idle) { running = false; break; }
      }
    }
    renderer.render(sim);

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
