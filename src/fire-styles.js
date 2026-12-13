// 火焰配色方案，rgb 数组形式
const FIRE_STYLES = {
  classic:  { name: "经典黄橙", fire: [255, 223, 61] },
  blue:     { name: "蓝白",     fire: [150, 200, 255] },
  green:    { name: "幽绿",     fire: [120, 255, 140] },
  purple:   { name: "紫焰",     fire: [200, 130, 255] },
  white:    { name: "白炽",     fire: [245, 245, 240] }
};

// 燃料在画布上的基色，与 rules.json 的 fuelTypes 顺序对应
const FUEL_COLORS = [
  [110, 190, 80],   // 草地
  [70, 130, 55],    // 灌木
  [35, 90, 45],     // 林地
  [220, 60, 50],    // 小型炸药
  [180, 40, 40],    // 重型炸药
  [240, 160, 40]    // 烟花
];
