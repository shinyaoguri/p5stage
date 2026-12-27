/**
 * エディタの左に置く教材の解説 (#1425 / ADR 1425)。
 *
 * コレクションの 1 作を、解説を読みながら書き換える。ここに出すのは**元の作品**の解説で、
 * 手元で書き換えている README.md ではない (そちらは右のパネルの「解説」)。
 */

import type { SketchFiles } from "@p5stage/shared";

import { editorMessages } from "../../lib/i18n/editor";
import { readmeText } from "../../lib/sketches/readme";
import { positionLabel } from "../../lib/studios/collection-focus";
import {
  lessonPath,
  lessonPosition,
  type Lesson,
  type LessonRef,
} from "../../lib/studios/lesson";
import { studioCollectionPath } from "../../lib/studios/paths";
import { loadRevisionFiles } from "../sketch/revision-files";
import { MarkdownView } from "../ui/markdown-view";
import { pageLocale, pagePath } from "../ui/page-locale";
import "../../styles/lesson.css";

const t = editorMessages(pageLocale());

export type LessonPosition = NonNullable<ReturnType<typeof lessonPosition>>;

export interface OpenedLesson {
  readonly ref: LessonRef;
  readonly lesson: Lesson;
  readonly position: LessonPosition;
  /** 元の作品の中身。 */
  readonly files: SketchFiles;
}

/** 回の並びと、元の作品の中身を取る。どちらかが取れなければ null。 */
export async function loadLesson(ref: LessonRef): Promise<OpenedLesson | null> {
  try {
    const response = await fetch(
      `/api/studios/${ref.studioId}/collections/${ref.collectionId}/lesson`
    );
    if (!response.ok) return null;
    const lesson = (await response.json()) as Lesson;
    const position = lessonPosition(lesson, ref.sketchId);
    if (position === null) return null;
    const files = await loadRevisionFiles(ref.sketchId, position.item.revision);
    return files === null ? null : { ref, lesson, position, files };
  } catch {
    return null;
  }
}

export interface LessonPaneOptions {
  /** 続きを書いている作品が、元の作品とは別か (「元の作品から始める」を出す)。 */
  readonly resumed: boolean;
  /** 開閉した (エディタの幅が変わる)。 */
  onToggle(): void;
  /** 前後の作品へ移る。書きかけを書き終えてから移れるよう、呼び出し側が移る。 */
  onNavigate(link: HTMLAnchorElement, event: MouseEvent): void;
  onSubmit(): void;
}

export class LessonPane {
  readonly #root = part("#lesson");
  readonly #toggle = part("#lesson-toggle");
  readonly #submit = part("#lesson-submit");
  readonly #submits: boolean;

  constructor(opened: OpenedLesson, options: LessonPaneOptions) {
    const { ref, lesson, position, files } = opened;
    const { item, previous, next } = position;
    this.#submits = lesson.submits;

    const collection = part<HTMLAnchorElement>("#lesson-collection");
    collection.textContent = lesson.title;
    collection.href = pagePath(
      studioCollectionPath(ref.studioId, ref.collectionId)
    );
    part("#lesson-position").textContent = positionLabel(
      position.position,
      position.length
    );
    part("#lesson-meta").textContent = `${item.title} — ${item.author}`;

    const to = (sketchId: string, fresh = false) =>
      pagePath(lessonPath({ ...ref, sketchId }, { fresh }));
    const link = (
      id: string,
      target: { readonly href: string; readonly text: string } | null
    ): void => {
      const element = part<HTMLAnchorElement>(id);
      element.hidden = target === null;
      if (target === null) return;
      element.href = target.href;
      element.textContent = target.text;
      element.addEventListener("click", (event) =>
        options.onNavigate(element, event)
      );
    };
    link(
      "#lesson-previous",
      previous && { href: to(previous.sketchId), text: t.lessonPrevious }
    );
    link(
      "#lesson-next",
      next && { href: to(next.sketchId), text: t.lessonNext(next.title) }
    );
    link(
      "#lesson-restart",
      options.resumed
        ? { href: to(item.sketchId, true), text: t.lessonRestart }
        : null
    );
    collection.addEventListener("click", (event) =>
      options.onNavigate(collection, event)
    );
    this.#submit.addEventListener("click", () => options.onSubmit());

    const show = (open: boolean) => {
      this.#root.hidden = !open;
      this.#toggle.setAttribute("aria-expanded", String(open));
      options.onToggle();
    };
    this.#toggle.addEventListener("click", () => {
      show(this.#root.hidden !== false);
      if (!this.#root.hidden) part("#lesson-body").focus();
    });
    part("#lesson-close").addEventListener("click", () => {
      show(false);
      this.#toggle.focus();
    });
    this.#toggle.hidden = false;
    show(true);
    void this.#render(readmeText(files));
  }

  /** ログインしているか。出す口は、出せる人にだけ見せる。 */
  setViewer(loggedIn: boolean): void {
    this.#submit.hidden = !loggedIn || !this.#submits;
  }

  async #render(text: string | null): Promise<void> {
    const body = part("#lesson-readme");
    if (text === null) {
      body.textContent = t.lessonEmpty;
      return;
    }
    const { renderMarkdown } = await import("../../lib/markdown/render");
    new MarkdownView(body).render(renderMarkdown(text, { headingBase: 2 }));
  }
}

function part<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) throw new Error(`教材の ${selector} がありません`);
  return element;
}
