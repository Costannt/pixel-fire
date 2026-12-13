// 粒子系统，由模拟层驱动，渲染层只负责画
class ParticleSystem {
  constructor(cap) {
    this.cap = cap;
    this.list = [];
  }

  spawn(p) {
    // 满容量时随机覆写旧粒子，避免 splice 的 O(n) 开销
    if (this.list.length >= this.cap) {
      this.list[(Math.random() * this.list.length) | 0] = p;
      return;
    }
    this.list.push(p);
  }

  update(dt, windFn) {
    const list = this.list;
    // 每帧只查一次风场（粒子尺度上风场变化可忽略）
    const w = list.length ? windFn(list[0].x, list[0].y) : null;
    if (!w) return;
    for (let k = list.length - 1; k >= 0; k--) {
      const p = list[k];
      p.life -= dt;
      if (p.life <= 0) { list.splice(k, 1); continue; }
      p.vx += (w[0] * p.windK - p.vx * p.drag) * dt;
      p.vy += (w[1] * p.windK + p.grav - p.vy * p.drag) * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }
}
