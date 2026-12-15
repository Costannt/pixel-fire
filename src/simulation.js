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
    this.time = 0;         // 模拟累计时间，噪声场相位用
    this.enableRandomGust = false;
    this.noiseWaves = [];  // 随机气流的流函数分量
    this.gustAmp = 0;      // 随机气流总强度（随时间起伏）
    this.reset(seed);
  }

  reset(seed) {
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.particles.list.length = 0;
    this.gusts.length = 0;
    this._initNoise();
    this.time = 0;
    this.fillAll(this.defaultType);
    // 块级温度求解器的记忆状态也要清，reset 不然旧热区会残留到新局面
    if (this.blockTemp) this.blockTemp.fill(0);
    if (this.blockNext) this.blockNext.fill(0);
    if (this.blockScratch) this.blockScratch.fill(0);
    if (this.blockResult) this.blockResult.fill(0);
  }

  // 随机气流：若干正弦波叠加成流函数，取旋度得风场。
  // 全场 C∞ 连续，无边界截断，随时间缓慢演化
  _initNoise() {
    const cfg = this.rules.sim.randomGust;
    this.noiseWaves = [];
    const N = 4;
    for (let k = 0; k < N; k++) {
      const wavelength = cfg.minWavelength
        + this.rng() * (cfg.maxWavelength - cfg.minWavelength);
      const f = (Math.PI * 2) / wavelength;
      const ang = this.rng() * Math.PI * 2;
      this.noiseWaves.push({
        fx: Math.cos(ang) * f,
        fy: Math.sin(ang) * f,
        amp: cfg.maxSpin * (0.4 + this.rng() * 0.35),
        speed: 0.25 + this.rng() * 0.5,   // rad/s，决定演化快慢
        phase: this.rng() * Math.PI * 2
      });
    }
  }

  fillAll(typeIndex) {
    this.clearAll();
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
    if (!this.cells) return; // 构造期数组还没建，无须清理
    this.cells.fill(CELL_EMPTY);
    this.temp.fill(0);
    // 块级温度求解器状态一并清零，否则旧温度会作为初值渗入下一局
    if (this.blockTemp) this.blockTemp.fill(0);
    if (this.blockNext) this.blockNext.fill(0);
    if (this.blockScratch) this.blockScratch.fill(0);
    if (this.blockResult) this.blockResult.fill(0);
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
        settle: true,
        glide: 1.2 // 空播灰烬下落 1.2 秒后定居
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

    // 爆炸气流：行进波（窄脉冲环）。波以 speed 向外推进，
    // 只在 [front-band, front] 环带内有风，前缘最猛向后缘衰减，
    // 波过之处恢复静止 —— 一圈圈涟漪往外推
    for (const g of this.gusts) {
      const dx = px - g.x, dy = py - g.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      // 环带：后缘 = front - band，前缘 = front。带外静止
      const band = 60 + g.power * 0.3; // 带宽随威力略增
      if (d >= g.radius || d > g.front || d < g.front - band) continue;
      const t = Math.max(0, g.life / g.dur);
      // 波内位置 0=前缘 1=后缘，前缘最强
      const u = (g.front - d) / band;
      const strength = (1 - 0.8 * u) * t;
      wx += (dx / d) * g.power * strength;
      wy += (dy / d) * g.power * strength;
    }

    // 随机气流：流函数 ψ 取旋度得风，正弦波叠加，全场光滑无截断
    // ψ = Σ amp_k * sin(fx_k*x + fy_k*y + phase_k)；u = ∂ψ/∂y, v = -∂ψ/∂x
    if (this.enableRandomGust) {
      const cs = rules.cell.size;
      const gx = px / cs, gy = py / cs;
      for (const wv of this.noiseWaves) {
        const s = Math.sin(wv.fx * gx + wv.fy * gy + wv.phase);
        const c = Math.cos(wv.fx * gx + wv.fy * gy + wv.phase);
        // u = amp * fy * cos(...)，v = -amp * fx * cos(...)
        wx += wv.amp * wv.fy * c * this.gustAmp;
        wy += -wv.amp * wv.fx * c * this.gustAmp;
      }
    }

    return [wx, wy];
  }

  // 温度场：物理扩散决定形状。粗网格求解器（16 倍降采样），
  // 每步多轮 Jacobi 迭代，信息逐秒传遍全图，形状完全由传播模型给出
  _buildGradient(dt) {
    this.lastDt = dt;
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

    // 粗网格：16 倍降采样
    const step = 16;
    const gw = Math.ceil(w / step), gh = Math.ceil(h / step);
    if (!this.blockTemp || this.blockTemp.length !== gw * gh) {
      this.blockTemp = new Float32Array(gw * gh);
      this.blockNext = new Float32Array(gw * gh);
    }
    const bt = this.blockTemp, bn = this.blockNext;

    // 聚合：活跃热源（燃烧=1、预热=0.5）直接作为块温度来源，
    // 与上一步残留温度合并。这样扩散平滑场不会稀释真实热源
    bt.fill(0);
    const cells = this.cells;
    for (let i = 0; i < n; i++) {
      let t = 0;
      if (cells[i] === CELL_BURNING) t = 1;
      else if (cells[i] === CELL_PREHEAT) t = 0.5;
      else if (t2[i] > t) t = t2[i] * 0.85; // 余温逐步衰减
      if (t <= 0.08) continue;
      const bx = (i % w) / step | 0, by = (i / w) / step | 0;
      const gi = by * gw + bx;
      if (t > bt[gi]) bt[gi] = t;
    }

    // 块级合成风（供对流平流用）：基础风 + 随机气流，按块中心采样
    if (!this.blockWindX || this.blockWindX.length !== gw * gh) {
      this.blockWindX = new Float32Array(gw * gh);
      this.blockWindY = new Float32Array(gw * gh);
    }
    const bwx = this.blockWindX, bwy = this.blockWindY;
    const cs = this.rules.cell.size;
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        const wv = this.windAt((bx + 0.5) * step * cs, (by + 0.5) * step * cs);
        bwx[by * gw + bx] = wv[0];
        bwy[by * gw + bx] = wv[1];
      }
    }

    // 粗网格上扩散：低松弛迭代，热源块固定注入。
    // 扩散速度刻意放慢（松弛 0.12 + 每步 2 轮）：温度锋面以 ~2.4 块/秒推进，
    // 近火处形成稳定高温区，远处保持低温，梯度始终存在
    const rounds = 2;
    const relax = 0.12;
    const prev = this.blockResult || bn;
    bn.set(prev);
    // 热源块立即置为热源值
    for (let gi = 0; gi < gw * gh; gi++) {
      if (bt[gi] > 0.5) bn[gi] = bt[gi];
      else if (bt[gi] > 0 && bn[gi] < bt[gi]) bn[gi] = bt[gi];
    }
    // 独立暂存数组做迭代：bt 是热源快照，全程只读，
    // 否则第一轮 Jacobi 就会覆写热源值，固定注入失效
    if (!this.blockScratch || this.blockScratch.length !== gw * gh) {
      this.blockScratch = new Float32Array(gw * gh);
    }
    let cur = bn, nxt = this.blockScratch;
    for (let r = 0; r < rounds; r++) {
      for (let by = 0; by < gh; by++) {
        for (let bx = 0; bx < gw; bx++) {
          const gi = by * gw + bx;
          let sum = cur[gi];
          let cnt = 1;
          if (bx > 0) { sum += cur[gi - 1]; cnt++; }
          if (bx < gw - 1) { sum += cur[gi + 1]; cnt++; }
          if (by > 0) { sum += cur[gi - gw]; cnt++; }
          if (by < gh - 1) { sum += cur[gi + gw]; cnt++; }
          // 低松弛：nxt = cur + relax * (邻平均 - cur)
          nxt[gi] = cur[gi] + relax * (sum / cnt - cur[gi]);
        }
      }
      // 固定热源块：热源持续注入温度；非热源块缓慢全局冷却（散热到环境）
      for (let gi = 0; gi < gw * gh; gi++) {
        if (bt[gi] > 0.5) nxt[gi] = bt[gi];
        else nxt[gi] *= 0.995;
      }
      // 对流平流：风把热空气向下游搬运（半拉格朗日回溯取样）
      // 在每轮迭代后做一次，幅度与局地风成正比
      const adv = 0.35; // 平流强度
      for (let by = 0; by < gh; by++) {
        for (let bx = 0; bx < gw; bx++) {
          const gi = by * gw + bx;
          if (bt[gi] > 0.5) continue; // 热源不平流
          const wxPx = this.blockWindX[gi], wyPx = this.blockWindY[gi];
          if (!wxPx && !wyPx) continue;
          // 回溯：上游块位置（块坐标，风单位 格/秒 折算为 块/秒）
          const ux = bx - wxPx * this.lastDt * 0.06 * adv;
          const uy = by - wyPx * this.lastDt * 0.06 * adv;
          const bx0 = Math.max(0, Math.min(gw - 1, Math.floor(ux)));
          const by0 = Math.max(0, Math.min(gh - 1, Math.floor(uy)));
          const tx = Math.max(0, Math.min(1, ux - bx0));
          const ty = Math.max(0, Math.min(1, uy - by0));
          const i00 = by0 * gw + bx0;
          const i10 = by0 * gw + Math.min(gw - 1, bx0 + 1);
          const i01 = Math.min(gh - 1, by0 + 1) * gw + bx0;
          const i11 = Math.min(gh - 1, by0 + 1) * gw + Math.min(gw - 1, bx0 + 1);
          const src = (cur[i00] * (1 - tx) + cur[i10] * tx) * (1 - ty)
                    + (cur[i01] * (1 - tx) + cur[i11] * tx) * ty;
          nxt[gi] = nxt[gi] * (1 - adv) + src * adv;
        }
      }
      const tmp = cur; cur = nxt; nxt = tmp;
    }
    // 结果在 cur 里（最后一次迭代写入的数组），缓存供下一步作初值
    const result = cur;
    this.blockResult = cur;

    // 上采样到全图 + 梯度：每块内插值权重相同，按块区间批量写入避免逐格重复计算
    // 块 b 写回自己的真实像素区间 [b*step, (b+1)*step)，与聚合坐标一致；
    // 错位会让残余温度每步被读回时向左上漂移，最终堆积在角落
    const k = this.fireWindScale;
    for (let by = 0; by < gh; by++) {
      // 该块行覆盖的像素行范围
      const py0 = by * step;
      const py1 = Math.min(h, py0 + step);
      for (let bx = 0; bx < gw; bx++) {
        const px0 = bx * step;
        const px1 = Math.min(w, px0 + step);
        const c = result[by * gw + bx];
        // 块中心值直接填充；梯度用相邻块差分
        const gxv = k > 0
          ? (result[by * gw + Math.min(gw - 1, bx + 1)] - result[by * gw + Math.max(0, bx - 1)]) * k * 5 / (2 * step)
          : 0;
        const gyv = k > 0
          ? (result[Math.min(gh - 1, by + 1) * gw + bx] - result[Math.max(0, by - 1) * gw + bx]) * k * 5 / (2 * step)
          : 0;
        for (let y = py0; y < py1; y++) {
          const row = y * w;
          for (let x = px0; x < px1; x++) {
            temp[row + x] = c;
            this.gradX[row + x] = gxv;
            this.gradY[row + x] = gyv;
          }
        }
      }
    }
  }

  // 随机气流总强度随时间缓慢起伏，由 step 推进
  _updateNoise(dt) {
    if (!this.enableRandomGust) { this.gustAmp = 0; return; }
    const scale = (this.lastParams && this.lastParams.gustScale) || 1;
    this.gustAmp = (0.7 + 0.3 * Math.sin(this.time * 0.4)) * scale;
    for (const wv of this.noiseWaves) wv.phase += wv.speed * dt;
  }

  step(dt, p) {
    const rules = this.rules;
    this.lastParams = p;
    this.time += dt;
    this.fireWindScale = p.fireWindScale ?? 1;
    const w = this.width, h = this.height;
    const cells = this.cells, fuel = this.fuel, heat = this.heat, temp = this.temp;
    const typeDefs = this.typeDefs;

    this._updateNoise(dt);

    const rad = (p.windDirDeg * Math.PI) / 180;
    const windX = Math.sin(rad);
    const windY = -Math.cos(rad);
    const windNorm = Math.min(1, p.windSpeed / rules.wind.maxSpeed);

    let burning = 0, preheat = 0, ashCount = 0;

    for (let k = this.gusts.length - 1; k >= 0; k--) {
      this.gusts[k].life -= dt;
      // 前锋推进，到达最大半径后停驻（尾风继续衰减到消亡）
      if (this.gusts[k].front < this.gusts[k].radius) {
        this.gusts[k].front = Math.min(this.gusts[k].radius,
          this.gusts[k].front + this.gusts[k].speed * dt);
      }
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

  // 灰烬被卷起：直接遍历灰烬格（灰烬量通常有限），每格独立查风+概率门控。
  // 卷起-落地循环不会形成空腔：粒子 settle 回填位置由风场决定，下一帧照常检测
  _blowAsh(dt, w, h) {
    const threshold = this.rules.wind.ashBlow;
    if (threshold <= 0) return;
    const cells = this.cells;
    const cs = this.rules.cell.size;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== CELL_ASH || this.rng() > 0.04) continue;
      const x = i % w, y = (i / w) | 0;
      const px = x * cs, py = y * cs;
      const wind = this.windAt(px, py);
      const speed = Math.sqrt(wind[0] * wind[0] + wind[1] * wind[1]);
      if (speed < threshold) continue;
      cells[i] = CELL_EMPTY;
      this.temp[i] = 0;
      this.particles.spawn({
        x: px + cs / 2, y: py + cs / 2,
        vx: wind[0] * 1.6 + (this.rng() - 0.5) * 25,
        vy: wind[1] * 1.6 - 25 - this.rng() * 20,
        grav: 45, drag: 0.5, windK: 2.4,
        life: 8, maxLife: 8,
        kind: "falling_ash",
        color: "rgb(120,115,110)",
        size: 3,
        settle: true,
        // 滑翔时长随风速：风越大飘得越久，越容易出界
        glide: 1.5 + Math.min(2.5, speed * 0.18) + this.rng() * 0.8
      });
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
      if (this.gusts.length >= 24) this.gusts.shift();
      // 行进波冲击波：前锋从爆心向外扫，未到之处无风，
      // 扫过时猛烈外推，过后留尾风。传播速度与威力挂钩
      this.gusts.push({
        x: ex, y: ey,
        front: 0,                              // 前锋当前位置（像素）
        speed: 150 + def.gust * 0.9,           // 前锋推进速度 px/s
        radius: R * cs * (3 + def.gust / 60),  // 最大作用半径
        power: def.gust,
        life: 1.6 + def.gust / 120,            // 寿命 1.6~3 秒，随威力加长
        dur: 1.6 + def.gust / 120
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
        // 引信与距离挂钩：连锁爆炸按冲击波传播顺序先后引爆，
        // 各道波从爆心错帧扫出，形成交叉涟漪而非同帧齐爆
        heat[i] = 1 + Math.round(dist * 0.5);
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
