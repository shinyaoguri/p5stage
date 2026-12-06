// 回る多角形: 角の数を変えながら同心で回す。
function setup() {
  createCanvas(windowWidth, windowHeight);
  noFill();
  strokeWeight(2);
}

function draw() {
  background(16, 18, 30);
  translate(width / 2, height / 2);
  for (let i = 0; i < 12; i++) {
    const sides = 3 + (i % 5);
    const r = 30 + i * 26;
    stroke(120 + i * 10, 180, 255 - i * 12);
    push();
    rotate(frameCount * 0.01 * (i % 2 === 0 ? 1 : -1) + i * 0.2);
    polygon(r, sides);
    pop();
  }
}

function polygon(r, sides) {
  beginShape();
  for (let k = 0; k < sides; k++) {
    const a = (TWO_PI * k) / sides;
    vertex(cos(a) * r, sin(a) * r);
  }
  endShape(CLOSE);
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
