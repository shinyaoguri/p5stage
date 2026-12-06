// 元の Gist が GitHub 側で消された (凍結した) 作品の見本。最後の版を配り続ける。
function setup() {
  createCanvas(windowWidth, windowHeight);
  textAlign(CENTER, CENTER);
}

function draw() {
  background(200);
  fill(90);
  textSize(min(width, height) * 0.08);
  text("frozen", width / 2, height / 2 + sin(frameCount * 0.05) * 10);
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
