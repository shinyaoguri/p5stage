// ノイズの山並み: 奥から手前へ、ノイズで作った稜線を重ねる。
function setup() {
  createCanvas(windowWidth, windowHeight);
}

function draw() {
  background(255, 236, 210);
  noStroke();
  const layers = 6;
  for (let i = 0; i < layers; i++) {
    const shade = map(i, 0, layers - 1, 200, 60);
    fill(shade * 0.6, shade * 0.7, shade);
    beginShape();
    vertex(0, height);
    for (let x = 0; x <= width; x += 8) {
      const n = noise(x * 0.003 + i * 10, frameCount * 0.002 * (i + 1));
      vertex(x, height * (0.35 + i * 0.1) + n * 160 - 80);
    }
    vertex(width, height);
    endShape(CLOSE);
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
