// 重力つきの跳ねる玉を、マウスでつかんで投げられるようにした派生。
const balls = [];
const gravity = 0.35;
let held = null;

function setup() {
  createCanvas(windowWidth, windowHeight);
  for (let i = 0; i < 12; i++) {
    balls.push({
      x: random(width),
      y: random(height / 2),
      vx: 0,
      vy: 0,
      r: 32,
    });
  }
}

function draw() {
  background(250, 244, 230);
  noStroke();
  for (const b of balls) {
    if (b === held) {
      b.vx = mouseX - pmouseX;
      b.vy = mouseY - pmouseY;
      b.x = mouseX;
      b.y = mouseY;
    } else {
      b.vy += gravity;
      b.x += b.vx;
      b.y += b.vy;
      if (b.x < b.r || b.x > width - b.r) b.vx *= -0.9;
      if (b.y > height - b.r) {
        b.y = height - b.r;
        b.vy *= -0.8;
      }
    }
    fill(b === held ? color(240, 90, 60) : color(60, 90, 160));
    circle(b.x, b.y, b.r * 2);
  }
}

function mousePressed() {
  held = balls.find((b) => dist(mouseX, mouseY, b.x, b.y) < b.r) ?? null;
}

function mouseReleased() {
  held = null;
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
