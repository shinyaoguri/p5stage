// ノイズの流れ (1 版目): Perlin ノイズの向きに沿って点が流れる。
const particles = [];

function setup() {
  createCanvas(windowWidth, windowHeight);
  for (let i = 0; i < 600; i++) {
    particles.push(createVector(random(width), random(height)));
  }
  background(250);
}

function draw() {
  stroke(20, 20, 40, 18);
  for (const p of particles) {
    const angle = noise(p.x * 0.004, p.y * 0.004) * TWO_PI * 2;
    p.add(cos(angle), sin(angle));
    if (p.x < 0 || p.x > width || p.y < 0 || p.y > height) {
      p.set(random(width), random(height));
    }
    point(p.x, p.y);
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  background(250);
}
