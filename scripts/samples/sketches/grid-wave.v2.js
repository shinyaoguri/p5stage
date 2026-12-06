// 格子の波 (2 版目): 波の中心をマウスに付いて来させ、色を足した。
function setup() {
  createCanvas(windowWidth, windowHeight);
  colorMode(HSB, 360, 100, 100);
  noStroke();
}

function draw() {
  background(220, 30, 15);
  const cx = mouseX || width / 2;
  const cy = mouseY || height / 2;
  const step = 28;
  for (let x = step / 2; x < width; x += step) {
    for (let y = step / 2; y < height; y += step) {
      const d = dist(x, y, cx, cy);
      const w = sin(d * 0.03 - frameCount * 0.08);
      fill(200 + w * 40, 70, 100);
      circle(x, y, map(w, -1, 1, 3, step - 3));
    }
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
