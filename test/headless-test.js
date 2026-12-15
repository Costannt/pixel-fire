// 无头验证脚本
const fs = require('fs');
const vm = require('vm');
const ctx = vm.createContext({ console });
['src/params.js', 'src/fire-styles.js', 'src/maps.js', 'src/particles.js', 'src/simulation.js', 'src/renderer.js']
  .forEach(f => vm.runInContext(fs.readFileSync(__dirname + '/../' + f, 'utf8'), ctx));
vm.runInContext(`
  const rules = DEFAULT_RULES;
  const sim = new FireSimulation(rules, 12345);
  const p = { windSpeed: 0, windDirDeg: 0, fireWindScale: 1 };
  const dt = 1 / rules.sim.ticksPerSecond;

  // 1. 草地火情蔓延
  sim.fillAll(0);
  sim.ignite(100, 100);
  let ticks = 0, s;
  do { s = sim.step(dt, p); ticks++; if (ticks > 10000) throw new Error('草地未终止'); }
  while (!s.idle);
  console.log('草地: ticks=' + ticks, 'ash=' + s.ash + '/40000');
  if (s.ash < 36000) throw new Error('蔓延覆盖率异常低');

  // 2. 温度扩散：形状由传播模型决定（等温线应平滑，单调递减远离热源）
  // 慢扩散下温度锋面逐步推进，火缘与远端保持稳定梯度
  const simT = new FireSimulation(rules, 12345);
  simT.fillAll(0);
  simT.ignite(100, 100);
  for (let k = 0; k < 40; k++) simT.step(dt, p);
  const near = simT.temp[100 * 200 + 116];
  const far = simT.temp[100 * 200 + 196];
  // 单调性：沿 y=100 从火心向右，温度应大体递减（允许小波动）
  let violations = 0;
  let prev = simT.temp[100 * 200 + 100];
  for (let x = 104; x < 200; x += 4) {
    const t = simT.temp[100 * 200 + x];
    if (t > prev + 0.02) violations++;
    prev = Math.max(prev, t);
  }
  console.log('温度梯度: 火缘=' + near.toFixed(4), '远端=' + far.toFixed(4),
    '比值=' + (near / far).toFixed(1), '单调性违例=' + violations);
  if (near / far < 2) throw new Error('温度梯度未形成');
  if (violations > 3) throw new Error('温度场有非扩散伪影');

  // 3. 火风强度缩放（温度场需先收敛，多跑一些步；采样火场边缘坡面）
  const sim2 = new FireSimulation(rules, 555);
  sim2.fillAll(0);
  sim2.ignite(100, 100);
  for (let k = 0; k < 40; k++) sim2.step(dt, { windSpeed: 0, windDirDeg: 0, fireWindScale: 5 });
  const w5 = sim2.windAt(100 * 4, 70 * 4);
  const mag5 = Math.hypot(w5[0], w5[1]);
  const sim3 = new FireSimulation(rules, 555);
  sim3.fillAll(0);
  sim3.ignite(100, 100);
  for (let k = 0; k < 40; k++) sim3.step(dt, { windSpeed: 0, windDirDeg: 0, fireWindScale: 0 });
  const w0 = sim3.windAt(100 * 4, 70 * 4);
  const mag0 = Math.hypot(w0[0], w0[1]);
  console.log('火风: 强度5=' + mag5.toFixed(2), '强度0=' + mag0.toFixed(2));
  if (mag5 <= mag0) throw new Error('火风缩放无效');

  // 4. 重型炸药连锁
  // 覆盖判定看真实格数：s.ash 只是当步转化数，
  // 爆风会把灰烬卷走成空地，所以"已烧过"= 灰烬 + 空地
  sim.fillAll(4);
  sim.ignite(100, 100);
  ticks = 0;
  do { s = sim.step(dt, p); ticks++; if (ticks > 3000) throw new Error('炸药未终止'); }
  while (!s.idle);
  {
    let ashCells = 0, emptyCells = 0;
    for (let i = 0; i < sim.cells.length; i++) {
      if (sim.cells[i] === 3) ashCells++;
      else if (sim.cells[i] === 4) emptyCells++;
    }
    console.log('炸药: ticks=' + ticks, '灰烬格=' + ashCells, '已烧过=' + (ashCells + emptyCells) + '/40000');
    if (ashCells + emptyCells < 36000) throw new Error('连锁未覆盖');
  }

  // 5. 强风吹灰烬 + 落地定居（测试关闭随机气流避免涡旋把灰烬吹回来）
  sim.fillAll(0);
  sim.enableRandomGust = false;
  sim.ignite(100, 100);
  const strong = { windSpeed: 10, windDirDeg: 90, fireWindScale: 1 };
  ticks = 0;
  do { s = sim.step(dt, strong); ticks++; if (ticks > 6000) throw new Error('烧尽未终止'); }
  while (!s.idle);
  let ash0 = s.ash;
  for (let k = 0; k < 300 && s.ash > 0; k++) s = sim.step(dt, strong);
  console.log('吹灰: 初始=' + ash0, '300步后=' + s.ash);
  // 全量遍历灰烬格卷起，强风 300 步后应大幅减少（吹出画布或迁移）
  if (s.ash > ash0 * 0.5) throw new Error('灰烬未被卷起');

  // 6. 灰烬笔刷与覆盖绘制（brush 统一入口）
  sim.fillAll(0);
  sim.brush(50, 50, 5, "ash");
  if (sim.cells[50 * 200 + 50] !== 3) throw new Error('灰烬笔刷失败');
  sim.brush(50, 50, 5, 1); // 燃料覆盖灰烬
  if (sim.cells[50 * 200 + 50] !== 0 || sim.fuelType[50 * 200 + 50] !== 1) throw new Error('覆盖绘制失败');
  console.log('笔刷覆盖: PASS');

  // 7. 空播灰烬粒子生成
  const before = sim.particles.list.length;
  sim.brush(100, 50, 4, "ashAir");
  if (sim.particles.list.length !== before + 8) throw new Error('空播未生成粒子');
  // 推进让粒子下落
  for (let k = 0; k < 200; k++) sim.step(dt, p);
  console.log('空播: PASS (粒子已下落)');

  // 8. 随机气流：开启后风场连续（相邻采样点风速差有界），且量级合理
  sim.enableRandomGust = true;
  for (let k = 0; k < 10; k++) sim.step(dt, p);
  const s1 = sim.windAt(100 * 4, 100 * 4);
  const s2 = sim.windAt(104 * 4, 100 * 4); // 相邻采样点（4 格 = 16px）
  const s3 = sim.windAt(200 * 4, 200 * 4);
  const mag1 = Math.hypot(s1[0], s1[1]);
  const mag2 = Math.hypot(s2[0], s2[1]);
  const mag3 = Math.hypot(s3[0], s3[1]);
  console.log('随机气流: 中心=' + mag1.toFixed(2), '邻点=' + mag2.toFixed(2), '角上=' + mag3.toFixed(2));
  if (mag1 < 0.5) throw new Error('随机气流未生效');
  // 连续性：相邻 4 格的风速差不大于总量级的一半（光滑场）
  if (Math.abs(mag1 - mag2) > Math.max(mag1, mag2) * 0.5 + 1) throw new Error('随机气流不连续');
  sim.enableRandomGust = false;
  for (let k = 0; k < 3; k++) sim.step(dt, p);
  const sOff = sim.windAt(100 * 4, 100 * 4);
  if (Math.hypot(sOff[0], sOff[1]) > 1) throw new Error('随机气流关闭失败');

  // 9. 烟花：每颗烟花都应产生图案粒子（清空后单颗验证）
  sim.clearAll();
  sim.particles.list.length = 0;
  sim.brush(100, 100, 0, 5);
  sim.ignite(100, 100);
  for (let k = 0; k < 8; k++) sim.step(dt, p);
  const fwPeak = sim.particles.list.filter(x => x.kind === "firework").length;
  console.log('烟花: 图案粒子峰值=' + fwPeak);
  if (fwPeak < 40) throw new Error('烟花图案粒子不足');

  // 密集烟花：池满时每颗仍应有抽样图案而非归零
  sim.clearAll();
  sim.particles.list.length = 0;
  sim.brushTypeTmp = null;
  for (let k = 0; k < 40; k++) sim.brush(20 + k * 4, 20, 0, 5);
  for (let k = 0; k < 40; k++) sim.ignite(20 + k * 4, 20);
  let fwSeen = 0;
  for (let k = 0; k < 30; k++) {
    sim.step(dt, p);
    fwSeen = Math.max(fwSeen, sim.particles.list.filter(x => x.kind === "firework").length);
  }
  console.log('密集烟花: 30 步内烟花粒子峰值=' + fwSeen);
  if (fwSeen < 20) throw new Error('密集烟花图案被吞');

  // 10. 笔刷形状：各形状面积合理且互不相同，且都内切于半径
  {
    const R = 6;
    const shapes = ["circle", "square", "diamond", "triangle", "invTriangle", "cross", "star", "ring"];
    const area = {};
    for (const sh of shapes) {
      let n = 0;
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          if (!sim._shapeTest(sh, dx, dy, R)) continue;
          n++;
        }
      }
      area[sh] = n;
      if (n < 1) throw new Error(sh + " 面积为空");
    }
    const circleA = area.circle;
    // 圆形排除四角，方形包含四角
    if (!sim._shapeTest("circle", R, R, R)) { /* 圆角外，正常 */ }
    if (sim._shapeTest("circle", R, R, R)) throw new Error("圆形不应包含角点");
    if (!sim._shapeTest("square", R, R, R)) throw new Error("方形应包含角点");
    if (area.square <= circleA) throw new Error("方形面积应大于圆形");
    if (!(area.star < circleA && area.ring < circleA && area.cross < circleA)) {
      throw new Error("形状面积关系异常: " + JSON.stringify(area));
    }
    // 五角星必须一角朝上：顶点在正上方，正下方是两条腿之间的谷
    if (!sim._shapeTest("star", 0, -R, R)) throw new Error("五角星顶点未朝上");
    if (sim._shapeTest("star", 0, R, R)) throw new Error("五角星底部应为谷而非尖");
    console.log("笔刷形状: " + shapes.map(s => s + "=" + area[s]).join(" ") + " PASS");
  }

  // 11. 风扇：四种方向模式 + 形状约束 + 与流体场共存不炸
  {
    const pf = { windSpeed: 0, windDirDeg: 0, fireWindScale: 0, gustScale: 1 };
    const csz = rules.cell.size;
    const SPEED = 8, RAD = 10;
    function fanSim(mode, shape) {
      const s2 = new FireSimulation(rules, 4242);
      s2.clearAll();
      s2.fan = { cx: 100, cy: 100, r: RAD, shape: shape || "circle", speed: SPEED, mode: mode };
      for (let k = 0; k < 80; k++) s2.step(dt, pf);
      return s2;
    }
    const sample = (s2, dx, dy) => {
      const w = s2.windAt((100.5 + dx) * csz, (100.5 + dy) * csz);
      return { v: Math.hypot(w[0], w[1]), x: w[0], y: w[1] };
    };
    const dirs = [[8, 0], [-8, 0], [0, 8], [0, -8]];

    // 向外吹：风速接近设定值，方向径向朝外
    const sOut = fanSim("out");
    for (const [dx, dy] of dirs) {
      const q = sample(sOut, dx, dy);
      if (q.v < SPEED * 0.6) throw new Error("风扇向外吹过弱: " + q.v.toFixed(2));
      // 径向外向：速度与径向同号
      if (q.x * dx + q.y * dy <= 0) throw new Error("风扇向外吹方向错误");
    }
    // 向中间吸：方向反号
    const sIn = fanSim("in");
    for (const [dx, dy] of dirs) {
      const q = sample(sIn, dx, dy);
      if (q.x * dx + q.y * dy >= 0) throw new Error("风扇向中间吸方向错误");
    }
    // 顺时针：切向、且越靠外越快、不超过设定风速
    const sCw = fanSim("cw");
    const near = sample(sCw, 4, 0), far = sample(sCw, 8, 0);
    // 东侧(4,0)(8,0) 的切向应为 +y（屏幕坐标 y 向下即顺时针）
    if (Math.abs(near.y) <= Math.abs(near.x)) throw new Error("顺时针不是切向");
    if (near.y <= 0) throw new Error("顺时针方向反了");
    if (!(far.v > near.v)) throw new Error("顺时针风速未随半径增大");
    if (far.v > SPEED * 1.08) throw new Error("顺时针风速超过设定上限");
    // 逆时针与顺时针方向相反
    const sCcw = fanSim("ccw");
    const q1 = sample(sCw, 8, 0), q2 = sample(sCcw, 8, 0);
    if (q1.y * q2.y >= 0) throw new Error("逆时针未与顺时针反向");

    // 形状约束：方形风扇的四角应有风，圆形同点应明显更弱
    const circCorner = sample(fanSim("out", "circle"), 9, -9).v;
    const sqCorner = sample(fanSim("out", "square"), 9, -9).v;
    if (!(sqCorner > circCorner * 1.15)) {
      throw new Error("风扇形状未生效: 圆形角=" + circCorner.toFixed(2) + " 方形角=" + sqCorner.toFixed(2));
    }

    // 与流体场共存：爆炸 + 风扇连跑 200 步不得发散
    const sMix = new FireSimulation(rules, 99);
    sMix.clearAll();
    sMix.brush(100, 100, 0, 5);
    sMix.ignite(100, 100);
    sMix.fan = { cx: 130, cy: 100, r: 12, shape: "cross", speed: 12, mode: "ccw" };
    for (let k = 0; k < 200; k++) {
      sMix.step(dt, pf);
      if (!isFinite(sMix.flowPeak)) throw new Error("风扇+爆炸发散");
    }
    // 风扇开着时不算空闲
    const sIdle = new FireSimulation(rules, 5);
    sIdle.clearAll();
    sIdle.fan = { cx: 100, cy: 100, r: 8, shape: "circle", speed: 6, mode: "out" };
    const st = sIdle.step(dt, pf);
    if (st.idle) throw new Error("风扇开着不应判定为空闲");
    console.log("风扇: 四模式方向/幅值/形状/稳定性 PASS");
  }

  // 12. 水：降温灭火 / 湿燃料点不着 / 高温汽化 / 蒸汽成雨润湿 / 浇透炸药 / 强风搬水
  {
    const at = (x, y) => y * 200 + x;

    // 12.1 浇水灭火（燃烧格被水浇回未燃燃料）
    const sw1 = new FireSimulation(rules, 111);
    sw1.clearAll();
    sw1.brush(50, 50, 0, 0);
    sw1.ignite(50, 50);
    sw1.paintWater(50, 50, 1, "circle");
    if (sw1.water[at(50, 50)] <= 0.3) throw new Error("浇水未记录含水量");
    for (let k = 0; k < 5; k++) sw1.step(dt, p);
    if (sw1.cells[at(50, 50)] === 2) throw new Error("水未浇灭火焰");
    console.log("水灭火: PASS (状态=" + sw1.cells[at(50, 50)] + ", 余水=" + sw1.water[at(50, 50)].toFixed(2) + ")");

    // 12.2 湿燃料点不着
    const sw2 = new FireSimulation(rules, 112);
    sw2.clearAll();
    sw2.brush(60, 60, 2, 0);
    sw2.paintWater(60, 60, 3, "circle");
    if (sw2.ignite(60, 60)) throw new Error("湿燃料不应被点着");

    // 12.3 高温汽化生蒸汽，并消耗水
    const sw3 = new FireSimulation(rules, 113);
    sw3.clearAll();
    sw3.water[at(80, 80)] = 1; sw3.hasWater = true; sw3.temp[at(80, 80)] = 0.95;
    sw3.step(dt, p);
    const steamN = sw3.particles.list.filter(x => x.kind === "steam" || x.kind === "rain").length;
    if (steamN < 1) throw new Error("高温水未汽化");
    if (sw3.water[at(80, 80)] >= 1) throw new Error("汽化未消耗水");
    console.log("高温汽化: PASS (蒸汽粒子=" + steamN + ")");

    // 12.4 蒸汽遇冷成雨并润湿地面
    const sw4 = new FireSimulation(rules, 114);
    sw4.clearAll();
    sw4.particles.spawn({ x: 100 * rules.cell.size + 2, y: 150, vx: 0, vy: -10, grav: -26, drag: 0.5, windK: 1.5, life: 4, maxLife: 4, kind: "steam", size: 3, phase: "steam" });
    let sawRain = false;
    for (let k = 0; k < 60; k++) { sw4.step(dt, p); if (sw4.particles.list.some(x => x.kind === "rain")) sawRain = true; }
    let wet = 0;
    for (let i = 0; i < sw4.water.length; i++) if (sw4.water[i] > 0.05) wet++;
    if (!sawRain) throw new Error("蒸汽未能冷凝成雨");
    if (wet < 1) throw new Error("降雨未润湿地面");
    console.log("蒸汽成雨: PASS (润湿格数=" + wet + ")");

    // 12.5 浇透炸药报废
    const sw5 = new FireSimulation(rules, 115);
    sw5.fillAll(4); // 重型炸药
    sw5.paintWater(100, 100, 5, "circle");
    sw5.step(dt, p);
    if (sw5.cells[at(100, 100)] !== 4) throw new Error("湿炸药未被浇废");
    console.log("浇灭炸药: PASS (被浇处已成空地)");

    // 12.6 强风搬水：水被吹向下游，且总量守恒（水场独立，流/吹只搬运不凭空生成）
    const centroid = (s) => {
      let m = 0, sx = 0;
      for (let i = 0; i < s.water.length; i++) {
        const v = s.water[i];
        if (v > 0) { m += v; sx += (i % 200) * v; }
      }
      return { m, cx: m ? sx / m : 0 };
    };
    const sw6 = new FireSimulation(rules, 116);
    sw6.clearAll(); sw6.water[at(100, 100)] = 1; sw6.hasWater = true;
    const gale = { windSpeed: 20, windDirDeg: 90, fireWindScale: 0 };
    for (let k = 0; k < 20; k++) sw6.step(dt, gale);
    const c6 = centroid(sw6);
    if (!(c6.cx > 103)) throw new Error("强风未把水往下游带: 质心x=" + c6.cx.toFixed(1));
    if (Math.abs(c6.m - 1) > 0.2) throw new Error("搬水总量不守恒: " + c6.m.toFixed(3));
    // 弱风：风不足以搬水（<阈值），只在水场内部摊开，质心应基本不动
    const sw7 = new FireSimulation(rules, 117);
    sw7.clearAll(); sw7.water[at(100, 100)] = 1; sw7.hasWater = true;
    const breeze = { windSpeed: 8, windDirDeg: 90, fireWindScale: 0 };
    for (let k = 0; k < 20; k++) sw7.step(dt, breeze);
    const c7 = centroid(sw7);
    if (Math.abs(c7.cx - 100) > 1.5) throw new Error("弱风把水吹偏了: 质心x=" + c7.cx.toFixed(1));
    console.log("风吹水: PASS (强风质心x=" + c6.cx.toFixed(1) + ", 弱风质心x=" + c7.cx.toFixed(1) + ", 总量=" + c6.m.toFixed(2) + ")");

    // 12.7 水流动：一坨水会向四周摊开（不是原地不动），总量守恒
    const sw8 = new FireSimulation(rules, 118);
    sw8.clearAll();
    sw8.paintWater(100, 100, 3, "circle");
    let beforeWet = 0;
    for (let i = 0; i < sw8.water.length; i++) if (sw8.water[i] > 0.05) beforeWet++;
    for (let k = 0; k < 30; k++) sw8.step(dt, p);
    let afterWet = 0, sumW = 0;
    for (let i = 0; i < sw8.water.length; i++) { if (sw8.water[i] > 0.05) afterWet++; sumW += sw8.water[i]; }
    if (!(afterWet > beforeWet)) throw new Error("水没有流动摊开: 前=" + beforeWet + " 后=" + afterWet);
    if (!(sumW > 1 && sumW < 200)) throw new Error("总水量异常: " + sumW.toFixed(2));
    console.log("水流摊开: PASS (湿润格 " + beforeWet + " → " + afterWet + ", 总水量=" + sumW.toFixed(1) + ")");
  }

    // 13. 地图生成：所有预置地图都能生成、燃料覆盖合理、点火能烧起来（跑固定步数，不等烧尽）
    {
      for (const key of Object.keys(MAPS)) {
        const map = generateMapData(key, sim.width, sim.height);
        sim.loadMap(map);
        const hasWater = !!map.water && map.water.some(w => w > 0.05);
        let fuel = 0;
        for (let i = 0; i < sim.cells.length; i++) if (sim.cells[i] !== 4) fuel++;
        const coverage = fuel / sim.cells.length;
        if (coverage < 0.05) throw new Error(key + " 地图燃料过少: " + (coverage * 100).toFixed(1) + "%");
        if (coverage > 0.995) throw new Error(key + " 地图应包含空地, 覆盖率过高");
        // 找一个燃料格点燃，跑 60 步，应产生燃烧/灰烬且不崩
        let ignited = 0;
        for (let i = 0; i < 200 && ignited < 1; i++) {
          const x = 50 + (i * 37) % 100, y = 50 + (i * 53) % 100;
          if (sim.cells[y * sim.width + x] !== 4 && sim.ignite(x, y)) ignited++;
        }
        if (ignited === 0) throw new Error(key + " 地图找不到可点燃的燃料");
        for (let k = 0; k < 60; k++) sim.step(dt, p);
        let burned = 0, ash = 0;
        for (let i = 0; i < sim.cells.length; i++) {
          if (sim.cells[i] === 2) burned++;
          else if (sim.cells[i] === 3) ash++;
        }
        if (burned + ash < 1) throw new Error(key + " 点火后没烧起来");
        console.log("地图 " + MAPS[key].name + ": 覆盖率=" + (coverage * 100).toFixed(1)
          + "% 水=" + (hasWater ? "有" : "无") + " 燃烧=" + burned + " 灰烬=" + ash);
      }
      console.log("地图生成: PASS");
    }

  console.log('ALL PASS');
`, ctx);
