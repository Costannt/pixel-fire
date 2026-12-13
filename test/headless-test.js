// 临时无头验证脚本（验证后可删除）
const fs = require('fs');
const vm = require('vm');
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(__dirname + '/../src/params.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../src/simulation.js', 'utf8'), ctx);
vm.runInContext(`
  const rules = DEFAULT_RULES;
  const sim = new FireSimulation(rules, 12345);

  // 全图草地火情
  sim.fillAll(0);
  sim.ignite(100, 100);
  let ticks = 0, s;
  do { s = sim.step({ windSpeed: 8, windDirDeg: 90 }); ticks++; if (ticks > 10000) throw new Error('未终止'); }
  while (!s.idle);
  console.log('草地: ticks=' + ticks, 'ash=' + s.ash + '/40000');
  if (s.ash < 36000) throw new Error('蔓延覆盖率异常低');

  // 爆炸物连锁
  sim.fillAll(3);
  sim.ignite(100, 100);
  ticks = 0;
  do { s = sim.step({ windSpeed: 0, windDirDeg: 0 }); ticks++; if (ticks > 10000) throw new Error('爆炸未终止'); }
  while (!s.idle);
  console.log('爆炸物: ticks=' + ticks, 'ash=' + s.ash + '/40000');
  if (s.ash < 39000) throw new Error('连锁爆炸未覆盖全场');

  // 工具系统
  sim.fillAll(0);
  sim.paint(50, 50, 5, 3);
  if (sim.cells[50 * 200 + 50] !== 0 || sim.fuelType[50 * 200 + 50] !== 3) throw new Error('笔刷失败');
  sim.erase(50, 50, 5);
  if (sim.cells[50 * 200 + 50] !== 4) throw new Error('橡皮擦失败');
  sim.ignite(50, 50); // 空地点火应失败
  sim.ignite(100, 100);
  sim.step({ windSpeed: 0, windDirDeg: 0 });
  sim.extinguish(100, 100, 3);
  if (sim.cells[100 * 200 + 100] !== 0) throw new Error('灭火器失败');

  console.log('PASS: 蔓延、连锁爆炸、笔刷/橡皮/灭火器全部正常');
`, ctx);
