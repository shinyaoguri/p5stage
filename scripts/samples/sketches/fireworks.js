// 花火: クリックした場所 (と、ときどき勝手に) 粒が弾ける。
const sparks = [];

function setup() {
  createCanvas(windowWidth, windowHeight);
  colorMode(HSB, 360, 100, 100, 100);
}

function draw() {
  background(240, 60, 8, 25);
  if (frameCount % 40 === 1) burst(random(width), random(height * 0.6));
  for (let i = sparks.length - 1; i >= 0; i--) {
    const s = sparks[i];
    s.vy += 0.05;
    s.x += s.vx;
    s.y += s.vy;
    s.life -= 1;
    stroke(s.hue, 80, 100, s.life);
    strokeWeight(3);
    point(s.x, s.y);
    if (s.life <= 0) sparks.splice(i, 1);
  }
}

function burst(x, y) {
  const hue = random(360);
  for (let i = 0; i < 120; i++) {
    const a = random(TWO_PI);
    const v = random(1, 5);
    sparks.push({ x, y, vx: cos(a) * v, vy: sin(a) * v, hue, life: 100 });
  }
}

function mousePressed() {
  burst(mouseX, mouseY);
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
