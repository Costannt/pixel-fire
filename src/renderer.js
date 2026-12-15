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

    if (sim.water && sim.hasWater) this.renderWater(sim);
    if (this.showTemp) this.renderTemp(sim);
    if (this.showWind) this.renderWind(sim);
    this.renderParticles(sim);
  }

  // 水：半透明蓝覆盖。含水量越高越不透明，深水带一点高光点。
  renderWater(sim) {
    const water = sim.water;
    if (!water) return;
    const ctx = this.ctx, cs = this.cellSize;
    for (let y = 0; y < sim.height; y++) {
      for (let x = 0; x < sim.width; x++) {
        const w = water[y * sim.width + x];
        if (w < 0.05) continue;
        const a = Math.min(0.82, 0.28 + w * 0.5);
        ctx.fillStyle = "rgba(64,148,232," + a.toFixed(2) + ")";
        ctx.fillRect(x * cs, y * cs, cs, cs);
        if (w > 0.7) {
          ctx.fillStyle = "rgba(170,215,250,0.55)";
          ctx.fillRect(x * cs + 1, y * cs + 1, Math.max(1, cs - 2), 1);
        }
      }
    }
  }

  // 风扇范围：虚线轮廓（形状跟随笔刷），随光标移动
  renderFan(fan) {
    if (!fan) return;
    const ctx = this.ctx, cs = this.cellSize;
    const cx = (fan.cx + 0.5) * cs, cy = (fan.cy + 0.5) * cs;
    const rPx = fan.r * cs;
    if (!(rPx > 0)) return;
    const shape = fan.shape || "circle";

    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(130,215,255,0.95)";
    ctx.beginPath();
    if (shape === "circle") {
      ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
    } else if (shape === "ring") {
      ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
      ctx.moveTo(cx + rPx * 0.6, cy);
      ctx.arc(cx, cy, rPx * 0.6, 0, Math.PI * 2, true);
    } else {
      const pts = this._shapeOutline(shape, rPx, cs);
      if (pts && pts.length) {
        ctx.moveTo(cx + pts[0][0], cy + pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(cx + pts[i][0], cy + pts[i][1]);
        ctx.closePath();
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    // 中心点，方便看清风扇锚在哪
    ctx.fillStyle = "rgba(130,215,255,0.95)";
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 形状轮廓顶点（相对中心，像素）。与 simulation._shapeTest 保持一致
  _shapeOutline(shape, r, cs) {
    const w = Math.max(cs, Math.round((r / cs) / 3) * cs); // 十字臂半宽
    switch (shape) {
      case "square":
        return [[-r, -r], [r, -r], [r, r], [-r, r]];
      case "diamond":
        return [[0, -r], [r, 0], [0, r], [-r, 0]];
      case "triangle":
        return [[0, -r], [r, r], [-r, r]];
      case "invTriangle":
        return [[-r, -r], [r, -r], [0, r]];
      case "cross":
        return [
          [w, -r], [w, -w], [r, -w], [r, w], [w, w], [w, r],
          [-w, r], [-w, w], [-r, w], [-r, -w], [-w, -w], [-w, -r]
        ];
      case "star": {
        const pts = [];
        for (let i = 0; i < 10; i++) {
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const rr = i % 2 === 0 ? r : r * 0.42;
          pts.push([Math.cos(a) * rr, Math.sin(a) * rr]);
        }
        return pts;
      }
      default:
        return null;
    }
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
      } else if (p.kind === "steam") {
        // 蒸汽：偏白的半透明，随寿命淡出
        ctx.fillStyle = "rgba(225,238,246," + (alpha * 0.55).toFixed(3) + ")";
      } else if (p.kind === "rain") {
        // 雨滴：淡蓝
        ctx.fillStyle = "rgba(120,180,240," + (0.5 + alpha * 0.4).toFixed(3) + ")";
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
