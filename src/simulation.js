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
    this.typeKeys = Object.keys(rules.fuelTypes);
    this.typeDefs = this.typeKeys.map(k => rules.fuelTypes[k]);
    this.defaultType = 0;
    this.particles = new ParticleSystem(rules.sim.particleCap);
    // 气流场：爆炸冲击产生的临时风扰动，[dx, dy, 剩余秒]
    this.gusts = [];
    this.reset(seed);
  }

  reset(seed) {
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.particles.list.length = 0;
    this.gusts.length = 0;
    this.fillAll(this.defaultType);
  }

  fillAll(typeIndex) {
    const n = this.width * this.height;
    this.cells = new Uint8Array(n);
    this.fuelType = new Uint8Array(n);
    this.heat = new Float32Array(n);
    this.fuel = new Float32Array(n);
    this.fuelMax = new Float32Array(n);
    this.temp = new Float32Array(n);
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

  paint(cx, cy, radius, typeIndex) {
    const def = this.typeDefs[typeIndex];
    this.forEachInDisk(cx, cy, radius, i => {
      if (this.cells[i] !== CELL_FUEL && this.cells[i] !== CELL_EMPTY) return;
      this.cells[i] = CELL_FUEL;
      this.fuelType[i] = typeIndex;
      this.fuel[i] = this.fuelMax[i] = def.fuelValue;
    });
  }

  erase(cx, cy, radius) {
    this.forEachInDisk(cx, cy, radius, i => {
      this.cells[i] = CELL_EMPTY;
      this.heat[i] = 0;
      this.temp[i] = 0;
    });
  }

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
    this.heat[i] = def.explosive ? def.fuse : 0;
    return true;
  }

  // 合成风场：基础风 + 温度梯度风 + 爆炸气流
  // 返回 [dx, dy]，格/秒。梯度场用快照缓存，热路径只查表
  windAt(px, py) {
    const rules = this.rules;
    const p = this.lastParams;
    let wx = 0, wy = 0;

    if (p) {
      const rad = (p.windDirDeg * Math.PI) / 180;
      const s = p.windSpeed;
      wx = Math.sin(rad) * s;
      wy = -Math.cos(rad) * s;
    }

    // 温度梯度风：查预计算的梯度快照
    if (this.gradX) {
      const cs = rules.cell.size;
      const gx = (px / cs) | 0, gy = (py / cs) | 0;
      if (gx >= 0 && gy >= 0 && gx < this.width && gy < this.height) {
        const gi = gy * this.width + gx;
        wx += this.gradX[gi];
        wy += this.gradY[gi];
      }
    }

    // 爆炸气流：径向冲击
    for (const g of this.gusts) {
      const dx = px - g.x, dy = py - g.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const fall = Math.max(0, 1 - d / g.radius) * (g.life / g.dur);
      wx += (dx / d) * g.power * fall;
      wy += (dy / d) * g.power * fall;
    }

    return [wx, wy];
  }

  // 每步开始前粗算一次全场温度梯度（降采样，步长 4）
  _buildGradient() {
    const w = this.width, h = this.height;
    if (!this.gradX || this.gradX.length !== w * h) {
      this.gradX = new Float32Array(w * h);
      this.gradY = new Float32Array(w * h);
    }
    this.gradX.fill(0);
    this.gradY.fill(0);
    const temp = this.temp;
    const k = this.rules.wind.fireWind * 2;
    if (k <= 0) return;

    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        const t = temp[y * w + x];
        if (t <= 0.1) continue;
        // 对周围 12 格半径扩散贡献
        const R = 12;
        for (let dy = -R; dy <= R; dy += 4) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -R; dx <= R; dx += 4) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const d = Math.sqrt(dx * dx + dy * dy) || 1;
            const gi = yy * w + xx;
            this.gradX[gi] += (dx / d) * t * k / (d * 0.4 + 1);
            this.gradY[gi] += (dy / d) * t * k / (d * 0.4 + 1);
          }
        }
      }
    }
  }

  step(dt, p) {
    const rules = this.rules;
    this.lastParams = p;
    const w = this.width, h = this.height;
    const cells = this.cells, fuel = this.fuel, heat = this.heat, temp = this.temp;
    const typeDefs = this.typeDefs;

    // 温度梯度快照（基于上一步的温度）
    this._buildGradient();

    // 基础风向量
    const rad = (p.windDirDeg * Math.PI) / 180;
    const windX = Math.sin(rad);
    const windY = -Math.cos(rad);
    const windNorm = Math.min(1, p.windSpeed / rules.wind.maxSpeed);

    let burning = 0, preheat = 0, ashCount = 0;

    // 气流寿命递减
    for (let k = this.gusts.length - 1; k >= 0; k--) {
      this.gusts[k].life -= dt;
      if (this.gusts[k].life <= 0) this.gusts.splice(k, 1);
    }

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const s = cells[i];

        if (s === CELL_BURNING) {
          burning++;
          const def = typeDefs[this.fuelType[i]];

          if (def.explosive) {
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

          // 燃烧冒烟粒子
          if (this.rng() < 0.06) {
            this.particles.spawn(this._makeSmoke(x, y, windX, windY, windNorm));
          }
        } else if (s === CELL_PREHEAT) {
          preheat++;
          temp[i] = Math.max(temp[i], 0.5);
          heat[i] -= 1;
          if (heat[i] <= 0) {
            const def = typeDefs[this.fuelType[i]];
            cells[i] = CELL_BURNING;
            if (def.explosive) heat[i] = def.fuse;
            else fuel[i] = this.fuelMax[i];
          }
        } else if (s === CELL_ASH) {
          ashCount++;
        }

        if (s !== CELL_BURNING) temp[i] *= 0.9;
      }
    }

    // 风吹灰烬：合成风速超过阈值时，灰烬按风向概率性消失并留下飘飞粒子
    this._blowAsh(dt, w, h);

    // 粒子推进
    this.particles.update(dt, (px, py) => this.windAt(px, py));

    const idle = burning === 0 && preheat === 0 && this.gusts.length === 0
      && this.particles.list.length === 0;
    return { burning, preheat, ash: ashCount, idle };
  }

  // 灰烬被合成风吹走：抽样步长随灰烬量自适应
  _blowAsh(dt, w, h) {
    const threshold = this.rules.wind.ashBlow;
    if (threshold <= 0) return;
    const cells = this.cells;
    const step = 5;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const i = y * w + x;
        if (cells[i] !== CELL_ASH || this.rng() > 0.15) continue;
        const px = x * this.rules.cell.size, py = y * this.rules.cell.size;
        const wind = this.windAt(px, py);
        const speed = Math.sqrt(wind[0] * wind[0] + wind[1] * wind[1]);
        if (speed < threshold) continue;
        cells[i] = CELL_EMPTY;
        this.temp[i] = 0;
        this.particles.spawn({
          x: px, y: py,
          vx: wind[0] * 1.5 + (this.rng() - 0.5) * 20,
          vy: wind[1] * 1.5 + (this.rng() - 0.5) * 20,
          grav: -6, drag: 0.8, windK: 2.2,
          life: 1.5 + this.rng(), maxLife: 2.5,
          kind: "ash",
          color: "rgb(120,115,110)",
          size: 3
        });
      }
    }
  }

  _makeSmoke(x, y, windX, windY, windNorm) {
    const cs = this.rules.cell.size;
    return {
      x: (x + this.rng()) * cs,
      y: (y + this.rng()) * cs,
      vx: windX * windNorm * 30 + (this.rng() - 0.5) * 12,
      vy: windY * windNorm * 30 - 18 - this.rng() * 14,
      grav: -10, drag: 0.5, windK: 1.8,
      life: 1.2 + this.rng() * 1.5, maxLife: 2.7,
      kind: "smoke",
      color: null, // 渲染时按寿命算透明度
      size: 4
    };
  }

  _explode(cx, cy, def) {
    const R = def.blastRadius;
    const cells = this.cells, heat = this.heat, temp = this.temp;
    const typeDefs = this.typeDefs;
    const cs = this.rules.cell.size;
    const ex = (cx + 0.5) * cs, ey = (cy + 0.5) * cs;

    // 气流冲击：向气流场注册一个径向脉冲（池有上限，连锁时合并覆盖）
    if (def.gust > 0) {
      if (this.gusts.length >= 12) this.gusts.shift();
      this.gusts.push({
        x: ex, y: ey, radius: R * cs * 2.2,
        power: def.gust, life: 0.6, dur: 0.6
      });
    }

    // 火花粒子：池满时只保留一小部分，控制连锁爆炸时的分配压力
    const sparkCount = def.sparks || 0;
    const full = this.particles.list.length >= this.particles.cap;
    const scale = full ? 0.08 : 1;
    for (let k = 0; k < sparkCount; k++) {
      if (scale < 1 && this.rng() > scale) continue;
      const a = this.rng() * Math.PI * 2;
      const v = (60 + this.rng() * 160) * (R / 7);
      this.particles.spawn({
        x: ex, y: ey,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        grav: 60, drag: 1.2, windK: 1.2,
        life: 0.4 + this.rng() * 0.8, maxLife: 1.2,
        kind: "spark",
        color: def.patterns ? FIREWORK_COLORS[(this.rng() * FIREWORK_COLORS.length) | 0]
                            : "rgb(255," + (150 + (this.rng() * 100) | 0) + ",60)",
        size: 3
      });
    }

    // 烟花：按图案再补一层粒子（池满时跳过，火花已足够）
    if (def.patterns && !full) {
      const pattern = def.patterns[(this.rng() * def.patterns.length) | 0];
      this._spawnPattern(ex, ey, pattern);
    }

    this.forEachInDisk(cx, cy, R, i => {
      const s = cells[i];
      if (s === CELL_BURNING || s === CELL_ASH || s === CELL_EMPTY) return;
      const x = i % this.width, y = (i / this.width) | 0;
      const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      temp[i] = Math.max(temp[i], 1 - dist / R);

      if (typeDefs[this.fuelType[i]].explosive) {
        cells[i] = CELL_BURNING;
        heat[i] = 1 + ((this.rng() * 2) | 0);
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

  // 烟花图案：环形 / 放射 / 垂柳
  _spawnPattern(ex, ey, pattern) {
    const colors = FIREWORK_COLORS;
    const base = colors[(this.rng() * colors.length) | 0];
    const N = 46;

    for (let k = 0; k < N; k++) {
      let a, v, life = 1.2 + this.rng() * 0.7, grav = 40;

      if (pattern === "ring") {
        // 环形：等速等角，形成扩散圆环
        a = (k / N) * Math.PI * 2;
        v = 130;
      } else if (pattern === "burst") {
        // 放射：随机角度随机速度
        a = this.rng() * Math.PI * 2;
        v = 50 + this.rng() * 150;
        grav = 70;
      } else {
        // 垂柳：向上抛洒后下坠拖尾
        a = (k / N) * Math.PI * 2;
        v = 90 + this.rng() * 30;
        grav = 110;
        life = 1.8 + this.rng() * 0.8;
      }

      const color = this.rng() < 0.7 ? base : colors[(this.rng() * colors.length) | 0];
      this.particles.spawn({
        x: ex, y: ey,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        grav, drag: 0.9, windK: 1.5,
        life, maxLife: life,
        kind: "firework",
        color,
        size: 3
      });
    }
  }

  // 向 8 邻域尝试点燃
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

        const len = Math.sqrt(dx * dx + dy * dy);
        const align = (dx * windX + dy * windY) / len;

        const windFactor = 1 - windNorm * rules.wind.influence * align;
        if (windFactor > rules.sim.headwindCutoff) continue;

        const prob = rules.sim.spreadChance * Math.min(1, Math.max(0.1, (2 - windFactor) / 2));
        if (this.rng() >= prob) continue;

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

// 烟花色板
const FIREWORK_COLORS = [
  "rgb(255,80,90)", "rgb(255,190,60)", "rgb(90,220,120)",
  "rgb(90,170,255)", "rgb(200,120,255)", "rgb(255,120,200)", "rgb(255,255,255)"
];
