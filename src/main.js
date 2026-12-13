// 主循环与事件绑定
let sim = null;
let renderer = null;
let dial = null;
let running = false;
let fpsFrames = 0, fpsTime = 0;

const runtime = { windSpeed: 5, windDirDeg: 0 };

async function init() {
  const rules = await loadRules();

  const canvas = document.getElementById("view");
  const cs = rules.cell.size;
  canvas.width = rules.grid.width * cs;
  canvas.height = rules.grid.height * cs;
  renderer = new FireRenderer(canvas, cs);
  renderer.buildPalettes(FIRE_STYLES.classic.fire, [64, 145, 60]);

  sim = new FireSimulation(rules, (Math.random() * 0xFFFFFFFF) >>> 0, "grass");
  renderer.render(sim);

  // 圆形仪表盘：拖点控制风速风向
  const speedInput = document.getElementById("windSpeedInput");
  const dirInput = document.getElementById("windDirInput");

  dial = new WindDial(document.getElementById("windDial"), rules.wind.maxSpeed, (speed, deg) => {
    runtime.windSpeed = speed;
    runtime.windDirDeg = deg;
    speedInput.value = Math.round(speed);
    dirInput.value = Math.round(deg);
    syncLabels();
  });

  // 文本输入框同步回仪表盘
  speedInput.addEventListener("change", () => {
    const v = Math.min(rules.wind.maxSpeed, Math.max(0, Number(speedInput.value) || 0));
    speedInput.value = v;
    runtime.windSpeed = v;
    dial.set(v, runtime.windDirDeg);
    syncLabels();
  });
  dirInput.addEventListener("change", () => {
    let d = Number(dirInput.value) || 0;
    d = ((Math.round(d) % 360) + 360) % 360;
    dirInput.value = d;
    runtime.windDirDeg = d;
    dial.set(runtime.windSpeed, d);
    syncLabels();
  });
  speedInput.value = runtime.windSpeed;
  dirInput.value = runtime.windDirDeg;

  // 配色切换
  const styleSelect = document.getElementById("fireStyle");
  for (const key of Object.keys(FIRE_STYLES)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = FIRE_STYLES[key].name;
    styleSelect.appendChild(opt);
  }
  styleSelect.addEventListener("change", () => {
    const style = FIRE_STYLES[styleSelect.value] || FIRE_STYLES.classic;
    renderer.buildPalettes(style.fire, [64, 145, 60]);
    renderer.render(sim);
  });

  canvas.addEventListener("pointerdown", (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) / cs);
    const y = Math.floor((e.clientY - rect.top) / cs);
    if (sim.ignite(x, y)) running = true;
  });

  document.getElementById("resetBtn").addEventListener("click", () => {
    sim.reset((Math.random() * 0xFFFFFFFF) >>> 0, "grass");
    running = false;
    renderer.render(sim);
  });

  const stepMs = 1000 / rules.sim.ticksPerSecond;
  let acc = 0, last = performance.now();

  function frame(now) {
    const dt = Math.min(100, now - last);
    last = now;

    if (running) {
      acc += dt;
      while (acc >= stepMs) {
        acc -= stepMs;
        const stats = sim.step(runtime);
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
    "风速 " + Math.round(runtime.windSpeed) + " / 风向 " + Math.round(runtime.windDirDeg) + "°";
}

init();
