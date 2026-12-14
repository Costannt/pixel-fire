// 参数默认值；优先加载外部 rules.json，失败时回退到这里
const DEFAULT_RULES = {
  grid: { width: 200, height: 200 },
  cell: { size: 4 },
  sim: {
    ticksPerSecond: 20,
    spreadChance: 0.75,
    minIgnitionDelay: 1,
    headwindCutoff: 1.85,
    particleCap: 4000,
    randomGust: {
      minWavelength: 30, maxWavelength: 110,  // 噪声波波长（格）
      maxSpin: 26                              // 最大风速贡献（格/秒）
    }
  },
  wind: {
    maxSpeed: 10,      // 仪表盘满杆风速；输入框可超配到 maxSpeedOverride
    maxSpeedOverride: 60,
    influence: 0.9,
    fireWind: 0.5,     // 温度梯度产生风的强度
    ashBlow: 8         // 合成风速超过此值开始吹走灰烬
  },
  slope: { influence: 0.0 },
  fuelTypes: {
    grass:     { name: "干燥草地", fuelValue: 40,  burnRate: 4,  ignitionDelay: 4 },
    shrub:     { name: "灌木",     fuelValue: 90,  burnRate: 3,  ignitionDelay: 7 },
    forest:    { name: "湿润林地", fuelValue: 160, burnRate: 2,  ignitionDelay: 12 },
    explosive: { name: "小型炸药", fuelValue: 15,  burnRate: 99, ignitionDelay: 2,
                 explosive: true, fuse: 3, blastRadius: 7, gust: 90, sparks: 70 },
    tnt:       { name: "重型炸药", fuelValue: 20,  burnRate: 99, ignitionDelay: 3,
                 explosive: true, fuse: 4, blastRadius: 13, gust: 160, sparks: 140 },
    fireworks: { name: "烟花",     fuelValue: 12,  burnRate: 99, ignitionDelay: 2,
                 explosive: true, fuse: 5, blastRadius: 3, gust: 35,
                 patterns: ["ring", "burst", "willow"] }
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
