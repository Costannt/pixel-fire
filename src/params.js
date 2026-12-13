// 参数默认值；优先加载外部 rules.json，失败时回退到这里
const DEFAULT_RULES = {
  grid: { width: 200, height: 200 },
  cell: { size: 4 },
  sim: {
    ticksPerSecond: 20,
    spreadChance: 0.75,
    minIgnitionDelay: 1,
    headwindCutoff: 1.85
  },
  wind: { maxSpeed: 10, influence: 0.9 },
  slope: { influence: 0.0 },
  fuelTypes: {
    grass:     { name: "干燥草地", fuelValue: 40,  burnRate: 4,  ignitionDelay: 4 },
    shrub:     { name: "灌木",     fuelValue: 90,  burnRate: 3,  ignitionDelay: 7 },
    forest:    { name: "湿润林地", fuelValue: 160, burnRate: 2,  ignitionDelay: 12 },
    explosive: { name: "爆炸物",   fuelValue: 15,  burnRate: 99, ignitionDelay: 2,
                 explosive: true, fuse: 3, blastRadius: 7 }
  }
};

async function loadRules() {
  try {
    const res = await fetch("rules.json");
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } catch (err) {
    console.info("rules.json 加载失败，使用默认参数", err.message);
    return DEFAULT_RULES;
  }
}
