// 渲染层，只负责把网格画到 Canvas
class FireRenderer {
  constructor(canvas, cellSize) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.cellSize = cellSize;
    this.ctx.imageSmoothingEnabled = false;
    this.palettes = null;
  }

  // fire 为三档燃烧色（燃料多到少），preheat 为预热色
  buildPalettes(fireRGB, fuelRGB) {
    const fuelShades = [];
    for (let v = 0; v < 5; v++) {
      const k = 0.82 + v * 0.09;
      fuelShades.push(rgbStr(fuelRGB[0] * k, fuelRGB[1] * k, fuelRGB[2] * k));
    }
    const ashShades = [];
    for (let v = 0; v < 3; v++) {
      const g = 52 + v * 10;
      ashShades.push(rgbStr(g, g, g));
    }
    this.palettes = { fuelShades, ashShades, fireRGB };
  }

  render(sim) {
    const ctx = this.ctx, cs = this.cellSize;
    const w = sim.width, h = sim.height;
    const cells = sim.cells, fuel = sim.fuel, fuelMax = sim.fuelMax;
    const pal = this.palettes;
    const [r1, g1, b1] = pal.fireRGB;

    for (let y = 0; y < h; y++) {
      const py = y * cs;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let color;
        switch (cells[i]) {
          case CELL_FUEL:
            color = pal.fuelShades[(x * 31 + y * 17) % 5];
            break;
          case CELL_PREHEAT:
            color = rgbStr(r1 * 0.3, g1 * 0.3, b1 * 0.3);
            break;
          case CELL_BURNING: {
            const t = fuel[i] / fuelMax[i];
            // 剩余燃料多则亮色，少则暗色
            const k = t > 0.6 ? 1 : t > 0.3 ? 0.55 : 0.22;
            color = rgbStr(r1 * k, g1 * k, b1 * k);
            break;
          }
          case CELL_ASH:
            color = pal.ashShades[(x * 13 + y * 7) % 3];
            break;
          default:
            color = "#000";
        }
        ctx.fillStyle = color;
        ctx.fillRect(x * cs, py, cs, cs);
      }
    }
  }
}

function rgbStr(r, g, b) {
  return "rgb(" + Math.round(r) + "," + Math.round(g) + "," + Math.round(b) + ")";
}
