// 渲染层，只负责把网格画到 Canvas
class FireRenderer {
  constructor(canvas, cellSize) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.cellSize = cellSize;
    this.ctx.imageSmoothingEnabled = false;
    this.fireRGB = [255, 223, 61];
    this.showWind = false;    // 风场显示开关
    this.showTemp = false;    // 温度场显示开关
    this.tempGranularity = 1; // 温度显示粒度（格/块）
  }

  setFireStyle(rgb) {
    this.fireRGB = rgb;
  }

  // 每种燃料一套基色，缺省回退灰色
  buildFuelPalettes(fuelRGBs) {
    this.fuelShades = fuelRGBs.map(rgb => {
      const c = rgb || [90, 90, 90];
      const shades = [];
      for (let v = 0; v < 5; v++) {
        const k = 0.82 + v * 0.09;
        shades.push(rgbStr(c[0] * k, c[1] * k, c[2] * k));
      }
      return shades;
    });
    this.ashShades = [];
    for (let v = 0; v < 3; v++) {
      const g = 52 + v * 10;
      this.ashShades.push(rgbStr(g, g, g));
    }
  }

  render(sim) {
    const ctx = this.ctx, cs = this.cellSize;
    const w = sim.width, h = sim.height;
    const cells = sim.cells, fuel = sim.fuel, fuelMax = sim.fuelMax;
    const types = sim.fuelType;
    const [r1, g1, b1] = this.fireRGB;

    for (let y = 0; y < h; y++) {
      const py = y * cs;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let color;
        switch (cells[i]) {
          case CELL_EMPTY:
            color = "#14161a";
            break;
          case CELL_FUEL:
            color = (this.fuelShades[types[i]] || this.fuelShades[0])[(x * 31 + y * 17) % 5];
            break;
          case CELL_PREHEAT:
            color = rgbStr(r1 * 0.3, g1 * 0.3, b1 * 0.3);
            break;
          case CELL_BURNING: {
            const t = fuel[i] / fuelMax[i];
            const k = t > 0.6 ? 1 : t > 0.3 ? 0.55 : 0.22;
            color = rgbStr(r1 * k, g1 * k, b1 * k);
            break;
          }
          case CELL_ASH:
            color = this.ashShades[(x * 13 + y * 7) % 3];
            break;
          default:
            color = "#000";
        }
        ctx.fillStyle = color;
        ctx.fillRect(x * cs, py, cs, cs);
      }
    }

    if (this.showTemp) this.renderTemp(sim);
    if (this.showWind) this.renderWind(sim);
    this.renderParticles(sim);
  }

  // 粒子渲染
  renderParticles(sim) {
    const ctx = this.ctx;
    for (const p of sim.particles.list) {
      const alpha = Math.max(0, Math.min(1, p.life / p.maxLife));
      if (p.kind === "smoke") {
        ctx.fillStyle = "rgba(150,150,150," + (alpha * 0.35).toFixed(3) + ")";
      } else if (p.kind === "falling_ash") {
        // 下落灰烬不随寿命淡出，保持实体感
        ctx.fillStyle = "rgba(120,115,110,0.9)";
      } else {
        ctx.fillStyle = rgba(p.color, alpha);
      }
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
  }

  // 温度覆盖：蓝(冷) -> 青 -> 黄 -> 红(热) 四段色带，对比艳丽
  // tempGranularity：显示粒度（每块边长占的格子数），1 = 逐格，越大越粗
  renderTemp(sim) {
    const ctx = this.ctx, cs = this.cellSize;
    const temp = sim.temp;
    // 预生成 32 级色带查表
    if (!this._tempLut) {
      this._tempLut = [];
      for (let i = 0; i < 32; i++) {
        const t = i / 31;
        let r, g, b;
        if (t < 1 / 3) {
          // 深蓝 -> 青
          const u = t * 3;
          r = 20; g = 40 + u * 160; b = 140 + u * 60;
        } else if (t < 2 / 3) {
          // 青 -> 黄
          const u = (t - 1 / 3) * 3;
          r = 20 + u * 235; g = 200 - u * 30; b = 200 - u * 185;
        } else {
          // 黄 -> 红
          const u = (t - 2 / 3) * 3;
          r = 255; g = 170 - u * 130; b = 15;
        }
        this._tempLut.push({ r: r | 0, g: g | 0, b: b | 0 });
      }
    }
    const lut = this._tempLut;
    const g = Math.max(1, this.tempGranularity | 0);
    for (let y = 0; y < sim.height; y += g) {
      for (let x = 0; x < sim.width; x += g) {
        // 按块取中心格温度；粒度 1 时就是逐格
        const cx = Math.min(sim.width - 1, x + ((g - 1) >> 1));
        const cy = Math.min(sim.height - 1, y + ((g - 1) >> 1));
        const t = temp[cy * sim.width + cx];
        if (t < 0.03) continue;
        const e = lut[Math.min(31, (Math.min(1, t) * 31) | 0)];
        // 低温半透明蓝，高温不透明红
        const a = 0.45 + Math.min(1, t) * 0.45;
        ctx.fillStyle = "rgba(" + e.r + "," + e.g + "," + e.b + "," + a.toFixed(2) + ")";
        // 像素尺寸随粒度放大（留 1px 缝隙便于分辨块结构）
        const px = Math.max(1, g * cs - (g > 1 ? 1 : 0));
        ctx.fillRect(x * cs, y * cs, px, px);
      }
    }
  }

  // 风场覆盖：逐点查询合成风场（基础风+火风+气流+随机气流），按局地矢量画箭头
  renderWind(sim) {
    const ctx = this.ctx;
    const rules = sim.rules;
    const cs = rules.cell.size;
    const gap = 40;

    for (let ay = gap / 2; ay < this.canvas.height; ay += gap) {
      for (let ax = gap / 2; ax < this.canvas.width; ax += gap) {
        const w = sim.windAt(ax, ay);
        const mag = Math.hypot(w[0], w[1]);
        if (mag < 0.3) continue;
        const scale = 4; // 格/秒 -> 像素
        const len = Math.min(gap * 0.9, 4 + mag * scale);
        const dx = (w[0] / mag) * len;
        const dy = (w[1] / mag) * len;
        const ex = ax + dx, ey = ay + dy;

        const alpha = Math.min(0.75, 0.2 + mag / rules.wind.maxSpeed * 0.5);
        ctx.strokeStyle = "rgba(140,190,255," + alpha.toFixed(2) + ")";
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = 2;

        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        const ang = Math.atan2(dy, dx);
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - 6 * Math.cos(ang - 0.5), ey - 6 * Math.sin(ang - 0.5));
        ctx.lineTo(ex - 6 * Math.cos(ang + 0.5), ey - 6 * Math.sin(ang + 0.5));
        ctx.closePath();
        ctx.fill();
      }
    }
  }
}

function rgbStr(r, g, b) {
  return "rgb(" + Math.round(r) + "," + Math.round(g) + "," + Math.round(b) + ")";
}

function rgba(colorStr, alpha) {
  // "rgb(r,g,b)" -> "rgba(r,g,b,a)"
  return colorStr.replace("rgb(", "rgba(").replace(")", "," + alpha.toFixed(3) + ")");
}
