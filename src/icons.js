// 物品图标：用 Canvas 画简单的像素贴图。
// 工具栏每个槽位放一个，选中物品后光标跟随的也是这张贴图。
// 所有绘制都按 size×size 的逻辑尺寸、以比例坐标作图，方便同一套图在
// 不同大小（槽位 26px、光标 30px）下复用。

// 画一个比例矩形：x/y/w/h 均为 0~1 的比例
function _iconRect(c, x, y, w, h, color, s) {
  c.fillStyle = color;
  c.fillRect(x * s, y * s, w * s, h * s);
}

const ITEM_ICON_PAINTERS = {
  // 火苗：橙外焰 + 黄内焰
  ignite(c, s) {
    c.fillStyle = "#ff8a1e";
    c.beginPath();
    c.moveTo(0.5 * s, 0.05 * s);
    c.bezierCurveTo(0.84 * s, 0.30 * s, 0.82 * s, 0.62 * s, 0.68 * s, 0.82 * s);
    c.bezierCurveTo(0.60 * s, 0.94 * s, 0.40 * s, 0.94 * s, 0.32 * s, 0.82 * s);
    c.bezierCurveTo(0.18 * s, 0.62 * s, 0.16 * s, 0.30 * s, 0.5 * s, 0.05 * s);
    c.fill();
    c.fillStyle = "#ffe14a";
    c.beginPath();
    c.moveTo(0.5 * s, 0.36 * s);
    c.bezierCurveTo(0.66 * s, 0.52 * s, 0.64 * s, 0.72 * s, 0.5 * s, 0.84 * s);
    c.bezierCurveTo(0.36 * s, 0.72 * s, 0.34 * s, 0.52 * s, 0.5 * s, 0.36 * s);
    c.fill();
  },

  // 草地：三根草叶
  grass(c, s) {
    _iconRect(c, 0.08, 0.86, 0.84, 0.10, "#2f7a28", s);
    c.strokeStyle = "#3f9a34";
    c.lineWidth = Math.max(1, s * 0.10);
    c.lineCap = "round";
    const blades = [[0.26, 0.86, 0.20, 0.28], [0.5, 0.86, 0.52, 0.16], [0.74, 0.86, 0.82, 0.32]];
    for (const [x1, y1, x2, y2] of blades) {
      c.beginPath();
      c.moveTo(x1 * s, y1 * s);
      c.quadraticCurveTo((x1 + 0.06) * s, (y1 - 0.15) * s, x2 * s, y2 * s);
      c.stroke();
    }
    _iconRect(c, 0.44, 0.60, 0.10, 0.10, "#57c247", s);
  },

  // 灌木：圆润绿丛 + 亮点
  shrub(c, s) {
    _iconRect(c, 0.08, 0.86, 0.84, 0.10, "#2f6b2a", s);
    c.fillStyle = "#3f8a34";
    c.beginPath();
    c.arc(0.36 * s, 0.62 * s, 0.22 * s, 0, Math.PI * 2);
    c.arc(0.64 * s, 0.62 * s, 0.22 * s, 0, Math.PI * 2);
    c.arc(0.5 * s, 0.46 * s, 0.24 * s, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "#5cb84a";
    c.beginPath();
    c.arc(0.40 * s, 0.46 * s, 0.07 * s, 0, Math.PI * 2);
    c.arc(0.60 * s, 0.56 * s, 0.06 * s, 0, Math.PI * 2);
    c.fill();
  },

  // 林地：深绿针叶树 + 树干
  forest(c, s) {
    _iconRect(c, 0.44, 0.68, 0.12, 0.26, "#6b4a2a", s);
    c.fillStyle = "#1f6b33";
    c.beginPath();
    c.moveTo(0.5 * s, 0.06 * s);
    c.lineTo(0.84 * s, 0.44 * s);
    c.lineTo(0.16 * s, 0.44 * s);
    c.closePath();
    c.fill();
    c.fillStyle = "#2c8a44";
    c.beginPath();
    c.moveTo(0.5 * s, 0.30 * s);
    c.lineTo(0.88 * s, 0.70 * s);
    c.lineTo(0.12 * s, 0.70 * s);
    c.closePath();
    c.fill();
  },

  // 小型炸药：红色药柱 + 引线
  explosive(c, s) {
    _iconRect(c, 0.36, 0.42, 0.28, 0.48, "#d63a2e", s);
    _iconRect(c, 0.36, 0.54, 0.28, 0.08, "#f0f0f0", s);
    _iconRect(c, 0.36, 0.72, 0.28, 0.08, "#f0f0f0", s);
    c.strokeStyle = "#c9a227";
    c.lineWidth = Math.max(1, s * 0.07);
    c.beginPath();
    c.moveTo(0.50 * s, 0.42 * s);
    c.quadraticCurveTo(0.74 * s, 0.30 * s, 0.68 * s, 0.14 * s);
    c.stroke();
    _iconRect(c, 0.62, 0.06, 0.14, 0.14, "#ffcf3d", s);
  },

  // 重型炸药：红箱 + 白带 + 引信
  tnt(c, s) {
    _iconRect(c, 0.16, 0.34, 0.68, 0.54, "#b8281f", s);
    _iconRect(c, 0.16, 0.44, 0.68, 0.12, "#f2f2f2", s);
    _iconRect(c, 0.24, 0.46, 0.12, 0.09, "#b8281f", s);
    _iconRect(c, 0.42, 0.46, 0.12, 0.09, "#b8281f", s);
    _iconRect(c, 0.60, 0.46, 0.12, 0.09, "#b8281f", s);
    c.strokeStyle = "#c9a227";
    c.lineWidth = Math.max(1, s * 0.07);
    c.beginPath();
    c.moveTo(0.68 * s, 0.34 * s);
    c.quadraticCurveTo(0.86 * s, 0.24 * s, 0.80 * s, 0.10 * s);
    c.stroke();
  },

  // 烟花：彩色放射
  fireworks(c, s) {
    const cx = 0.5 * s, cy = 0.5 * s;
    const cols = ["#ff5a64", "#ffd23c", "#46d16e", "#4aa8ff", "#c878ff", "#ff8ad0"];
    c.lineWidth = Math.max(1, s * 0.07);
    c.lineCap = "round";
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      c.strokeStyle = cols[i % cols.length];
      c.beginPath();
      c.moveTo(cx + Math.cos(a) * 0.08 * s, cy + Math.sin(a) * 0.08 * s);
      c.lineTo(cx + Math.cos(a) * 0.42 * s, cy + Math.sin(a) * 0.42 * s);
      c.stroke();
    }
    c.fillStyle = "#fff4c2";
    c.beginPath();
    c.arc(cx, cy, 0.07 * s, 0, Math.PI * 2);
    c.fill();
  },

  // 灰烬：灰色小丘 + 斑点
  ash(c, s) {
    _iconRect(c, 0.06, 0.82, 0.88, 0.12, "#3a3a3a", s);
    c.fillStyle = "#6f6a63";
    c.beginPath();
    c.moveTo(0.10 * s, 0.84 * s);
    c.quadraticCurveTo(0.5 * s, 0.40 * s, 0.90 * s, 0.84 * s);
    c.fill();
    _iconRect(c, 0.38, 0.66, 0.10, 0.09, "#8a857d", s);
    _iconRect(c, 0.56, 0.70, 0.09, 0.08, "#5a5650", s);
    _iconRect(c, 0.30, 0.74, 0.07, 0.06, "#5a5650", s);
  },

  // 空播灰烬：小丘 + 上方飘散颗粒
  ashAir(c, s) {
    _iconRect(c, 0.06, 0.84, 0.88, 0.10, "#3a3a3a", s);
    c.fillStyle = "#6f6a63";
    c.beginPath();
    c.moveTo(0.12 * s, 0.86 * s);
    c.quadraticCurveTo(0.5 * s, 0.56 * s, 0.88 * s, 0.86 * s);
    c.fill();
    _iconRect(c, 0.24, 0.30, 0.10, 0.10, "#8a857d", s);
    _iconRect(c, 0.52, 0.18, 0.09, 0.09, "#8a857d", s);
    _iconRect(c, 0.72, 0.34, 0.08, 0.08, "#5a5650", s);
    _iconRect(c, 0.42, 0.40, 0.07, 0.07, "#5a5650", s);
  },

  // 水：蓝色水滴 + 高光
  water(c, s) {
    c.fillStyle = "#3d8ce0";
    c.beginPath();
    c.moveTo(0.5 * s, 0.08 * s);
    c.bezierCurveTo(0.84 * s, 0.46 * s, 0.80 * s, 0.84 * s, 0.5 * s, 0.90 * s);
    c.bezierCurveTo(0.20 * s, 0.84 * s, 0.16 * s, 0.46 * s, 0.5 * s, 0.08 * s);
    c.fill();
    c.fillStyle = "#a9d4f7";
    c.beginPath();
    c.arc(0.40 * s, 0.60 * s, 0.09 * s, 0, Math.PI * 2);
    c.fill();
  },

  // 橡皮擦：斜放的两色橡皮
  erase(c, s) {
    c.save();
    c.translate(0.5 * s, 0.56 * s);
    c.rotate(-0.35);
    c.fillStyle = "#f2a6c0";
    c.fillRect(-0.30 * s, -0.22 * s, 0.60 * s, 0.32 * s);
    c.fillStyle = "#3a3f47";
    c.fillRect(-0.30 * s, 0.10 * s, 0.60 * s, 0.16 * s);
    c.fillStyle = "#ffffff";
    c.fillRect(-0.30 * s, -0.22 * s, 0.60 * s, 0.05 * s);
    c.restore();
  },

  // 灭火器：红色罐体 + 黄标 + 喷管
  extinguish(c, s) {
    _iconRect(c, 0.34, 0.38, 0.32, 0.50, "#d92b2b", s);
    _iconRect(c, 0.40, 0.24, 0.20, 0.16, "#e6e6e6", s);
    _iconRect(c, 0.34, 0.52, 0.32, 0.10, "#f2c94c", s);
    _iconRect(c, 0.44, 0.18, 0.06, 0.08, "#9aa0a6", s);
    c.strokeStyle = "#c3c9d0";
    c.lineWidth = Math.max(1, s * 0.07);
    c.beginPath();
    c.moveTo(0.50 * s, 0.22 * s);
    c.lineTo(0.72 * s, 0.10 * s);
    c.stroke();
    _iconRect(c, 0.68, 0.05, 0.12, 0.10, "#c3c9d0", s);
  },

  // 风扇：外圈 + 三片扇叶 + 轮毂
  fan(c, s) {
    const cx = 0.5 * s, cy = 0.5 * s;
    c.strokeStyle = "#7fbfe6";
    c.lineWidth = Math.max(1, s * 0.06);
    c.beginPath();
    c.arc(cx, cy, 0.42 * s, 0, Math.PI * 2);
    c.stroke();
    c.fillStyle = "#a9d6f0";
    for (let i = 0; i < 3; i++) {
      c.save();
      c.translate(cx, cy);
      c.rotate((i / 3) * Math.PI * 2);
      c.beginPath();
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.16 * s, -0.30 * s, 0.02 * s, -0.38 * s);
      c.quadraticCurveTo(-0.14 * s, -0.20 * s, 0, 0);
      c.fill();
      c.restore();
    }
    c.fillStyle = "#e8eef4";
    c.beginPath();
    c.arc(cx, cy, 0.09 * s, 0, Math.PI * 2);
    c.fill();
  }
};

// 把某个物品的图标画到 ctx 上（先清空 size×size 区域）
function paintIcon(ctx, key, size) {
  ctx.clearRect(0, 0, size, size);
  const fn = ITEM_ICON_PAINTERS[key];
  if (fn) {
    try {
      fn(ctx, size);
    } catch (e) {
      // 图标只是装饰，画挂了也不能让主循环崩
      console.warn("图标绘制失败:", key, e);
    }
  }
}

// 光标贴图：图标 + 中心十字准星，方便看清落点
function paintCursorIcon(ctx, key, size) {
  paintIcon(ctx, key, size);
  ctx.strokeStyle = "rgba(0,0,0,0.55)";
  ctx.lineWidth = 1;
  const c = size / 2;
  ctx.beginPath();
  ctx.moveTo(c, c - 6); ctx.lineTo(c, c + 6);
  ctx.moveTo(c - 6, c); ctx.lineTo(c + 6, c);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.beginPath();
  ctx.moveTo(c, c - 5); ctx.lineTo(c, c + 5);
  ctx.moveTo(c - 5, c); ctx.lineTo(c + 5, c);
  ctx.stroke();
}
