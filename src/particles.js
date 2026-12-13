// 粒子系统，由模拟层驱动，渲染层只负责画
class ParticleSystem {
  constructor(cap) {
    this.cap = cap;
    this.list = [];
  }

  spawn(p) {
    if (this.list.length >= this.cap) {
      this.list[(Math.random() * this.list.length) | 0] = p;
      return;
    }
    this.list.push(p);
  }

  // windFn(px, py, vx, vy) 返回 [wx, wy]
  // onLand(p) 处理落地定居；返回 true 表示粒子被移除
  update(dt, windFn, onLand, bounds) {
    const list = this.list;
    for (let k = list.length - 1; k >= 0; k--) {
      const p = list[k];
      p.life -= dt;
      if (p.life <= 0) { list.splice(k, 1); continue; }

      const w = windFn(p.x, p.y, p.vx, p.vy);
      p.vx += (w[0] * p.windK - p.vx * p.drag) * dt;
      p.vy += (w[1] * p.windK + p.grav - p.vy * p.drag) * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      // 出界销毁
      if (bounds && (p.x < 0 || p.y < 0 || p.x > bounds.w || p.y > bounds.h)) {
        list.splice(k, 1);
        continue;
      }

      // 下落灰烬落地定居
      if (p.settle && onLand && p.grav > 0 && p.vy > 0 && onLand(p)) {
        list.splice(k, 1);
      }
    }
  }
}
