/** 編集の回と静止画のある作品を作る (`timelapse.spec.ts` と画面の証跡が使う)。 */

import { expect, type Page } from "@playwright/test";
import sharp from "sharp";

import {
  login,
  openEditor,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 育っていく絵の `step` 枚目 (1 から) を描くスケッチ。1 行で書く (Monaco の自動補完と喧嘩しない)。 */
function growingSketch(step: number): string {
  return `function setup(){ createCanvas(windowWidth,windowHeight); background(18,20,28); noStroke(); for(let i=0;i<${String(step * 9)};i++){ fill(90+i*3,120+i,220-i*2,170); circle(width/2+cos(i*2.4)*sqrt(i)*42,height/2+sin(i*2.4)*sqrt(i)*42,16+i); } noLoop(); }`;
}

/** {@link growingSketch} を撮ったことにする静止画。 */
function growingStill(step: number): Promise<Buffer> {
  const circles = Array.from({ length: step * 9 }, (_, i) => {
    const r = Math.sqrt(i) * 21;
    const at = (f: (n: number) => number, c: number) => c + f(i * 2.4) * r;
    return `<circle cx="${String(at(Math.cos, 320))}" cy="${String(at(Math.sin, 190))}" r="${String(4 + i / 4)}" fill="rgb(${String(90 + i * 3)},${String(120 + i)},${String(220 - i * 2)})" fill-opacity="0.67"/>`;
  });
  return sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="380"><rect width="640" height="380" fill="rgb(18,20,28)"/>${circles.join("")}</svg>`
    )
  )
    .jpeg()
    .toBuffer();
}

/**
 * ログインして、`sessions` の数だけ回を分けて書いた公開作品を作る。数は回ごとの版の数で、版ごとに
 * 静止画を 1 枚残す。ページはエディタのまま。
 */
export async function sketchWithSessions(
  page: Page,
  title: string,
  sessions: readonly number[]
): Promise<string> {
  const headers = { Origin: WEB_ORIGIN };
  await openEditor(page);
  await login(page);
  let id: string | null = null;
  let step = 0;
  for (const revisions of sessions) {
    for (let i = 0; i < revisions; i += 1) {
      step += 1;
      await replaceEditorContent(page, growingSketch(step));
      if (id === null) id = await saveNewSketch(page, title, "public");
      else await saveAgain(page);
      const api = `${WEB_ORIGIN}/api/sketches/${id}`;
      const head = (await (await page.request.get(`${api}/head`)).json()) as {
        revision: string;
      };
      const sent = await page.request.post(
        `${api}/stills?rev=${head.revision}`,
        {
          headers: { ...headers, "Content-Type": "image/jpeg" },
          data: await growingStill(step),
        }
      );
      expect(sent.status()).toBe(204);
    }
    const sealed = await page.request.post(
      `${WEB_ORIGIN}/api/sketches/${id ?? ""}/seal`,
      { headers }
    );
    expect(sealed.status()).toBe(204);
  }
  if (id === null) throw new Error("回がありません");
  return id;
}
