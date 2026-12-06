// 跳ねる玉に重力と床での減衰を足した派生。
const balls = [];
const gravity = 0.35;

function setup() {
  createCanvas(windowWidth, windowHeight);
  for (let i = 0; i < 20; i++) {
    balls.push({
      x: random(width),
      y: random(height / 2),
      vx: random(-3, 3),
      vy: 0,
      r: random(16, 40),
    });
  }
}

function draw() {
  background(20, 28, 40);
  noStroke();
  fill(120, 200, 255);
  for (const b of balls) {
    b.vy += gravity;
    b.x += b.vx;
    b.y += b.vy;
    if (b.x < b.r || b.x > width - b.r) b.vx *= -1;
    if (b.y > height - b.r) {
      b.y = height - b.r;
      b.vy *= -0.85;
    }
    circle(b.x, b.y, b.r * 2);
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
