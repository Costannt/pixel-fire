// 渲染层专项：各燃料类型绘制不抛错
const fs = require('fs'), vm = require('vm');
const domStub = { getContext: () => ({ imageSmoothingEnabled: false }), width: 800, height: 800 };
const ctx = vm.createContext({ console, document: { getElementById: () => domStub } });
['src/params.js', 'src/fire-styles.js', 'src/particles.js', 'src/simulation.js', 'src/renderer.js'].forEach(f =>
  vm.runInContext(fs.readFileSync(__dirname + '/../' + f, 'utf8'), ctx));
vm.runInContext(`
  const rules = DEFAULT_RULES;
  const sim = new FireSimulation(rules, 12345);
  const renderer = new FireRenderer({ getContext: () => ({
    imageSmoothingEnabled: false,
    fillStyle: null,
    fillRect: (x, y, w, h) => {
      if (typeof fillStyleCheck === 'function') fillStyleCheck();
    }
  })}, 4);
  renderer.buildFuelPalettes(FUEL_COLORS);
  // 画布上放满全部 6 种燃料各一行，渲染不得抛错
  for (let t = 0; t < sim.typeKeys.length; t++) sim.brush(10, 10 + t * 5, 2, t);
  renderer.render(sim);
  // 水场与蒸汽/雨粒子也应正常渲染
  sim.paintWater(30, 30, 4, "circle");
  sim.particles.spawn({ x: 100, y: 100, vx: 0, vy: -10, grav: -26, drag: 0.5, windK: 1.5, life: 4, maxLife: 4, kind: "steam", size: 3, phase: "steam" });
  sim.particles.spawn({ x: 120, y: 120, vx: 0, vy: 10, grav: 70, drag: 0.5, windK: 1.5, life: 2, maxLife: 2, kind: "rain", size: 2 });
  renderer.render(sim);
  const counts = {};
  for (let i = 0; i < sim.fuelType.length; i++) {
    if (sim.cells[i] === 0) counts[sim.fuelType[i]] = (counts[sim.fuelType[i]] || 0) + 1;
  }
  console.log('各燃料格数:', JSON.stringify(counts));
  if (Object.keys(counts).length !== sim.typeKeys.length) throw new Error('笔刷未覆盖全部燃料类型');
  console.log('PASS: 全部燃料类型渲染正常');
`, ctx);
