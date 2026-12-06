// 跳ねる玉 (1 版目): 玉が 1 つだけ壁で跳ね返る。
let x;
let y;
let vx = 4;
let vy = 3;

function setup() {
  createCanvas(windowWidth, windowHeight);
  x = width / 2;
  y = height / 2;
}

function draw() {
  background(24);
  x += vx;
  y += vy;
  if (x < 30 || x > width - 30) vx *= -1;
  if (y < 30 || y > height - 30) vy *= -1;
  noStroke();
  fill(255, 120, 160);
  circle(x, y, 60);
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
