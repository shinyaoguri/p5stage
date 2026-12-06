// ノイズの流れ (2 版目): 時間でノイズを動かし、位置で色を付けた。
const particles = [];

function setup() {
  createCanvas(windowWidth, windowHeight);
  colorMode(HSB, 360, 100, 100, 100);
  for (let i = 0; i < 800; i++) {
    particles.push(createVector(random(width), random(height)));
  }
  background(230, 30, 12);
}

function draw() {
  const t = frameCount * 0.002;
  for (const p of particles) {
    const angle = noise(p.x * 0.004, p.y * 0.004, t) * TWO_PI * 2;
    p.add(cos(angle) * 1.5, sin(angle) * 1.5);
    if (p.x < 0 || p.x > width || p.y < 0 || p.y > height) {
      p.set(random(width), random(height));
    }
    stroke((p.x / width) * 120 + 180, 60, 100, 20);
    point(p.x, p.y);
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  background(230, 30, 12);
}
