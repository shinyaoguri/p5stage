// 10 PRINT: 斜線を左右どちらかに傾けて敷き詰めるだけで迷路のような模様になる。
const step = 24;
let x = 0;
let y = 0;

function setup() {
  createCanvas(windowWidth, windowHeight);
  background(40, 60, 200);
  stroke(255);
  strokeWeight(3);
}

function draw() {
  for (let i = 0; i < 40; i++) {
    if (random() < 0.5) line(x, y, x + step, y + step);
    else line(x, y + step, x + step, y);
    x += step;
    if (x > width) {
      x = 0;
      y += step;
    }
    if (y > height) {
      y = 0;
      background(40, 60, 200);
    }
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
