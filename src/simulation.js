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
    // 温度求解网格：每块多少格。默认 4 格（16px），面板「温度粒度」可实时改。
    this.tempBlock = (rules.temp && rules.temp.blockCells) || 4;
    this.particles = new ParticleSystem(rules.sim.particleCap);
    this.time = 0;         // 模拟累计时间，噪声场相位用
    this._initFlow();
    this.enableRandomGust = false;
    this.noiseWaves = [];  // 随机气流的流函数分量
    this.gustAmp = 0;      // 随机气流总强度（随时间起伏）
    this.reset(seed);
  }

  reset(seed) {
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.particles.list.length = 0;
    this._initNoise();
    this.time = 0;
    this.fillAll(this.defaultType);
    // 流体场记忆一并清零（fillAll 会走 clearAll）
    this.flowP.fill(0);
    this.flowU.fill(0);
    this.flowV.fill(0);
    this.flowPeak = 0;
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

  // ---- 爆炸气流：线性声学（可压缩）求解器 ----
  // 冲击波本质是压缩波，用"不可压 NS + 硬编码前锋"都做不对：
  // 不可压流只能把动量就地耗散，波前永远推不出去。
  // 这里用一阶声学方程，交错网格（pressure 在块心、速度在面心）：
  //   ∂p/∂t = -c² ∇·u       连续性（压缩性驱动压力起伏）
  //   ∂u/∂t = -∇p           动量（压力梯度推动空气）
  // 爆炸只在爆心向 p 注入一个脉冲，之后波以声速 c 自行向外传播、
  // 叠加、被几何扩散和阻尼削弱——没有任何半径/寿命/前锋参数
  _initFlow() {
    // 流体块 = 4 格（16px）。再细一档（8px）波更清晰，
    // 但 100×100 网格单步要 15ms，撑不住 20fps，只能取这个折中
    const step = 4;
    const gw = Math.ceil(this.width / step), gh = Math.ceil(this.height / step);
    this.flowStep = step;
    this.flowGw = gw;
    this.flowGh = gh;
    this.flowDx = step * this.rules.cell.size;
    // 声速 px/s。显式格式稳定性要求 c·dt/dx ≤ 0.5（不是 1），
    // 所以每步再拆 flowSub 个子步：dt=0.05、dx=16 时
    // c·(dt/2)/dx = 230*0.025/16 = 0.36，留足余量
    this.flowC = 230;
    this.flowSub = 2;
    // 风扇松弛时间：越小越"硬"，越接近设定风速；太小会跟声压打架
    this.fanTau = 0.01;
    this.flowP = new Float32Array(gw * gh);           // 块心压力
    this.flowU = new Float32Array((gw + 1) * gh);     // x 面速度
    this.flowV = new Float32Array(gw * (gh + 1));     // y 面速度
    this.flowPeak = 0;
    this.fan = null;   // 风扇源：{cx, cy, r, shape, speed, mode}
  }

  // 爆炸注入：向爆心附近几个块加压力脉冲（平滑高斯形，避免锯齿）
  _injectBlast(exPx, eyPx, power, maxPx) {
    const dx = this.flowDx;
    const cxb = exPx / dx, cyb = eyPx / dx;
    const rb = Math.max(1.2, maxPx / dx);
    const gw = this.flowGw, gh = this.flowGh;
    const amp = power * 1200; // 压力脉冲幅度（线性系统，整体等比缩放）
    const x0 = Math.max(0, Math.floor(cxb - rb)), x1 = Math.min(gw - 1, Math.ceil(cxb + rb));
    const y0 = Math.max(0, Math.floor(cyb - rb)), y1 = Math.min(gh - 1, Math.ceil(cyb + rb));
    let out = 0;
    for (let by = y0; by <= y1; by++) {
      for (let bx = x0; bx <= x1; bx++) {
        const ddx = bx + 0.5 - cxb, ddy = by + 0.5 - cyb;
        const d = Math.sqrt(ddx * ddx + ddy * ddy);
        if (d > rb) continue;
        const u = d / rb;
        this.flowP[by * gw + bx] += amp * Math.exp(-2 * u * u);
        out++;
      }
    }
    this._flowDirty = true;   // 有新能量，解除静默跳过
    this._flowIdle = false;
    return out;
  }

  // 声学步进：连续性 → 动量 → 阻尼（时间可逆的波传播 + 单调耗散）
  _updateFlow(fullDt) {
    // 场已静默时整段跳过，无爆炸的普通火情不付这份开销
    if (!this._flowDirty && !this.fan && this.flowPeak < 0.05) {
      if (!this._flowIdle) {
        this.flowP.fill(0);
        this.flowU.fill(0);
        this.flowV.fill(0);
        this._flowIdle = true;
      }
      return;
    }
    this._flowIdle = false;
    const sub = this.flowSub;
    const dt = fullDt / sub;
    for (let s = 0; s < sub; s++) this._flowSubstep(dt);
    // 记录峰值（供 windAt 早退与 idle 判定）
    const u = this.flowU, v = this.flowV;
    let peak = 0;
    for (let gi = 0; gi < u.length; gi++) {
      const m = Math.abs(u[gi]);
      if (m > peak) peak = m;
    }
    for (let gi = 0; gi < v.length; gi++) {
      const m = Math.abs(v[gi]);
      if (m > peak) peak = m;
    }
    this.flowPeak = peak;
    if (peak < 0.05) this._flowDirty = false;
  }

  _flowSubstep(dt) {
    const gw = this.flowGw, gh = this.flowGh;
    const dx = this.flowDx;
    const c2 = this.flowC * this.flowC;
    const p = this.flowP, u = this.flowU, v = this.flowV;
    const uw = gw + 1;   // u 每行宽度
    const vw = gw;       // v 每行宽度

    // 1) 连续性：压力随散度变化（压缩→升压，膨胀→降压）
    const kDiv = c2 * dt / dx;
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        const gi = by * gw + bx;
        const du = u[by * uw + bx + 1] - u[by * uw + bx];
        const dv = v[(by + 1) * vw + bx] - v[by * vw + bx];
        p[gi] -= kDiv * (du + dv);
      }
    }

    // 2) 动量：速度由相邻块心的压力梯度驱动
    const kGrad = dt / dx;
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx <= gw; bx++) {
        const li = by * gw + Math.max(0, bx - 1);
        const ri = by * gw + Math.min(gw - 1, bx);
        u[by * uw + bx] -= kGrad * (p[ri] - p[li]);
      }
    }
    for (let by = 0; by <= gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        const ti = Math.min(gh - 1, Math.max(0, by - 1)) * gw + bx;
        const bi = Math.min(gh - 1, by) * gw + bx;
        v[by * vw + bx] -= kGrad * (p[bi] - p[ti]);
      }
    }

    // 3) 阻尼：空气吸收 + 开放边界。边界一列/行额外衰减，
    //    让波能"走出去"而不是在墙上反复反射
    const damp = Math.exp(-dt / 0.8);
    const edge = 0.55;
    // 压力场做一点邻域扩散：只杀网格尺度的棋盘振荡，
    // 对几个块宽的波包几乎无损
    const p2 = this._flowP2 || (this._flowP2 = new Float32Array(p.length));
    p2.set(p);
    const pd = 0.12;
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        const gi = by * gw + bx;
        let sum = p2[gi], cnt = 1;
        if (bx > 0) { sum += p2[gi - 1]; cnt++; }
        if (bx < gw - 1) { sum += p2[gi + 1]; cnt++; }
        if (by > 0) { sum += p2[gi - gw]; cnt++; }
        if (by < gh - 1) { sum += p2[gi + gw]; cnt++; }
        p[gi] = (p2[gi] + pd * (sum / cnt - p2[gi])) * damp;
      }
    }
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx <= gw; bx++) {
        const idx = by * uw + bx;
        u[idx] *= (bx === 0 || bx === gw) ? edge : 1;
      }
    }
    for (let by = 0; by <= gh; by++) {
      const rowDamp = (by === 0 || by === gh) ? edge : 1;
      for (let bx = 0; bx < gw; bx++) v[by * vw + bx] *= rowDamp;
    }

    // 4) 风扇动量源：放在阻尼之后，风扇才能持续顶住耗散
    this._applyFan(dt);
  }

  // 风扇：把设定风速当动量源注入流体场，与声学场联合演化。
  // 目标速度按形状掩码 + 方向模式在格坐标里算，写到交错网格的面上。
  _applyFan(dt) {
    const f = this.fan;
    if (!f || !(f.speed > 0) || !(f.r > 0)) return;
    const cs = this.rules.cell.size;
    const dx = this.flowDx;
    const gw = this.flowGw, gh = this.flowGh;
    const uw = gw + 1, vw = gw;
    const u = this.flowU, v = this.flowV;
    // 风扇中心/半径换算到块坐标（连续值）
    const cxb = (f.cx + 0.5) * cs / dx;
    const cyb = (f.cy + 0.5) * cs / dx;
    const rb = f.r * cs / dx;
    const fcx = f.cx + 0.5, fcy = f.cy + 0.5; // 格坐标中心
    const rr = Math.max(1e-4, f.r);
    const rInt = Math.round(rr);
    const k = 1 - Math.exp(-dt / (this.fanTau || 0.10)); // 把局部气流拉到目标速度的快慢
    const mode = f.mode || "out";
    // 复用的小数组，避免每次分配
    const tv = this._fanTmp || (this._fanTmp = [0, 0]);

    // 计算格坐标 (pxCell,pyCell) 处的目标风速（格/秒），返回是否在风扇内
    const target = (pxCell, pyCell) => {
      const ddx = pxCell - fcx, ddy = pyCell - fcy;
      const dist = Math.sqrt(ddx * ddx + ddy * ddy);
      // 范围完全交给 _shapeTest：圆形自己判半径，方形/十字要能吃到边角，
      // 所以这里不能再按半径先砍一刀
      if (!this._shapeTest(f.shape || "circle", Math.round(ddx), Math.round(ddy), rInt)) return false;
      if (mode === "in") {
        if (dist < 1e-6) { tv[0] = 0; tv[1] = 0; return true; }
        tv[0] = (-ddx / dist) * f.speed;
        tv[1] = (-ddy / dist) * f.speed;
      } else if (mode === "cw") {
        const s = f.speed * Math.min(1, dist / rr); // 越靠外越快，封顶设定风速
        const d = dist || 1;
        tv[0] = (-ddy / d) * s;
        tv[1] = (ddx / d) * s;
      } else if (mode === "ccw") {
        const s = f.speed * Math.min(1, dist / rr);
        const d = dist || 1;
        tv[0] = (ddy / d) * s;
        tv[1] = (-ddx / d) * s;
      } else { // out
        if (dist < 1e-6) { tv[0] = 0; tv[1] = 0; return true; }
        tv[0] = (ddx / dist) * f.speed;
        tv[1] = (ddy / dist) * f.speed;
      }
      return true;
    };

    const ux0 = Math.max(0, Math.floor(cxb - rb)), ux1 = Math.min(gw, Math.ceil(cxb + rb));
    const uy0 = Math.max(0, Math.floor(cyb - rb)), uy1 = Math.min(gh - 1, Math.ceil(cyb + rb));

    // 风扇区域内把声压泄掉：风扇是恒速源，不该在区域内憋出高压再向外辐射，
    // 否则风会糊到虚线范围以外，形状也就看不出来了
    const pc = this.flowP;
    for (let by = Math.max(0, Math.floor(cyb - rb)); by <= uy1; by++) {
      const pyCell = ((by + 0.5) * dx) / cs;
      for (let bx = Math.max(0, Math.floor(cxb - rb)); bx <= Math.min(gw - 1, Math.ceil(cxb + rb)); bx++) {
        const pxCell = ((bx + 0.5) * dx) / cs;
        if (!target(pxCell, pyCell)) continue;
        pc[by * gw + bx] *= 0.15;
      }
    }
    for (let by = uy0; by <= uy1; by++) {
      const pyCell = ((by + 0.5) * dx) / cs;
      for (let bx = ux0; bx <= ux1; bx++) {
        const pxCell = (bx * dx) / cs;
        if (!target(pxCell, pyCell)) continue;
        const idx = by * uw + bx;
        u[idx] += (tv[0] * cs - u[idx]) * k;
      }
    }

    const vx0 = Math.max(0, Math.floor(cxb - rb)), vx1 = Math.min(gw - 1, Math.ceil(cxb + rb));
    const vy0 = Math.max(0, Math.floor(cyb - rb)), vy1 = Math.min(gh, Math.ceil(cyb + rb));
    for (let by = vy0; by <= vy1; by++) {
      const pyCell = (by * dx) / cs;
      for (let bx = vx0; bx <= vx1; bx++) {
        const pxCell = ((bx + 0.5) * dx) / cs;
        if (!target(pxCell, pyCell)) continue;
        const idx = by * vw + bx;
        v[idx] += (tv[1] * cs - v[idx]) * k;
      }
    }

    this._flowDirty = true;
    this._flowIdle = false;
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
    this.water = new Float32Array(n);   // 每格含水量 0~1（与燃料状态并存的独立场）
    this.hasWater = false;
    const def = this.typeDefs[typeIndex];
    this.fuel.fill(def.fuelValue);
    this.fuelMax.fill(def.fuelValue);
    this.fuelType.fill(typeIndex);
  }

  // 载入一张已生成的地图。data 可以是：
  //   - { fuel, water }：fuel 为燃料层（0=空地，1..N=fuelTypes 键序+1），
  //     water 为可选的水层（每格 0~1，填海洋/湖泊用）
  //   - 纯 Uint8Array：旧形式，只有燃料层（兼容）
  // 要求先调用过 fillAll 或 clearAll 好让数组就位。
  loadMap(data) {
    if (!data || this.cells === undefined) return;
    const fuelLayer = data.fuel ? data.fuel : data;
    const waterLayer = data.water || null;
    this.clearAll();
    const w = this.width, h = this.height;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const ti = (fuelLayer[i] | 0) - 1;
        if (ti < 0 || ti >= this.typeKeys.length) {
          this.cells[i] = CELL_EMPTY; // 海/背景，不起火
          if (waterLayer) { this.water[i] = Math.max(this.water[i], waterLayer[i] || 0); }
          continue;
        }
        const def = this.typeDefs[ti];
        this.cells[i] = CELL_FUEL;
        this.fuelType[i] = ti;
        this.fuel[i] = this.fuelMax[i] = def.fuelValue;
        if (waterLayer && waterLayer[i]) { this.water[i] = Math.max(this.water[i], waterLayer[i]); }
      }
    }
    if (waterLayer) {
      for (let i = 0; i < this.water.length; i++) if (this.water[i] > 0) this.hasWater = true;
    }
  }

  clearAll() {
    if (!this.cells) return; // 构造期数组还没建，无须清理
    this.cells.fill(CELL_EMPTY);
    this.temp.fill(0);
    if (this.water) this.water.fill(0);
    this.hasWater = false;
    // 块级温度求解器状态与流体速度场一并清零，否则旧状态渗入下一局
    if (this.blockTemp) this.blockTemp.fill(0);
    if (this.blockNext) this.blockNext.fill(0);
    if (this.blockScratch) this.blockScratch.fill(0);
    if (this.blockResult) this.blockResult.fill(0);
    if (this.flowP) this.flowP.fill(0);
    if (this.flowU) this.flowU.fill(0);
    if (this.flowV) this.flowV.fill(0);
    this.flowPeak = 0;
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

  // 形状掩码：局部坐标 (dx,dy) 相对笔刷中心，r 为半径（格）
  // 所有形状都内切于以 r 为半径的圆，保证改动形状时不越界
  _shapeTest(shape, dx, dy, r) {
    switch (shape) {
      case "square":
        return Math.abs(dx) <= r && Math.abs(dy) <= r;
      case "diamond":
        return Math.abs(dx) + Math.abs(dy) <= r;
      case "triangle": {
        // 等腰三角形，尖角朝上：顶点 y=-r，底边 y=+r 宽 2r
        if (dy < -r || dy > r) return false;
        const half = ((dy + r) / (2 * r || 1)) * r;
        return Math.abs(dx) <= half;
      }
      case "invTriangle": {
        // 倒三角，尖角朝下
        if (dy < -r || dy > r) return false;
        const half = ((r - dy) / (2 * r || 1)) * r;
        return Math.abs(dx) <= half;
      }
      case "cross": {
        // 十字：臂宽取半径的 1/3，至少 1 格
        const w = Math.max(0, Math.round(r / 3));
        return (Math.abs(dx) <= w && Math.abs(dy) <= r) ||
               (Math.abs(dy) <= w && Math.abs(dx) <= r);
      }
      case "star": {
        // 五角星：极坐标星形边界，尖角半径 r、谷底半径 0.42r，一角朝上
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > r) return false;
        if (r <= 0) return dist === 0;
        const sector = (Math.PI * 2) / 5;
        let a = (Math.atan2(dy, dx) + Math.PI / 2) % sector;
        if (a < 0) a += sector;
        // s: 0 = 正对谷底，1 = 正对尖角
        const s = Math.abs(a - sector / 2) / (sector / 2);
        const inner = 0.42;
        const rr = r * (inner + (1 - inner) * s);
        return dist <= rr;
      }
      case "ring": {
        const dist = Math.sqrt(dx * dx + dy * dy);
        return dist <= r && dist >= r * 0.6;
      }
      default: // circle
        return dx * dx + dy * dy <= r * r;
    }
  }

  // 按形状遍历：shape 缺省为圆形，兼容原有调用
  forEachInShape(cx, cy, radius, shape, fn) {
    const r = Math.max(0, Math.floor(radius));
    const sh = shape || "circle";
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (!this._shapeTest(sh, dx, dy, r)) continue;
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue;
        fn(y * this.width + x);
      }
    }
  }

  // 笔刷统一入口：typeIndex 为燃料编号；ash 为灰烬；ashAir 为空中播撒
  brush(cx, cy, radius, typeIndex, shape) {
    if (typeIndex === "ash") { this.paintAsh(cx, cy, radius, shape); return; }
    if (typeIndex === "ashAir") { this.sprinkleAsh(cx, cy, radius, Math.max(2, radius * 2), shape); return; }
    const def = this.typeDefs[typeIndex];
    this.forEachInShape(cx, cy, radius, shape, i => {
      this.cells[i] = CELL_FUEL;
      this.fuelType[i] = typeIndex;
      this.fuel[i] = this.fuelMax[i] = def.fuelValue;
      this.heat[i] = 0;
    });
  }

  // 灰烬笔刷：地面直接放灰烬
  paintAsh(cx, cy, radius, shape) {
    this.forEachInShape(cx, cy, radius, shape, i => {
      this.cells[i] = CELL_ASH;
      this.heat[i] = 0;
      this.temp[i] = 0;
    });
  }

  // 浇水笔刷：往格子里累加含水量（0~1），顺带立即压一下温度。
  // 水是独立场，可以和燃料/灰烬/空地叠加——湿燃料烧不着，湿炸药会报废。
  paintWater(cx, cy, radius, shape) {
    const amt = (this.rules.water && this.rules.water.paintAmount) || 0.7;
    this.forEachInShape(cx, cy, radius, shape, i => {
      this.water[i] = Math.min(1, this.water[i] + amt);
      this.temp[i] *= 0.6;
    });
    this.hasWater = true;
  }

  // 在圆形范围内加水（降雨落地用），并顺手给燃烧中的格子降一点温
  addWaterRadius(cx, cy, radius, amt) {
    if (!this.water) return;
    const r = Math.max(0, Math.floor(radius));
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue;
        const i = y * this.width + x;
        this.water[i] = Math.min(1, this.water[i] + amt);
        this.temp[i] *= 0.85;
      }
    }
    this.hasWater = true;
  }

  // 空中播撒灰烬：生成飘落粒子，落点由风和重力决定
  sprinkleAsh(cx, cy, radius, count, shape) {
    const cs = this.rules.cell.size;
    const r = Math.max(0, Math.floor(radius));
    const sh = shape || "circle";
    let k = 0, guard = 0;
    while (k < count && guard++ < count * 20) {
      const a = this.rng() * Math.PI * 2;
      const d = Math.sqrt(this.rng()) * radius * cs;
      // 形状筛选：把采样点换算回格坐标做掩码判定
      const gdx = Math.round((Math.cos(a) * d) / cs);
      const gdy = Math.round((Math.sin(a) * d) / cs);
      if (!this._shapeTest(sh, gdx, gdy, r)) continue;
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
      k++;
    }
  }

  erase(cx, cy, radius, shape) {
    this.forEachInShape(cx, cy, radius, shape, i => {
      this.cells[i] = CELL_EMPTY;
      this.heat[i] = 0;
      this.temp[i] = 0;
    });
  }

  extinguish(cx, cy, radius, shape) {
    this.forEachInShape(cx, cy, radius, shape, i => {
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
    // 湿燃料点不着
    const block = (this.rules.water && this.rules.water.igniteBlock) || 0.18;
    if (this.water && this.water[i] > block) return false;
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

    // 爆炸气流：从声学求解器的交错网格上双线性取样
    // u 在块左界的面上（x=ux*dx，y 方向落在块心），v 同理转置
    if (this.flowPeak > 0.5 || this.fan) {
      const dx = this.flowDx;
      const gw = this.flowGw, gh = this.flowGh;
      const inv = 1 / rules.cell.size; // px/s -> 格/秒

      // u 场：(gw+1) x gh
      let fx = px / dx, fy = py / dx - 0.5;
      if (fx < 0) fx = 0; if (fx > gw) fx = gw;
      if (fy < 0) fy = 0; if (fy > gh - 1) fy = gh - 1;
      const ux0 = Math.min(gw - 1, Math.floor(fx)), ux1 = Math.min(gw, ux0 + 1);
      const uy0 = Math.min(gh - 1, Math.floor(fy)), uy1 = Math.min(gh - 1, uy0 + 1);
      const utx = Math.min(1, fx - ux0), uty = fy - uy0;
      const uw = gw + 1, u = this.flowU;
      const uVal = (u[uy0 * uw + ux0] * (1 - utx) + u[uy0 * uw + ux1] * utx) * (1 - uty)
                 + (u[uy1 * uw + ux0] * (1 - utx) + u[uy1 * uw + ux1] * utx) * uty;

      // v 场：gw x (gh+1)
      let gx = px / dx - 0.5, gy = py / dx;
      if (gx < 0) gx = 0; if (gx > gw - 1) gx = gw - 1;
      if (gy < 0) gy = 0; if (gy > gh) gy = gh;
      const vx0 = Math.min(gw - 1, Math.floor(gx)), vx1 = Math.min(gw - 1, vx0 + 1);
      const vy0 = Math.min(gh - 1, Math.floor(gy)), vy1 = Math.min(gh, vy0 + 1);
      const vtx = gx - vx0, vty = Math.min(1, gy - vy0);
      const vw = gw, v = this.flowV;
      const vVal = (v[vy0 * vw + vx0] * (1 - vtx) + v[vy0 * vw + vx1] * vtx) * (1 - vty)
                 + (v[vy1 * vw + vx0] * (1 - vtx) + v[vy1 * vw + vx1] * vtx) * vty;

      wx += uVal * inv;
      wy += vVal * inv;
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

    // 温度求解网格：每块 tempBlock 格（默认 4 格 = 16px）。
    // 原来固定 16 格（64px），一个燃烧格会把整块 64px 都拉成 1，
    // 温度显示是一格一格的大方块，"温度粒度"滑块再怎么调也细不下去。
    // 改细后由双线性插值铺回逐格，温度才能真正贴着火的形状走。
    const step = this.tempBlock || 4;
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

    // 块级合成风（供对流平流用）。温度块可能很密（4 格/块 = 2500 块），
    // 每块都调一次 windAt 太贵，所以先在 16 格（64px）粗网格上采样一次 windAt，
    // 再双线性铺到块网格——对流是缓变项，这样精度足够，开销从 O(块数) 降到 O(粗格数)。
    const cs = this.rules.cell.size;
    const wStep = 16;
    const cw = Math.ceil(w / wStep), ch = Math.ceil(h / wStep);
    if (!this.windCX || this.windCX.length !== cw * ch) {
      this.windCX = new Float32Array(cw * ch);
      this.windCY = new Float32Array(cw * ch);
    }
    const wcx = this.windCX, wcy = this.windCY;
    for (let j = 0; j < ch; j++) {
      const py = Math.min(h, (j + 0.5) * wStep);
      for (let i2 = 0; i2 < cw; i2++) {
        const px = Math.min(w, (i2 + 0.5) * wStep);
        const wv = this.windAt(px * cs, py * cs);
        wcx[j * cw + i2] = wv[0];
        wcy[j * cw + i2] = wv[1];
      }
    }
    if (!this.blockWindX || this.blockWindX.length !== gw * gh) {
      this.blockWindX = new Float32Array(gw * gh);
      this.blockWindY = new Float32Array(gw * gh);
    }
    const bwx = this.blockWindX, bwy = this.blockWindY;
    for (let by = 0; by < gh; by++) {
      const cgy = ((by + 0.5) * step) / wStep - 0.5;
      let j0 = Math.floor(cgy), ty = cgy - j0;
      if (j0 < 0) { j0 = 0; ty = 0; } else if (j0 > ch - 1) { j0 = ch - 1; ty = 0; }
      const j1 = Math.min(ch - 1, j0 + 1);
      for (let bx = 0; bx < gw; bx++) {
        const cgx = ((bx + 0.5) * step) / wStep - 0.5;
        let i0 = Math.floor(cgx), tx = cgx - i0;
        if (i0 < 0) { i0 = 0; tx = 0; } else if (i0 > cw - 1) { i0 = cw - 1; tx = 0; }
        const i1 = Math.min(cw - 1, i0 + 1);
        const gi = by * gw + bx;
        bwx[gi] = (wcx[j0 * cw + i0] * (1 - tx) + wcx[j0 * cw + i1] * tx) * (1 - ty)
                + (wcx[j1 * cw + i0] * (1 - tx) + wcx[j1 * cw + i1] * tx) * ty;
        bwy[gi] = (wcy[j0 * cw + i0] * (1 - tx) + wcy[j0 * cw + i1] * tx) * (1 - ty)
                + (wcy[j1 * cw + i0] * (1 - tx) + wcy[j1 * cw + i1] * tx) * ty;
      }
    }

    // 粗网格上扩散：低松弛迭代，热源块固定注入。
    // 扩散速度刻意放慢（松弛 0.12 + 每步 2 轮）：温度锋面以 ~2.4 块/秒推进，
    // 近火处形成稳定高温区，远处保持低温，梯度始终存在
    const rounds = 2;
    // 松弛系数按块大小反比放大：块越小，每块覆盖的格越少，必须让每步跨过的"格数"不变，
    // 否则温度锋面在细网格上会缩成一小圈。relax*step 保持常数 → 物理扩散速度不随分辨率变。
    const relax = Math.min(0.48, 0.12 * (16 / step));
    // 温度粒度可在运行时改，块数量会变；长度不一致就从头起算，避免 set 越界
    const prev = (this.blockResult && this.blockResult.length === gw * gh) ? this.blockResult : bn;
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

    // 块级梯度（供火风用）：相邻块差分，量级与原来 16 格块一致，
    // 于是火风强度不随温度分辨率变化。
    const k = this.fireWindScale;
    if (!this.blockGradX || this.blockGradX.length !== gw * gh) {
      this.blockGradX = new Float32Array(gw * gh);
      this.blockGradY = new Float32Array(gw * gh);
    }
    const bgx = this.blockGradX, bgy = this.blockGradY;
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        const gi = by * gw + bx;
        if (k <= 0) { bgx[gi] = 0; bgy[gi] = 0; continue; }
        bgx[gi] = (result[by * gw + Math.min(gw - 1, bx + 1)]
                 - result[by * gw + Math.max(0, bx - 1)]) * k * 5 / (2 * step);
        bgy[gi] = (result[Math.min(gh - 1, by + 1) * gw + bx]
                 - result[Math.max(0, by - 1) * gw + bx]) * k * 5 / (2 * step);
      }
    }

    // 上采样：每块的值直接铺满它覆盖的格区间（与聚合坐标一致）。
    // 温度场保留"温度粒度"给的块状分辨率，呈像素风小方块，不做平滑。
    // 块 b 覆盖 [b*step, (b+1)*step)，写入必须用同一区间，否则残余温度会漂移。
    for (let by = 0; by < gh; by++) {
      const py0 = by * step;
      const py1 = Math.min(h, py0 + step);
      for (let bx = 0; bx < gw; bx++) {
        const px0 = bx * step;
        const px1 = Math.min(w, px0 + step);
        const gi = by * gw + bx;
        const c = result[gi];
        const gxv = bgx[gi], gyv = bgy[gi];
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

    // 流体速度场步进（爆炸气流的传播/衰减由它自然演化）
    this._updateFlow(dt);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const s = cells[i];

        if (s === CELL_BURNING) {
          burning++;
          const def = typeDefs[this.fuelType[i]];

          // 含水够多的燃烧格先浇灭（爆炸物也来不及炸）
          const wcfg = rules.water || {};
          if (this.water && this.water[i] > (wcfg.extinguish != null ? wcfg.extinguish : 0.35)) {
            cells[i] = CELL_FUEL;
            heat[i] = 0;
            fuel[i] = this.fuelMax[i];
            temp[i] = Math.max(0, temp[i] * 0.4);
            this.water[i] = Math.max(0, this.water[i] - 0.4);
            continue;
          }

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

    // 水场演化：降温 / 灭火 / 湿燃料 / 浇透炸药 / 汽化（必须早于温度投影，
    // 让被水压下去的温度反映进本步的梯度与风场）
    if (this.hasWater) this._updateWater(dt);

    // 主扫描完成后投影温度场（含本步新热源），下一步的 windAt 查这份快照
    this._buildGradient(dt);

    this._blowAsh(dt, w, h);
    this._blowWater(dt);
    this._flowWater(dt);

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
      { w: bw, h: bh },
      // 汽水相变：蒸汽遇冷 → 雨；雨落地 → 给该处润一层水
      (p) => {
        const wcfg = rules.water || {};
        if (p.kind === "steam") {
          const gx = (p.x / cs) | 0, gy = (p.y / cs) | 0;
          const t = (gx >= 0 && gy >= 0 && gx < w && gy < h)
            ? this.temp[gy * w + gx] : 0;
          const condenseT = wcfg.condenseTemp != null ? wcfg.condenseTemp : 0.12;
          if ((t < condenseT && p.age > 0.3) || p.age > 2.4) {
            // 冷凝成雨：改向下落
            p.kind = "rain";
            p.grav = 70;
            p.vy = 15 + this.rng() * 25;
            p.vx *= 0.3;
            p.life = p.maxLife = 1.6;
            p.age = 0;
            p.rainT = 0;
          }
          return false;
        }
        if (p.kind === "rain") {
          p.rainT = (p.rainT || 0) + dt;
          const gx = (p.x / cs) | 0, gy = (p.y / cs) | 0;
          if (p.rainT > 0.8 || gy >= h - 1 || p.y >= bh) {
            if (gx >= 0 && gy >= 0 && gx < w && gy < h) {
              this.addWaterRadius(gx, gy, 1, 0.35);
            }
            return true; // 雨滴落地，移除
          }
        }
        return false;
      }
    );

    // 风扇开着时永远不算空闲（它持续供能）
    const idle = burning === 0 && preheat === 0 && this.flowPeak < 0.3
      && !this.fan && this.particles.list.length === 0;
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

  // 水场演化：降温 → 灭火/湿燃料/浇透炸药 → 高温汽化。
  // 水的相变（汽化、冷凝成雨）与强风搬运分别由 _spawnSteam、粒子相变和 _blowWater 负责。
  _updateWater(dt) {
    const water = this.water;
    if (!water) return;
    const cells = this.cells, heat = this.heat, fuel = this.fuel, fuelMax = this.fuelMax;
    const temp = this.temp, fuelType = this.fuelType, typeDefs = this.typeDefs;
    const cfg = this.rules.water || {};
    const coolK = cfg.coolFactor != null ? cfg.coolFactor : 2.0;
    const steamTemp = cfg.steamTemp != null ? cfg.steamTemp : 0.72;
    const igniteBlock = cfg.igniteBlock != null ? cfg.igniteBlock : 0.18;
    const ruinExp = cfg.ruinExplosive != null ? cfg.ruinExplosive : 0.4;
    const extinguish = cfg.extinguish != null ? cfg.extinguish : 0.35;
    let any = false;

    for (let i = 0; i < water.length; i++) {
      let wv = water[i];
      if (wv <= 0.001) continue;
      any = true;
      const s = cells[i];

      // 1) 降温：有水的格子温度按含水量衰减（水的高热容）
      if (temp[i] > 0) temp[i] *= Math.max(0, 1 - coolK * wv * dt);

      // 2) 灭火：燃烧格含水够多，直接被浇灭回未燃燃料
      if (s === CELL_BURNING) {
        if (wv > extinguish) {
          cells[i] = CELL_FUEL;
          heat[i] = 0;
          fuel[i] = fuelMax[i];
          temp[i] *= 0.4;
          water[i] = Math.max(0, wv - 0.4);
        }
        continue;
      }

      // 3) 湿预热格退火：含水够就点不起来，退回未燃燃料
      if (s === CELL_PREHEAT) {
        if (wv > igniteBlock) {
          cells[i] = CELL_FUEL;
          heat[i] = 0;
          water[i] = Math.max(0, wv - 0.2);
        }
        continue;
      }

      // 4) 浇透炸药：火药被水废掉，直接抹成空地（这个地区炸不了了）
      if (s === CELL_FUEL) {
        const def = typeDefs[fuelType[i]];
        if (def && def.explosive && wv > ruinExp) {
          cells[i] = CELL_EMPTY;
          continue;
        }
      }

      // 5) 高温汽化：水吸热变蒸汽（带走上限潜热），升空后由粒子系统追踪冷凝
      if (temp[i] > steamTemp && wv > 0.05) {
        water[i] = Math.max(0, wv - Math.min(wv, 0.14 * (1 + (temp[i] - steamTemp))));
        temp[i] = Math.max(0, temp[i] - 0.12);
        this._spawnSteam(i);
      }
    }
    this.hasWater = any;
  }

  // 在格 i 处生成一颗蒸汽粒子（上升，遇冷由粒子相变转成雨）
  _spawnSteam(i) {
    const cs = this.rules.cell.size;
    const x = i % this.width, y = (i / this.width) | 0;
    this.particles.spawn({
      x: (x + this.rng()) * cs,
      y: (y + this.rng()) * cs,
      vx: (this.rng() - 0.5) * 12,
      vy: -16 - this.rng() * 14,
      grav: -26, drag: 0.5, windK: 1.5,
      life: 4, maxLife: 4,
      kind: "steam",
      color: null,
      size: 3,
      phase: "steam"
    });
  }

  // 强风搬水：合成风速超过阈值时把水往风向的下游格子挪一点。
  // 用增量缓冲，避免就地搬水顺着风向无限传递（一步之内跨很多格）。
  _blowWater(dt) {
    if (!this.hasWater || !this.water) return;
    const cfg = this.rules.water || {};
    const threshold = cfg.blowSpeed != null ? cfg.blowSpeed : 16;
    if (threshold <= 0) return;
    const w = this.width, h = this.height;
    const cs = this.rules.cell.size;
    const water = this.water;
    if (!this._waterDelta || this._waterDelta.length !== water.length) {
      this._waterDelta = new Float32Array(water.length);
    }
    const delta = this._waterDelta;
    delta.fill(0);
    let moved = false;
    for (let i = 0; i < water.length; i++) {
      const wv = water[i];
      if (wv <= 0.05) continue;
      const x = i % w, y = (i / w) | 0;
      const wind = this.windAt(x * cs, y * cs);
      const speed = Math.sqrt(wind[0] * wind[0] + wind[1] * wind[1]);
      if (speed < threshold) continue;
      // 分量太小的轴不算方向（避免 cos(90°) 的 1e-15 噪声被 Math.sign 放大成 -1，
      // 把本该横向搬的水斜着搬走）
      const eps = speed * 0.1;
      const dx = Math.abs(wind[0]) > eps ? Math.sign(wind[0]) : 0;
      const dy = Math.abs(wind[1]) > eps ? Math.sign(wind[1]) : 0;
      if (!dx && !dy) continue;
      const nx = Math.max(0, Math.min(w - 1, x + dx));
      const ny = Math.max(0, Math.min(h - 1, y + dy));
      const ni = ny * w + nx;
      if (ni === i) continue;
      const move = wv * 0.4;
      delta[i] -= move;
      delta[ni] += move;
      moved = true;
    }
    if (moved) {
      for (let i = 0; i < water.length; i++) {
        if (delta[i] === 0) continue;
        water[i] = Math.max(0, Math.min(1, water[i] + delta[i]));
      }
    }
  }

  // 超级简化的水流：每个有水格向"更干"的四邻推一点水，实现液面找平 + 向外摊开。
  // 俯视图没有高度场，就不做"往低处流"，只按含水量差做扩散；水太薄（< MIN）就停住，
  // 免得一点点水慢慢铺满整张图。用增量缓冲，避免一步之内顺着邻格传很远。
  _flowWater(dt) {
    if (!this.hasWater || !this.water) return;
    const water = this.water;
    const w = this.width, h = this.height;
    if (!this._waterFlowDelta || this._waterFlowDelta.length !== water.length) {
      this._waterFlowDelta = new Float32Array(water.length);
    }
    const delta = this._waterFlowDelta;
    delta.fill(0);
    const RATE = 0.5;    // 水位差每步被搬运的比例
    const MIN = 0.12;    // 含水低于此值视为薄水膜，停止流动
    const DIFF = 0.04;   // 水位差小于此值不流
    let moved = false;
    for (let i = 0; i < water.length; i++) {
      const wv = water[i];
      if (wv <= MIN) continue;
      const x = i % w, y = (i / w) | 0;
      for (let k = 0; k < 4; k++) {
        let ni = -1;
        if (k === 0) { if (y > 0) ni = i - w; }
        else if (k === 1) { if (y < h - 1) ni = i + w; }
        else if (k === 2) { if (x > 0) ni = i - 1; }
        else { if (x < w - 1) ni = i + 1; }
        if (ni < 0) continue;
        const d = wv - water[ni];
        if (d <= DIFF) continue;
        let amt = d * RATE * 0.25;
        const cap = wv * 0.2;   // 单格单步最多搬走自己 20%，防止一步抽干
        if (amt > cap) amt = cap;
        if (amt <= 0) continue;
        delta[i] -= amt;
        delta[ni] += amt;
        moved = true;
      }
    }
    if (moved) {
      for (let i = 0; i < water.length; i++) {
        if (delta[i] === 0) continue;
        water[i] = Math.max(0, Math.min(1, water[i] + delta[i]));
      }
      this.hasWater = true;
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
      // 声学模型里爆炸只是压力脉冲的注入源，
      // 传播距离由声速决定，不再需要"作用半径"参数
      this._injectBlast(ex, ey, def.gust, R * cs * 0.9);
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
      // 被水浇透的格子（含炸药）不会响应冲击波点火
      if (this.water && this.water[i] > ((this.rules.water && this.rules.water.igniteBlock) || 0.18)) return;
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
        // 湿燃料不会被点着（水是一道天然防火带）
        if (this.water && this.water[ni] > ((this.rules.water && this.rules.water.igniteBlock) || 0.18)) continue;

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
