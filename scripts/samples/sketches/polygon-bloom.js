// 回る多角形のアレンジ: 塗りを重ねて花のように開かせる。
function setup() {
  createCanvas(windowWidth, windowHeight);
  colorMode(HSB, 360, 100, 100, 100);
  noStroke();
}

function draw() {
  background(330, 20, 14);
  translate(width / 2, height / 2);
  for (let i = 10; i > 0; i--) {
    const sides = 5;
    const r = i * 28 + sin(frameCount * 0.03 + i) * 10;
    fill(330 - i * 8, 60, 100, 35);
    push();
    rotate(frameCount * 0.004 * i);
    beginShape();
    for (let k = 0; k < sides; k++) {
      const a = (TWO_PI * k) / sides;
      vertex(cos(a) * r, sin(a) * r);
    }
    endShape(CLOSE);
    pop();
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
