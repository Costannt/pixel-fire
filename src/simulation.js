// 元胞自动机核心
// 格子状态：0 未燃烧 1 预热中 2 燃烧中 3 灰烬 4 空地
const CELL_FUEL = 0;
const CELL_PREHEAT = 1;
const CELL_BURNING = 2;
const CELL_ASH = 3;
const CELL_EMPTY = 4;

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
  constructor(rules, seed) {
    this.rules = rules;
    this.width = rules.grid.width;
    this.height = rules.grid.height;
    // 燃料类型按定义顺序编号，0 号为默认填充类型
    this.typeKeys = Object.keys(rules.fuelTypes);
    this.typeDefs = this.typeKeys.map(k => rules.fuelTypes[k]);
    this.defaultType = 0;
    this.reset(seed);
  }

  reset(seed) {
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.fillAll(this.defaultType);
  }

  fillAll(typeIndex) {
    const n = this.width * this.height;
    this.cells = new Uint8Array(n);      // 全部初始化为燃料
    this.fuelType = new Uint8Array(n);   // 每格燃料类型
    this.heat = new Float32Array(n);     // 预热剩余时间 / 爆炸物引信
    this.fuel = new Float32Array(n);
    this.fuelMax = new Float32Array(n);
    this.temp = new Float32Array(n);     // 温度场，仅供显示

    const def = this.typeDefs[typeIndex];
    this.fuel.fill(def.fuelValue);
    this.fuelMax.fill(def.fuelValue);
    this.fuelType.fill(typeIndex);
  }

  clearAll() {
    this.cells.fill(CELL_EMPTY);
    this.temp.fill(0);
  }

  typeIndexAt(x, y) {
    return this.fuelType[y * this.width + x];
  }

  // 圆盘范围内的格子回调，工具系统的底层
  forEachInDisk(cx, cy, radius, fn) {
    const r = Math.floor(radius);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue;
        fn(y * this.width + x);
      }
    }
  }

  // 笔刷：在燃料格和空地上绘制指定燃料
  paint(cx, cy, radius, typeIndex) {
    const def = this.typeDefs[typeIndex];
    this.forEachInDisk(cx, cy, radius, i => {
      if (this.cells[i] !== CELL_FUEL && this.cells[i] !== CELL_EMPTY) return;
      this.cells[i] = CELL_FUEL;
      this.fuelType[i] = typeIndex;
      this.fuel[i] = this.fuelMax[i] = def.fuelValue;
    });
  }

  // 橡皮擦：清成空地
  erase(cx, cy, radius) {
    this.forEachInDisk(cx, cy, radius, i => {
      this.cells[i] = CELL_EMPTY;
      this.heat[i] = 0;
      this.temp[i] = 0;
    });
  }

  // 灭火器：只熄灭燃烧和预热格，不动燃料与灰烬
  extinguish(cx, cy, radius) {
    this.forEachInDisk(cx, cy, radius, i => {
      const s = this.cells[i];
      if (s !== CELL_BURNING && s !== CELL_PREHEAT) return;
      this.cells[i] = CELL_FUEL;
      this.heat[i] = 0;
      this.temp[i] *= 0.3;
      this.fuel[i] = this.fuelMax[i];
    });
  }

  ignite(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return false;
    const i = y * this.width + x;
    if (this.cells[i] !== CELL_FUEL) return false;
    this.cells[i] = CELL_BURNING;
    const def = this.typeDefs[this.fuelType[i]];
    // 爆炸物点燃后进入引信倒计时
    this.heat[i] = def.explosive ? def.fuse : 0;
    return true;
  }

  // 推进一个 tick，p 为 { windSpeed, windDirDeg }
  step(p) {
    const rules = this.rules;
    const w = this.width, h = this.height;
    const cells = this.cells, fuel = this.fuel, heat = this.heat, temp = this.temp;
    const typeDefs = this.typeDefs;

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
          const def = typeDefs[this.fuelType[i]];

          if (def.explosive) {
            // 引信倒数，归零爆炸
            heat[i] -= 1;
            temp[i] = 1;
            if (heat[i] <= 0) {
              this._explode(x, y, def);
              cells[i] = CELL_ASH;
              ashCount++;
            }
            continue;
          }

          temp[i] = 1;
          fuel[i] -= def.burnRate;
          if (fuel[i] <= 0) {
            cells[i] = CELL_ASH;
            ashCount++;
            continue;
          }
          this._spread(x, y, i, windX, windY, windNorm, def);
        } else if (s === CELL_PREHEAT) {
          preheat++;
          temp[i] = Math.max(temp[i], 0.5);
          heat[i] -= 1;
          if (heat[i] <= 0) {
            const def = typeDefs[this.fuelType[i]];
            if (def.explosive) {
              // 预热引燃后同样走引信
              cells[i] = CELL_BURNING;
              heat[i] = def.fuse;
            } else {
              cells[i] = CELL_BURNING;
              fuel[i] = this.fuelMax[i];
            }
          }
        } else if (s === CELL_ASH) {
          ashCount++;
        }

        // 温度衰减，形成余温拖尾
        if (s !== CELL_BURNING) temp[i] *= 0.9;
      }
    }

    const idle = burning === 0 && preheat === 0;
    return { burning, preheat, ash: ashCount, idle };
  }

  // 爆炸：冲击波引燃半径内的燃料，爆炸物互相连锁
  _explode(cx, cy, def) {
    const R = def.blastRadius;
    const cells = this.cells, heat = this.heat, temp = this.temp;
    const typeDefs = this.typeDefs;

    this.forEachInDisk(cx, cy, R, i => {
      const s = cells[i];
      if (s === CELL_BURNING || s === CELL_ASH || s === CELL_EMPTY) return;

      // 按格子坐标算距离
      const x = i % this.width, y = (i / this.width) | 0;
      const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      temp[i] = Math.max(temp[i], 1 - dist / R);

      if (typeDefs[this.fuelType[i]].explosive) {
        // 连锁爆炸：短暂引信
        cells[i] = CELL_BURNING;
        heat[i] = 1 + (this.rng() * 2) | 0;
        return;
      }
      if (s === CELL_FUEL) {
        if (dist <= R * 0.5) {
          cells[i] = CELL_BURNING;
          this.fuel[i] = this.fuelMax[i];
        } else {
          cells[i] = CELL_PREHEAT;
          heat[i] = Math.max(1, Math.round(dist * 0.6));
        }
      } else if (s === CELL_PREHEAT) {
        heat[i] = Math.min(heat[i], 1);
      }
    });
  }

  // 向 8 邻域尝试点燃，引燃延迟 = 燃料延迟 × 风系数 × 坡度系数
  _spread(x, y, i, windX, windY, windNorm, def) {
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
          Math.round(def.ignitionDelay * windFactor * slopeFactor)
        );

        cells[ni] = CELL_PREHEAT;
        heat[ni] = delay;
      }
    }
  }
}
