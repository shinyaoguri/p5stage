// 跳ねる玉 (2 版目): 玉を 20 個に増やした。
const balls = [];

function setup() {
  createCanvas(windowWidth, windowHeight);
  for (let i = 0; i < 20; i++) {
    balls.push({
      x: random(width),
      y: random(height),
      vx: random(-4, 4),
      vy: random(-4, 4),
      r: random(16, 48),
    });
  }
}

function draw() {
  background(24);
  noStroke();
  fill(255, 120, 160);
  for (const b of balls) {
    b.x += b.vx;
    b.y += b.vy;
    if (b.x < b.r || b.x > width - b.r) b.vx *= -1;
    if (b.y < b.r || b.y > height - b.r) b.vy *= -1;
    circle(b.x, b.y, b.r * 2);
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
