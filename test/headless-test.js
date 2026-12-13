// 临时无头验证脚本（验证后可删除）
const fs = require('fs');
const vm = require('vm');
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(__dirname + '/../src/params.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../src/simulation.js', 'utf8'), ctx);
vm.runInContext(`
  const rules = DEFAULT_RULES;
  const sim = new FireSimulation(rules, 12345, 'grass');
  sim.ignite(100, 100);
  const p = { windSpeed: 8, windDirDeg: 90 };
  let ticks = 0, lastStats;
  do { lastStats = sim.step(p); ticks++; if (ticks > 10000) throw new Error('未终止'); }
  while (!lastStats.idle);
  const total = sim.width * sim.height;
  console.log('ticks=' + ticks, 'ash=' + lastStats.ash + '/' + total,
    '(' + (lastStats.ash / total * 100).toFixed(1) + '%)');
  if (lastStats.ash / total < 0.9) throw new Error('顺风8级下蔓延覆盖率异常低');
  console.log('PASS: 火焰成功蔓延并自然终止');
`, ctx);
