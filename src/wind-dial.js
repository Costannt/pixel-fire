// 圆形风向仪表盘
// 拖动圆盘上的点：到圆心距离决定风速，连线方向决定风向
// 0° 为北（圆盘正上方），顺时针增大
class WindDial {
  constructor(canvas, maxSpeed, onChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.maxSpeed = maxSpeed;
    this.onChange = onChange;
    this.size = canvas.width;
    this.center = this.size / 2;
    this.radius = this.center - 14;
    this.windSpeed = 5;
    this.windDirDeg = 0;
    this.dragging = false;

    canvas.addEventListener("pointerdown", (e) => {
      this.dragging = true;
      canvas.setPointerCapture(e.pointerId);
      this._handle(e);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (this.dragging) this._handle(e);
    });
    canvas.addEventListener("pointerup", () => { this.dragging = false; });

    this.draw();
  }

  _handle(e) {
    const rect = this.canvas.getBoundingClientRect();
    const scale = this.size / rect.width;
    const x = (e.clientX - rect.left) * scale - this.center;
    const y = (e.clientY - rect.top) * scale - this.center;
    const dist = Math.sqrt(x * x + y * y);

    // 距离映射到风速，超出圆盘按最大值处理
    this.windSpeed = Math.min(this.maxSpeed, (dist / this.radius) * this.maxSpeed);

    // 屏幕上方为北，顺时针：atan2 后转换到 0~359
    let deg = (Math.atan2(x, -y) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    this.windDirDeg = Math.round(deg);

    this.draw();
    this.onChange(this.windSpeed, this.windDirDeg);
  }

  // 供文本输入框反向同步
  set(speed, deg) {
    this.windSpeed = speed;
    this.windDirDeg = deg;
    this.draw();
  }

  draw() {
    const ctx = this.ctx, c = this.center, r = this.radius;
    ctx.clearRect(0, 0, this.size, this.size);

    // 外圈与刻度
    ctx.strokeStyle = "#555";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "#777";
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(c + Math.sin(a) * (r - 6), c - Math.cos(a) * (r - 6));
      ctx.lineTo(c + Math.sin(a) * r, c - Math.cos(a) * r);
      ctx.stroke();
    }

    // 北向标记
    ctx.fillStyle = "#d8d8d8";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("北", c, 12);

    // 圆心到控制点连线
    const rad = (this.windDirDeg * Math.PI) / 180;
    const t = this.windSpeed / this.maxSpeed;
    const px = c + Math.sin(rad) * r * t;
    const py = c - Math.cos(rad) * r * t;

    ctx.strokeStyle = "#e8a33d";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.lineTo(px, py);
    ctx.stroke();

    // 中心点
    ctx.fillStyle = "#e8a33d";
    ctx.beginPath();
    ctx.arc(c, c, 3, 0, Math.PI * 2);
    ctx.fill();

    // 控制点
    ctx.fillStyle = "#ffcf6b";
    ctx.beginPath();
    ctx.arc(px, py, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}
