import * as THREE from "three";

/** 指す所を下の頂点で示す名札。視点から離れても読める大きさを保ち、壁の裏でも隠れない。 */
export function makeTag(text: string, fill: string, ink: string) {
  const cv = document.createElement("canvas");
  const font = "700 34px system-ui, sans-serif";
  const g = cv.getContext("2d");
  if (g) g.font = font;
  const width = Math.ceil((g?.measureText(text).width ?? 40) + 24);
  const box = 48,
    tip = 14;
  cv.width = width;
  cv.height = box + tip;
  if (g) {
    g.fillStyle = fill;
    g.fillRect(0, 0, width, box);
    g.beginPath();
    g.moveTo(width / 2 - tip, box);
    g.lineTo(width / 2 + tip, box);
    g.lineTo(width / 2, box + tip);
    g.fill();
    g.fillStyle = ink;
    g.font = font;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, width / 2, box / 2 + 2);
  }
  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  const tag = new THREE.Sprite(
    new THREE.SpriteMaterial({ map, depthTest: false, sizeAttenuation: false })
  );
  const height = 0.034;
  tag.scale.set((height * width) / (box + tip), height, 1);
  tag.center.set(0.5, 0);
  tag.renderOrder = 10;
  return tag;
}

export function disposeTag(tag: THREE.Sprite) {
  tag.removeFromParent();
  tag.material.map?.dispose();
  tag.material.dispose();
}
