// 跳ねる玉を四角に置き換えて回してみた (限定公開の派生)。
const boxes = [];

function setup() {
  createCanvas(windowWidth, windowHeight);
  rectMode(CENTER);
  for (let i = 0; i < 16; i++) {
    boxes.push({
      x: random(width),
      y: random(height),
      vx: random(-4, 4),
      vy: random(-4, 4),
      s: random(20, 60),
    });
  }
}

function draw() {
  background(30);
  noFill();
  stroke(255, 220, 120);
  strokeWeight(3);
  for (const b of boxes) {
    b.x += b.vx;
    b.y += b.vy;
    if (b.x < 0 || b.x > width) b.vx *= -1;
    if (b.y < 0 || b.y > height) b.vy *= -1;
    push();
    translate(b.x, b.y);
    rotate(frameCount * 0.03);
    square(0, 0, b.s);
    pop();
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
