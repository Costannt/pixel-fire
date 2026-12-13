// 元胞自动机核心
// 格子状态：0 未燃烧 1 预热中 2 燃烧中 3 灰烬
const CELL_FUEL = 0;
const CELL_PREHEAT = 1;
const CELL_BURNING = 2;
const CELL_ASH = 3;

// mulberry32，同一种子产生相同随机序列
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class FireSimulation {
  constructor(rules, seed, fuelKey) {
    this.rules = rules;
    this.width = rules.grid.width;
    this.height = rules.grid.height;
    this.reset(seed, fuelKey);
  }

  reset(seed, fuelKey) {
    this.seed = seed;
    this.fuelKey = fuelKey in this.rules.fuelTypes ? fuelKey : "grass";
    this.rng = mulberry32(seed);

    const n = this.width * this.height;
    this.cells = new Uint8Array(n);
    this.heat = new Float32Array(n);
    this.fuel = new Float32Array(n);
    this.fuelMax = new Float32Array(n);
    const fv = this.rules.fuelTypes[this.fuelKey].fuelValue;
    this.fuel.fill(fv);
    this.fuelMax.fill(fv);

    this.everBurned = false;
  }

  ignite(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return false;
    const i = y * this.width + x;
    if (this.cells[i] !== CELL_FUEL) return false;
    this.cells[i] = CELL_BURNING;
    this.fuel[i] = this.fuelMax[i];
    this.everBurned = true;
    return true;
  }

  // 推进一个 tick，p 为 { windSpeed, windDirDeg }
  step(p) {
    const rules = this.rules;
    const w = this.width, h = this.height;
    const cells = this.cells, fuel = this.fuel, heat = this.heat;
    const fuelType = rules.fuelTypes[this.fuelKey];

    // 风向量，0° 为北（屏幕向上）
    const rad = (p.windDirDeg * Math.PI) / 180;
    const windX = Math.sin(rad);
    const windY = -Math.cos(rad);
    const windNorm = Math.min(1, p.windSpeed / rules.wind.maxSpeed);

    let burning = 0, preheat = 0, ashCount = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const s = cells[i];

        if (s === CELL_BURNING) {
          burning++;
          fuel[i] -= fuelType.burnRate;
          if (fuel[i] <= 0) {
            cells[i] = CELL_ASH;
            ashCount++;
            continue;
          }
          this._spread(x, y, i, windX, windY, windNorm, fuelType, p);
        } else if (s === CELL_PREHEAT) {
          preheat++;
          heat[i] -= 1;
          if (heat[i] <= 0) {
            cells[i] = CELL_BURNING;
            fuel[i] = this.fuelMax[i];
          }
        } else if (s === CELL_ASH) {
          ashCount++;
        }
      }
    }

    const idle = burning === 0 && preheat === 0;
    return { burning, preheat, ash: ashCount, idle };
  }

  // 向 8 邻域尝试点燃，引燃延迟 = 燃料延迟 × 风系数 × 坡度系数
  _spread(x, y, i, windX, windY, windNorm, fuelType, p) {
    const rules = this.rules;
    const cells = this.cells, heat = this.heat;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= this.width || ny >= this.height) continue;
        const ni = ny * this.width + nx;
        if (cells[ni] !== CELL_FUEL) continue;

        // 火到邻格方向与风的夹角，顺风 1 逆风 -1
        const len = Math.sqrt(dx * dx + dy * dy);
        const align = (dx * windX + dy * windY) / len;

        const windFactor = 1 - windNorm * rules.wind.influence * align;
        if (windFactor > rules.sim.headwindCutoff) continue;

        const prob = rules.sim.spreadChance * Math.min(1, Math.max(0.1, (2 - windFactor) / 2));
        if (this.rng() >= prob) continue;

        // 坡度暂未接入，恒为 1
        const slopeFactor = 1;

        const delay = Math.max(
          rules.sim.minIgnitionDelay,
          Math.round(fuelType.ignitionDelay * windFactor * slopeFactor)
        );

        if (cells[ni] === CELL_FUEL) {
          cells[ni] = CELL_PREHEAT;
          heat[ni] = delay;
        } else {
          heat[ni] = Math.min(heat[ni], delay);
        }
      }
    }
  }
}
