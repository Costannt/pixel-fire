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
    this.gusts = [];       // 爆炸气流
    this.time = 0;         // 模拟累计时间，随机气流相位用
    this.enableRandomGust = false;
    this.randomGusts = []; // 随机气流池
    this.reset(seed);
  }

  reset(seed) {
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.particles.list.length = 0;
    this.gusts.length = 0;
    this.randomGusts.length = 0;
    this.time = 0;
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
    this.particles.list.length = 0; // 空中的灰烬粒子一并清除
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

  // 笔刷统一入口：typeIndex 为燃料编号；ash 为灰烬；ashAir 为空中播撒
  brush(cx, cy, radius, typeIndex) {
    if (typeIndex === "ash") { this.paintAsh(cx, cy, radius); return; }
    if (typeIndex === "ashAir") { this.sprinkleAsh(cx, cy, radius, Math.max(2, radius * 2)); return; }
    const def = this.typeDefs[typeIndex];
    this.forEachInDisk(cx, cy, radius, i => {
      this.cells[i] = CELL_FUEL;
      this.fuelType[i] = typeIndex;
      this.fuel[i] = this.fuelMax[i] = def.fuelValue;
      this.heat[i] = 0;
    });
  }

  // 灰烬笔刷：地面直接放灰烬
  paintAsh(cx, cy, radius) {
    this.forEachInDisk(cx, cy, radius, i => {
      this.cells[i] = CELL_ASH;
      this.heat[i] = 0;
      this.temp[i] = 0;
    });
  }

  // 空中播撒灰烬：生成飘落粒子，落点由风和重力决定
  sprinkleAsh(cx, cy, radius, count) {
    const cs = this.rules.cell.size;
    for (let k = 0; k < count; k++) {
      const a = this.rng() * Math.PI * 2;
      const d = Math.sqrt(this.rng()) * radius * cs;
      const px = cx * cs + cs / 2 + Math.cos(a) * d;
      const py = cy * cs + cs / 2 + Math.sin(a) * d;
      this.particles.spawn({
        x: px, y: py,
        vx: (this.rng() - 0.5) * 15,
        vy: 5 + this.rng() * 10,
        grav: 70, drag: 0.6, windK: 2.0,
        life: 30, maxLife: 30,
        kind: "falling_ash",
        color: "rgb(120,115,110)",
        size: 3,
        settle: true
      });
    }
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

  // 合成风场：基础风 + 温度梯度风 + 爆炸气流 + 随机气流
  windAt(px, py) {
    const rules = this.rules;
    const p = this.lastParams;
    let wx = 0, wy = 0;

    if (p) {
      const rad = (p.windDirDeg * Math.PI) / 180;
      wx = Math.sin(rad) * p.windSpeed;
      wy = -Math.cos(rad) * p.windSpeed;
    }

    // 温度梯度风
    if (this.gradX) {
      const cs = rules.cell.size;
      const gx = (px / cs) | 0, gy = (py / cs) | 0;
      if (gx >= 0 && gy >= 0 && gx < this.width && gy < this.height) {
        const gi = gy * this.width + gx;
        wx += this.gradX[gi];
        wy += this.gradY[gi];
      }
    }

    // 爆炸气流
    for (const g of this.gusts) {
      const dx = px - g.x, dy = py - g.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const fall = Math.max(0, 1 - d / g.radius) * (g.life / g.dur);
      wx += (dx / d) * g.power * fall;
      wy += (dy / d) * g.power * fall;
    }

    // 随机气流：缓慢移动的紊乱涡团，切向+微径向，强度随时间脉动
    for (const g of this.randomGusts) {
      const dx = px - g.x, dy = py - g.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      if (d > g.radius) continue;
      const fall = (1 - d / g.radius);
      // 时间脉动：涡旋强度缓慢起伏，避免恒定旋转的机械感
      const pulse = 0.6 + 0.4 * Math.sin(g.phase + d * 0.05);
      const s = fall * g.strength * pulse;
      // 切向为主
      wx += (-dy / d) * g.spin * s;
      wy += (dx / d) * g.spin * s;
      // 微弱径向：偶有辐合/辐散，打破纯圆形
      wx += (dx / d) * g.spin * 0.18 * s * Math.sin(g.phase * 1.7);
      wy += (dy / d) * g.spin * 0.18 * s * Math.sin(g.phase * 1.7);
      // 涡团整体漂移
      wx += g.vx * fall * 0.6;
      wy += g.vy * fall * 0.6;
    }

    return [wx, wy];
  }

  // 全场温度扩散与梯度：基于上一步温度，整张画布都是传播范围
  _buildGradient(dt) {
    const w = this.width, h = this.height;
    const temp = this.temp;
    const n = w * h;
    if (!this.temp2 || this.temp2.length !== n) {
      this.temp2 = new Float32Array(n);
      this.gradX = new Float32Array(n);
      this.gradY = new Float32Array(n);
    }
    const t2 = this.temp2;
    t2.set(temp);

    // 全场温度投影：先聚合粗网格热源，再向全图投影
    // 聚合：每个 16x16 块取最大温度作为热源强度
    temp.fill(0);
    const step = 16;
    const decay = 0.045;
    const gw = Math.ceil(w / step), gh = Math.ceil(h / step);
    if (!this.blockTemp || this.blockTemp.length !== gw * gh) {
      this.blockTemp = new Float32Array(gw * gh);
    }
    const bt = this.blockTemp;
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        let m = 0;
        const y1 = Math.min(h, (by + 1) * step), x1 = Math.min(w, (bx + 1) * step);
        for (let y = by * step; y < y1; y++) {
          const row = y * w + bx * step;
          for (let x = bx * step; x < x1; x++) {
            const t = t2[row + x];
            if (t > m) m = t;
          }
        }
        bt[by * gw + bx] = m;
      }
    }
    // 投影：热源块向所有目标块按距离衰减
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        const t = bt[by * gw + bx];
        if (t < 0.15) continue;
        for (let gy = 0; gy < gh; gy++) {
          const dy = (gy - by) * step;
          for (let gx = 0; gx < gw; gx++) {
            const dx = (gx - bx) * step;
            const d = Math.sqrt(dx * dx + dy * dy);
            const v = t / (1 + d * decay);
            const gi = gy * gw + gx;
            if (v > bt[gi]) bt[gi] = v;
          }
        }
      }
    }
    // 放大到全图：双线性插值，消除块状边界
    const half = step / 2;
    for (let y = 0; y < h; y++) {
      const fy = (y + half) / step - 0.5;
      const by0 = Math.max(0, Math.min(gh - 1, Math.floor(fy)));
      const by1 = Math.min(gh - 1, by0 + 1);
      const wy = Math.max(0, Math.min(1, fy - by0));
      const row = y * w;
      const r0 = by0 * gw, r1 = by1 * gw;
      for (let x = 0; x < w; x++) {
        const fx = (x + half) / step - 0.5;
        const bx0 = Math.max(0, Math.min(gw - 1, Math.floor(fx)));
        const bx1 = Math.min(gw - 1, bx0 + 1);
        const wx = Math.max(0, Math.min(1, fx - bx0));
        const v00 = bt[r0 + bx0], v10 = bt[r0 + bx1];
        const v01 = bt[r1 + bx0], v11 = bt[r1 + bx1];
        temp[row + x] = (v00 * (1 - wx) + v10 * wx) * (1 - wy)
                      + (v01 * (1 - wx) + v11 * wx) * wy;
      }
    }

    // 梯度（中心差分，步长 8），火风强度系数由用户滑块控制
    const k = this.fireWindScale;
    if (k <= 0) { this.gradX.fill(0); this.gradY.fill(0); return; }
    const gs = 8; // 梯度采样步长，与温度场的低频特征匹配
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const yUp = Math.max(0, y - gs) * w, yDn = Math.min(h - 1, y + gs) * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const gx = temp[row + Math.min(w - 1, x + gs)] - temp[row + Math.max(0, x - gs)];
        const gy = temp[yDn + x] - temp[yUp + x];
        // 从低温指向高温，气流流向热源
        this.gradX[i] = gx * k * 5;
        this.gradY[i] = gy * k * 5;
      }
    }
  }

  // 更新随机气流池：涡旋有寿命，周期性重生
  _updateRandomGusts(dt) {
    if (!this.enableRandomGust) { this.randomGusts.length = 0; return; }
    const cfg = this.rules.sim.randomGust;
    // 池数量按画布面积算
    const target = Math.max(3, Math.round((this.width * this.height) / 5000));
    while (this.randomGusts.length < target) {
      this.randomGusts.push(this._makeGust(cfg));
    }
    for (let k = 0; k < this.randomGusts.length; k++) {
      const g = this.randomGusts[k];
      g.life -= dt;
      g.x += g.vx * dt;
      g.y += g.vy * dt;
      // 相位推进，让涡旋强度随时间起伏
      g.phase += dt * 0.7;
      if (g.life <= 0 || g.x < -g.radius || g.x > this.width * this.rules.cell.size + g.radius
        || g.y < -g.radius || g.y > this.height * this.rules.cell.size + g.radius) {
        this.randomGusts[k] = this._makeGust(cfg);
      }
    }
  }

  _makeGust(cfg) {
    const cs = this.rules.cell.size;
    return {
      x: this.rng() * this.width * cs,
      y: this.rng() * this.height * cs,
      vx: (this.rng() - 0.5) * 25,
      vy: (this.rng() - 0.5) * 25,
      radius: (cfg.minRadius + this.rng() * (cfg.maxRadius - cfg.minRadius)) * cs,
      strength: 0.75 + this.rng() * 0.5,
      spin: (this.rng() < 0.5 ? -1 : 1) * (cfg.maxSpin * (0.5 + this.rng() * 0.5)),
      phase: this.rng() * 6.28,
      life: cfg.minLife + this.rng() * (cfg.maxLife - cfg.minLife)
    };
  }

  step(dt, p) {
    const rules = this.rules;
    this.lastParams = p;
    this.time += dt;
    this.fireWindScale = p.fireWindScale ?? 1;
    const w = this.width, h = this.height;
    const cells = this.cells, fuel = this.fuel, heat = this.heat, temp = this.temp;
    const typeDefs = this.typeDefs;

    this._updateRandomGusts(dt);

    const rad = (p.windDirDeg * Math.PI) / 180;
    const windX = Math.sin(rad);
    const windY = -Math.cos(rad);
    const windNorm = Math.min(1, p.windSpeed / rules.wind.maxSpeed);

    let burning = 0, preheat = 0, ashCount = 0;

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

        // 只有燃烧/预热格维持高温；其余格子的冷却交给全场投影
        if (s !== CELL_BURNING && s !== CELL_PREHEAT) {
          if (s === CELL_ASH) temp[i] *= Math.pow(0.5, dt / 2.5);
        }
      }
    }

    // 主扫描完成后投影温度场（含本步新热源），下一步的 windAt 查这份快照
    this._buildGradient(dt);

    this._blowAsh(dt, w, h);

    // 粒子推进：下落灰烬逐粒查风场，落地时定居为灰烬格
    const cs = rules.cell.size;
    const bw = w * cs, bh = h * cs;
    this.particles.update(dt,
      (px, py, vx, vy) => {
        // 高速运动或强风中逐粒查询，低速时共享一次查询降低开销
        return this.windAt(px, py);
      },
      (p) => {
        const gx = (p.x / cs) | 0, gy = (p.y / cs) | 0;
        if (gx < 0 || gy < 0 || gx >= w || gy >= h) return true;
        const gi = gy * w + gx;
        if (cells[gi] === CELL_EMPTY || cells[gi] === CELL_ASH) {
          cells[gi] = CELL_ASH;
        }
        return true; // 无论落到什么格子都移除粒子
      },
      { w: bw, h: bh }
    );

    const idle = burning === 0 && preheat === 0 && this.gusts.length === 0
      && this.particles.list.length === 0;
    return { burning, preheat, ash: ashCount, idle };
  }

  // 灰烬被卷起：粗网格采样查风场，超阈值时在采样点周围卷走灰烬簇
  // 注意：不要求采样点自身是灰烬，避免"采样点被清空后永远打不中"的稳态
  _blowAsh(dt, w, h) {
    const threshold = this.rules.wind.ashBlow;
    if (threshold <= 0) return;
    const cells = this.cells;
    const cs = this.rules.cell.size;
    const step = 6;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        if (this.rng() > 0.08) continue;
        const px = x * cs, py = y * cs;
        const wind = this.windAt(px, py);
        const speed = Math.sqrt(wind[0] * wind[0] + wind[1] * wind[1]);
        if (speed < threshold) continue;
        // 卷起该采样点附近一整簇灰烬（共享一次风场查询）
        const R = 4;
        this.forEachInDisk(x, y, R, j => {
          if (cells[j] !== CELL_ASH) return;
          cells[j] = CELL_EMPTY;
          this.temp[j] = 0;
          const jx = (j % w) * cs, jy = ((j / w) | 0) * cs;
          this.particles.spawn({
            x: jx + cs / 2, y: jy + cs / 2,
            vx: wind[0] * 1.6 + (this.rng() - 0.5) * 25,
            vy: wind[1] * 1.6 - 25 - this.rng() * 20,
            grav: 45, drag: 0.5, windK: 2.4,
            life: 8, maxLife: 8,
            kind: "falling_ash",
            color: "rgb(120,115,110)",
            size: 3,
            settle: true
          });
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
      color: null,
      size: 4
    };
  }

  _explode(cx, cy, def) {
    const R = def.blastRadius;
    const cells = this.cells, heat = this.heat, temp = this.temp;
    const typeDefs = this.typeDefs;
    const cs = this.rules.cell.size;
    const ex = (cx + 0.5) * cs, ey = (cy + 0.5) * cs;

    if (def.gust > 0) {
      if (this.gusts.length >= 12) this.gusts.shift();
      this.gusts.push({
        x: ex, y: ey, radius: R * cs * 2.2,
        power: def.gust, life: 0.6, dur: 0.6
      });
    }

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
        life: 0.4 + this.randomOffset(), maxLife: 1.2,
        kind: "spark",
        color: def.patterns ? FIREWORK_COLORS[(this.rng() * FIREWORK_COLORS.length) | 0]
                            : "rgb(255," + (150 + ((this.rng() * 100) | 0)) + ",60)",
        size: 3
      });
    }

    // 烟花：图案粒子走专用通道，每颗烟花都保证有完整图案
    if (def.patterns) {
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

  randomOffset() {
    return this.rng() * 0.8;
  }

  // 烟花图案：先生成完整粒子列表再交给专用通道抽样
  _spawnPattern(ex, ey, pattern) {
    const colors = FIREWORK_COLORS;
    const base = colors[(this.rng() * colors.length) | 0];
    const N = 46;
    const out = [];

    for (let k = 0; k < N; k++) {
      let a, v, life = 1.2 + this.rng() * 0.7, grav = 40;

      if (pattern === "ring") {
        // 环形：等速等角，扩散成圆环
        a = (k / N) * Math.PI * 2;
        v = 130;
      } else if (pattern === "burst") {
        // 放射：随机角度随机速度
        a = this.rng() * Math.PI * 2;
        v = 50 + this.rng() * 150;
        grav = 70;
      } else {
        // 垂柳：上抛后下坠拖尾
        a = (k / N) * Math.PI * 2;
        v = 90 + this.rng() * 30;
        grav = 110;
        life = 1.8 + this.rng() * 0.8;
      }

      const color = this.rng() < 0.7 ? base : colors[(this.rng() * colors.length) | 0];
      out.push({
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
    this.particles.spawnFirework(out);
  }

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
