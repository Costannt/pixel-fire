// 粒子系统，由模拟层驱动，渲染层只负责画
class ParticleSystem {
  constructor(cap) {
    this.cap = cap;
    this.list = [];
  }

  spawn(p) {
    if (this.list.length >= this.cap) {
      this.list[(Math.random() * this.list.length) | 0] = p;
      return false;
    }
    this.list.push(p);
    return true;
  }

  // 烟花专用：池满时按剩余空间比例抽样，绝不随机覆写已有粒子，
  // 保证每颗烟花都能呈现完整图案（密集时只是每颗的粒子数变少）
  spawnFirework(list) {
    const room = Math.max(0, this.cap - this.list.length);
    const take = Math.min(list.length, room);
    if (take <= 0) return;
    // 均匀抽样保留图案轮廓
    const stride = list.length / take;
    for (let k = 0; k < take; k++) {
      this.list.push(list[(k * stride) | 0]);
    }
  }

  // windFn(px, py, vx, vy) 返回 [wx, wy]
  // onLand(p) 处理落地定居；返回 true 表示粒子被移除
  // onTick(p) 每步相变/事件钩子；返回 true 表示粒子被移除（如雨滴落地）
  update(dt, windFn, onLand, bounds, onTick) {
    const list = this.list;
    for (let k = list.length - 1; k >= 0; k--) {
      const p = list[k];
      p.life -= dt;
      p.age = (p.age || 0) + dt;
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

      // 相变钩子（蒸汽→雨、雨落地润湿等）
      if (onTick && onTick(p)) {
        list.splice(k, 1);
        continue;
      }

      // 下落灰烬落地定居：被风抛起后顺风滑翔更久（1.5~2.5 秒），
      // 强风中能飘出很远的距离再落地
      if (p.settle && onLand && p.grav > 0 && p.vy > 0 && p.age > p.glide && onLand(p)) {
        list.splice(k, 1);
      }
    }
  }
}
