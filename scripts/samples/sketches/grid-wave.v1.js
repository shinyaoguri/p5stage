// 格子の波 (1 版目): 中心からの距離で円の大きさを揺らす。
function setup() {
  createCanvas(windowWidth, windowHeight);
  noStroke();
}

function draw() {
  background(255);
  fill(30);
  const step = 32;
  for (let x = step / 2; x < width; x += step) {
    for (let y = step / 2; y < height; y += step) {
      const d = dist(x, y, width / 2, height / 2);
      const s = map(sin(d * 0.03 - frameCount * 0.08), -1, 1, 4, step - 4);
      circle(x, y, s);
    }
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
