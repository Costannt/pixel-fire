// 地图与地形生成：把一张地图渲染成每个格子的燃料类型，并可选地填充水（海洋/湖泊）。
// 生成函数返回 { fuel: Uint8Array, water?: Float32Array }；
//   fuel[i] = 0（空地背景）或 1..N（rules.fuelTypes 键序 + 1）
//   water[i] = 0~1，可选，填给海洋/湖泊
// 由 sim.loadMap(data) 写入。新增地图只需在 MAPS 里加一项。

// ---- 噪声工具（海岸线扰动 / 随机地形）----
function makeValueNoise(seed) {
  const hash = (x, y) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + seed) | 0;
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967296;
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = smooth(x - xi), yf = smooth(y - yi);
    const a = hash(xi, yi), b = hash(xi + 1, yi);
    const c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * xf + (c - a + (a - b - c + d) * xf) * yf;
  };
}
function makeFbm(seed, octaves = 4) {
  const base = makeValueNoise(seed | 0);
  return (x, y) => {
    let amp = 0.5, freq = 1, sum = 0, norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += base(x * freq, y * freq) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / norm;
  };
}

// ---- 地图采样（主体）----
// 返回 { fuel, water }。cfg 支持：
//   density(ux, uy, fbm) -> 0~1 密度（经阈值转燃料）
//   levels         阈值分段（见 applyLevels）
//   waterOf(ux, uy) -> 0/1，是否水（可选；陆地外空白区域若提供则填水）
//   world:{width,height}
//   waterBg:true  -> 把"空地背景"也填成水（用于海洋连续）
function generateMapData(mapKey, width, height) {
  const fuel = new Uint8Array(width * height);
  const water = new Float32Array(width * height);
  const cfg = MAPS[mapKey];
  if (!cfg) return { fuel, water };

  const fbm = makeFbm(cfg.seedOffset || 0, cfg.octaves || 4);
  const w = cfg.world || 1, h = cfg.worldH || 1;
  const waterOf = cfg.waterOf || (() => 0);
  const landOf = cfg.landOf || null; // 若提供，由它直接判定是否陆地（0海1陆），density 仅用于内饰
  const waterBg = !!cfg.waterBg;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ux = (x / width) * w, uy = (y / height) * h;
      const isWater = landOf ? (landOf(ux, uy) <= 0) : (waterOf(ux, uy) > 0.5);
      if (isWater) {
        if (waterBg) water[y * width + x] = 0.9;   // 海洋
        continue;                                  // 陆地外侧留空
      }
      // 陆地
      let v = cfg.density ? cfg.density(ux, uy, fbm, x, y) : 1;
      fuel[y * width + x] = applyLevels(cfg.levels, v);
    }
  }
  // 内陆湖泊：把陆地上指定的低洼处填水
  if (cfg.lakes) {
    for (const lake of cfg.lakes) {
      drawDisk(fuel, water, width, height, lake);
    }
  }
  return { fuel, water };
}
function drawDisk(fuel, water, width, height, lake) {
  const cx = lake.x * width, cy = lake.y * height;
  const r = Math.max(2, lake.r * Math.min(width, height));
  for (let y = Math.max(0, (cy - r) | 0); y < Math.min(height, cy + r + 1 | 0); y++) {
    for (let x = Math.max(0, (cx - r) | 0); x < Math.min(width, cx + r + 1 | 0); x++) {
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy <= r * r) {
        fuel[y * width + x] = 0;               // 变成水面
        water[y * width + x] = lake.water || 0.85;
      }
    }
  }
}
function applyLevels(levels, v) {
  if (!levels) return 1;
  if (v < levels.empty) return 0;            // 海
  if (levels.forest && v >= levels.forest) return 3;
  if (levels.shrub && v >= levels.shrub) return 2;
  return 1;                                   // 草地
}

// ---- 世界地图：真实海岸线（经度 lon ∈ [-180,180]，纬度 lat ∈ [-90,90]）----
// 每洲一条**简单闭合折线**（无自交）。判定用射线法点在多边形内。
// 关键：每条折线沿"海洋在外、陆地在内"的外边界逆时针走一圈，绝不折返自交。
const WORLD_LAND = [
  // 欧亚+非洲（合并成一个整体，沿外海岸线绕一圈，海洋在外侧）
  // 起点直布罗陀，经北欧→北冰洋→西伯利亚→东亚→南亚→中东→非洲→西欧
  [[-5,36],[-8,38],[-10,43],[-5,50],[-2,58],[-5,60],[-4,64],[5,69],[15,70],[25,71],
   [35,72],[45,73],[55,74],[65,75],[75,75],[85,75],[95,77],[110,76],[125,73],[140,70],
   [155,66],[165,62],[170,58],[170,50],[160,45],[150,42],[140,35],[130,33],[120,30],
   [110,25],[105,20],[100,12],[95,8],[90,12],[82,15],[75,20],[68,24],[60,25],[52,26],
   [45,27],[40,30],[43,28],[50,20],[58,17],[48,12],[44,6],[41,2],[39,-5],[38,-12],
   [38,-18],[35,-25],[32,-28],[25,-33],[20,-34],[15,-33],[10,-29],[5,-20],[0,-12],
   [-5,-4],[-10,5],[-15,12],[-17,18],[-15,25],[-12,30],[-8,33],[-5,36]],
  // 北美洲（外海岸线一圈，海洋在外）：东岸向东凸、西岸向西凸
  [[-165,70],[-160,70],[-140,70],[-120,70],[-95,70],[-70,70],[-55,70],
   [-58,65],[-60,60],[-65,55],[-70,48],[-74,43],[-74,40],[-77,36],[-80,31],[-82,28],
   [-85,25],[-88,22],[-92,24],[-97,27],[-99,26],[-105,29],[-109,31],[-113,33],
   [-117,34],[-121,34],[-122,36],[-124,39],[-127,42],[-130,45],[-134,48],[-139,52],
   [-144,55],[-150,58],[-155,61],[-161,65],[-165,70]],
  // 南美洲（外海岸线一圈，海洋在外）：东岸向东凸、西岸向西凸
  [[-77,12],[-78,9],[-76,6],[-74,3],[-72,0],[-70,-4],[-68,-8],[-64,-10],[-60,-12],
   [-56,-14],[-52,-17],[-48,-21],[-46,-24],[-42,-30],[-38,-35],[-36,-40],[-40,-45],
   [-45,-48],[-52,-52],[-58,-55],[-64,-53],[-70,-50],[-74,-46],[-77,-42],[-79,-37],
   [-80,-32],[-81,-26],[-82,-19],[-81,-12],[-79,-7],[-78,-3],[-77,1],[-76,5],[-77,12]],
  // 澳洲
  [[130,-12],[140,-10],[150,-15],[155,-20],[155,-28],[153,-34],[150,-36],[145,-40],
   [140,-38],[135,-35],[130,-32],[128,-25],[128,-18],[130,-12]],
  // 格陵兰
  [[-50,62],[-45,60],[-42,65],[-40,70],[-42,75],[-45,80],[-55,82],[-62,80],[-70,78],
   [-75,76],[-72,70],[-68,66],[-60,62],[-50,62]],
  // 英国
  [[-6,50],[0,50],[2,52],[0,55],[-4,56],[-6,58],[-4,60],[-8,60],[-10,57],[-8,54],[-6,50]],
  // 日本列岛
  [[130,31],[135,33],[140,35],[141,39],[143,42],[142,45],[140,46],[136,46],[133,44],
   [130,41],[130,37],[130,31]],
  // 印尼/东南亚群岛
  [[103,0],[110,-2],[118,-4],[125,-3],[130,-2],[132,0],[130,3],[123,4],[118,3],[110,2],[103,0]],
];
// 把经度/纬度投影到 0..1（世界地图横向略留白，纵向按比例）
function worldUv(lon, lat) {
  const x = (lon + 180) / 360;
  const y = 1 - (lat + 90) / 180;
  return [x, y];
}
// 点在多边形内（射线法）
function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = worldUv(poly[i][0], poly[i][1]);
    const [xj, yj] = worldUv(poly[j][0], poly[j][1]);
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// 用多点采样的点在多边形内（防止边界缝隙）——判定是否陆地的核心
function isLand(ux, uy) {
  // 抗锯齿采样：中心 + 四邻角，任一命中就算（保证海岸线占满格）
  const offs = [[0, 0], [0.02, 0], [-0.02, 0], [0, 0.02], [0, -0.02]];
  for (const [dx, dy] of offs) {
    const px = Math.min(1, Math.max(0, ux + dx));
    const py = Math.min(1, Math.max(0, uy + dy));
    let hit = false;
    for (const poly of WORLD_LAND) if (pointInPoly(px, py, poly)) { hit = true; break; }
    if (hit) return true;
  }
  return false;
}

// 世界地图配置（在 MAPS 中引用）
const WORLD_CFG = {
  seedOffset: 1961, octaves: 4,
  landOf: (ux, uy) => {
    // 投影到世界范围再判岛屿
    const x = ux * 1.0, y = uy * 1.0;
    return isLand(x, y) ? 1 : 0;
  },
  density: (ux, uy, fbm) => {
    // 陆地上叠一点植被噪声
    const n = fbm(ux * 1.5, uy * 1.5);
    return 0.5 + n * 0.5;
  },
  waterBg: true,        // 海洋填水
  lakes: [
    // 内陆流域（近似几大湖）
    { x: 0.55, y: 0.58, r: 0.012, water: 0.8 },  // 里海
    { x: 0.36, y: 0.30, r: 0.018, water: 0.8 },  // 五大湖
    { x: 0.51, y: 0.35, r: 0.02,  water: 0.8 },  // 中非
    { x: 0.63, y: 0.44, r: 0.012, water: 0.8 },  // 贝加尔湖附近
  ],
  levels: { empty: 0.55, shrub: 0.62, forest: 0.82 }
};

// ---- 形状采样函数（爱心 / 螺旋等图案地图）----
const SHAPES = {
  // 心形隐式方程 (x²+y²-1)³ - x²y³ = 0，内部为正
  heart: (ux, uy) => {
    const x = (ux - 0.5) * 3.6, y = (0.5 - uy) * 3.2;
    const x2 = x * x, y2 = y * y;
    const f = Math.pow(x2 + y2 - 1, 3) - x2 * y * y * y;
    return f < 0 ? 1 : 0;
  },
  // 漩涡臂螺旋
  spiral: (ux, uy) => {
    const dx = ux - 0.5, dy = uy - 0.5;
    const d = Math.sqrt(dx * dx + dy * dy) * 2.2;
    if (d > 1 || d < 0.1) return 0;
    const a = Math.atan2(dy, dx) / Math.PI;
    const aUnits = a * 2 + d * 7;
    const frac = (aUnits % 1 + 1) % 1;
    return frac < 0.4 ? 1 : 0;
  },
};

// ---- 地图注册表 ----
const MAPS = {
  random: {
    name: "随机地形",
    seedOffset: 7, octaves: 4, world: 3, worldH: 3,
    density: (ux, uy, fbm) => fbm(ux, uy),
    waterBg: false,
    levels: { empty: 0.36, shrub: 0.56, forest: 0.7 }
  },
  random_forest: {
    name: "随机密林",
    seedOffset: 42, octaves: 5, world: 4, worldH: 4,
    density: (ux, uy, fbm) => fbm(ux, uy),
    levels: { empty: 0.26, shrub: 0.46, forest: 0.6 }
  },
  archipelago: {
    name: "群岛",
    seedOffset: 99, octaves: 4, world: 5, worldH: 5,
    density: (ux, uy, fbm) => fbm(ux, uy),
    waterBg: true,     // 岛与海洋
    levels: { empty: 0.52, shrub: 0.68, forest: 0.82 }
  },
  heart: {
    name: "爱心",
    seedOffset: 1,
    density: (ux, uy) => SHAPES.heart(ux, uy),
    levels: { empty: 0.5, shrub: 1.1 }
  },
  spiral: {
    name: "螺旋",
    seedOffset: 1,
    density: (ux, uy) => SHAPES.spiral(ux, uy),
    levels: { empty: 0.5, shrub: 1.1 }
  },
  world: {
    name: "世界地图",
    seedOffset: WORLD_CFG.seedOffset,
    landOf: WORLD_CFG.landOf,
    density: WORLD_CFG.density,
    waterBg: true,
    lakes: WORLD_CFG.lakes,
    levels: WORLD_CFG.levels
  }
};
