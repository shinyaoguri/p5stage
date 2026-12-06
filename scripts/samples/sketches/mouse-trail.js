// マウスの軌跡: 動かした跡が少しずつ消えていく。
const trail = [];

function setup() {
  createCanvas(windowWidth, windowHeight);
  noStroke();
}

function draw() {
  background(12, 12, 20);
  // マウスが動いていない (サムネイルを撮るときなど) は円を描いて回る。
  const x = mouseX || width / 2 + cos(frameCount * 0.05) * 150;
  const y = mouseY || height / 2 + sin(frameCount * 0.07) * 120;
  trail.push({ x, y });
  if (trail.length > 60) trail.shift();
  trail.forEach((p, i) => {
    const t = i / trail.length;
    fill(80 + t * 175, 200 * t, 255, 255 * t);
    circle(p.x, p.y, 8 + t * 40);
  });
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
