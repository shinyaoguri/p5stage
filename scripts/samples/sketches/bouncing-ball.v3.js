// 跳ねる玉 (3 版目): 玉ごとに色を変え、残像を付けた。
const balls = [];

function setup() {
  createCanvas(windowWidth, windowHeight);
  colorMode(HSB, 360, 100, 100, 100);
  for (let i = 0; i < 20; i++) {
    balls.push({
      x: random(width),
      y: random(height),
      vx: random(-4, 4),
      vy: random(-4, 4),
      r: random(16, 48),
      hue: random(360),
    });
  }
  background(0, 0, 10);
}

function draw() {
  background(0, 0, 10, 12);
  noStroke();
  for (const b of balls) {
    b.x += b.vx;
    b.y += b.vy;
    if (b.x < b.r || b.x > width - b.r) b.vx *= -1;
    if (b.y < b.r || b.y > height - b.r) b.vy *= -1;
    fill(b.hue, 70, 100);
    circle(b.x, b.y, b.r * 2);
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
