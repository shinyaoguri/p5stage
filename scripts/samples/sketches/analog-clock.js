// アナログ時計: hour() / minute() / second() で針を回す。
function setup() {
  createCanvas(windowWidth, windowHeight);
  angleMode(DEGREES);
}

function draw() {
  background(245);
  translate(width / 2, height / 2);
  const r = min(width, height) * 0.38;

  stroke(40);
  strokeWeight(4);
  noFill();
  circle(0, 0, r * 2);
  for (let i = 0; i < 12; i++) {
    const a = i * 30 - 90;
    line(
      cos(a) * r * 0.85,
      sin(a) * r * 0.85,
      cos(a) * r * 0.95,
      sin(a) * r * 0.95
    );
  }

  hand((hour() % 12) * 30 + minute() * 0.5, r * 0.5, 8, 40);
  hand(minute() * 6, r * 0.75, 5, 40);
  hand(second() * 6, r * 0.85, 2, color(220, 60, 60));
}

function hand(angle, length, weight, c) {
  stroke(c);
  strokeWeight(weight);
  const a = angle - 90;
  line(0, 0, cos(a) * length, sin(a) * length);
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}
