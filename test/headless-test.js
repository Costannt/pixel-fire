// 临时无头验证脚本（验证后可删除）
const fs = require('fs');
const vm = require('vm');
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(__dirname + '/../src/params.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../src/simulation.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../src/particles.js', 'utf8'), ctx);
vm.runInContext('var mainRuntime = null;', ctx); // 浏览器里由 main.js 提供
vm.runInContext(`
  const rules = DEFAULT_RULES;
  const sim = new FireSimulation(rules, 12345);
  const p = { windSpeed: 0, windDirDeg: 0 };
  const dt = 1 / rules.sim.ticksPerSecond;

  // 烟花爆炸产生粒子
  sim.fillAll(5);
  sim.ignite(100, 100);
  let totalSpawned = 0;
  let ticks = 0, s;
  do {
    const before = sim.particles.list.length;
    s = sim.step(dt, p);
    totalSpawned += sim.particles.list.length;
    ticks++;
    if (ticks > 2000) throw new Error('烟花未终止');
  } while (!s.idle);
  console.log('烟花: ticks=' + ticks, '峰值粒子可见');
  if (totalSpawned < 40) throw new Error('烟花粒子太少');

  // 重型炸药连锁覆盖
  sim.fillAll(4);
  sim.ignite(100, 100);
  ticks = 0;
  do { s = sim.step(dt, p); ticks++; if (ticks > 3000) throw new Error('炸药未终止'); }
  while (!s.idle);
  console.log('重型炸药: ticks=' + ticks, 'ash=' + s.ash + '/40000');
  if (s.ash < 39000) throw new Error('连锁爆炸未覆盖全场');

  // 强风吹灰烬
  sim.fillAll(0);
  sim.ignite(100, 100);
  const strongWind = { windSpeed: 10, windDirDeg: 90 };
  ticks = 0;
  do { s = sim.step(dt, strongWind); ticks++; if (ticks > 6000) throw new Error('风吹灰烬测试未终止'); }
  while (!s.idle);
  // 烧完后灰烬应逐步被吹走（多跑几秒）
  let ashLeft = s.ash;
  for (let k = 0; k < 200 && ashLeft > 0; k++) {
    s = sim.step(dt, strongWind);
    ashLeft = s.ash;
  }
  console.log('风吹灰烬: 烧尽后灰烬残留=' + ashLeft);
  if (ashLeft >= 40000) throw new Error('灰烬未被吹走');

  // 温度梯度风：windAt 在火附近应与远处不同
  sim.fillAll(0);
  sim.ignite(100, 100);
  for (let k = 0; k < 8; k++) sim.step(dt, p);
  const near = sim.windAt(108 * 4, 100 * 4); // 火场边缘，梯度指向火心
  const far = sim.windAt(10 * 4, 10 * 4);
  console.log('火风: 近火=' + near[0].toFixed(1) + ',' + near[1].toFixed(1),
    '远火=' + far[0].toFixed(1) + ',' + far[1].toFixed(1));
  const magNear = Math.hypot(near[0], near[1]);
  const magFar = Math.hypot(far[0], far[1]);
  if (magNear <= magFar) throw new Error('温度梯度风未生效');

  console.log('PASS: 烟花粒子、连锁爆炸、风吹灰烬、火风全部正常');
`, ctx);
