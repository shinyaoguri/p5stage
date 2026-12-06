/**
 * クラス (#207 / ADR 0035) — コレクションと提出・締切。
 *
 * 確かめる約束:
 *
 * - **準備中のコレクションは学生に見えない** (画面にも、提出の口にも)
 * - 学生は自分の作品を提出・出し直し・取り下げでき、出した時点の版が残る
 * - **Late の印は保存せず、提出時刻と締切から求める** — 締切を後から動かすと印が付け直される
 *   (ADR 0035 の決定 4)
 * - 教員は誰の作品でも「例」として置ける。学生は他人の作品を出せず、コレクションも
 *   作れない・書き換えられない (画面に無い口を直に叩いても)
 *
 * 教員と学生の役の割り振りと共有の手順は `class-helpers.ts`。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  createClassAsTeacher,
  inviteUrl,
  joinAsStudent,
  studentContext,
} from "./class-helpers";
import { FAKE_SECOND_VIEWER } from "./fake-github/viewer";
import {
  openEditor,
  saveAgain,
  saveButton,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";

/** 過ぎた締切と、まだ先の締切 (`datetime-local` の値)。 */
const PAST_DEADLINE = "2020-01-01T00:00";
const FUTURE_DEADLINE = "2099-12-31T23:59";

/** クラスページのコレクション 1 つ。 */
function collection(page: Page, title: string): Locator {
  return page.locator("[data-collection]").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });
}

/**
 * クラスのページのフォームに手当てが付くまで待つ (#285)。
 *
 * フォームを送るとページは `location.reload()` で描き直す。描き直した直後は見出しが
 * 見えていても、手当てを付けるスクリプトがまだ走っていないことがあり、そこで送ると
 * ネイティブ送信になって入力が消える (続けて 2 つ足すところでたまに落ちていた)。
 */
async function formsReady(page: Page): Promise<void> {
  await expect(page.locator("main[data-forms-ready]")).toHaveCount(1);
}

/** 教員がコレクションを末尾に足す。足したコレクションが描き直されるまで待つ。 */
async function addCollection(
  page: Page,
  fields: {
    title: string;
    description?: string;
    deadline?: string;
    draft?: boolean;
  }
): Promise<void> {
  await formsReady(page);
  const panel = page.locator("#collection-create");
  await panel.locator("summary").click();
  await panel.getByLabel("タイトル").fill(fields.title);
  if (fields.description !== undefined) {
    await panel.getByLabel("説明 (任意)").fill(fields.description);
  }
  if (fields.deadline !== undefined) {
    await panel.getByLabel(/締切/).fill(fields.deadline);
  }
  if (fields.draft === true) {
    await panel.getByLabel(/準備中/).check();
  }
  await panel.getByRole("button", { name: "足す" }).click();
  await expect(collection(page, fields.title)).toBeVisible();
}

/** コレクションの「作品を提出」/「例を置く」の欄を開く。 */
async function openSubmit(target: Locator): Promise<Locator> {
  await formsReady(target.page());
  const panel = target.locator("[data-submit]");
  await panel.locator("summary").click();
  return panel;
}

/** 学生が自分の作品を選んで提出し、一覧に並ぶまで待つ。 */
async function submitOwn(
  page: Page,
  collectionTitle: string,
  sketch: { readonly id: string; readonly title: string }
): Promise<void> {
  const sketchTitle = sketch.title;
  const target = collection(page, collectionTitle);
  const panel = await openSubmit(target);
  // 選択肢の文言には公開範囲が添えられるので、値 (作品 ID) で選ぶ。
  await panel.getByLabel("提出する作品").selectOption(sketch.id);
  await panel.getByRole("button", { name: "提出する" }).click();
  await expect(submission(page, collectionTitle, sketchTitle)).toBeVisible();
}

/** コレクションの中の、出された作品 1 件 (カードと印の行を含む `<li>`)。 */
function submission(
  page: Page,
  collectionTitle: string,
  sketchTitle: string
): Locator {
  return collection(page, collectionTitle)
    .locator("[data-submissions] li")
    .filter({ hasText: sketchTitle });
}

/** ページの中から API を叩く (出どころの検査は通る)。応答の状態を返す。 */
async function callApi(
  page: Page,
  method: string,
  path: string,
  body?: unknown
): Promise<number> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const response = await fetch(path, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      });
      return response.status;
    },
    { method, path, body }
  );
}

test.describe("コレクション", () => {
  test("教員は足し・並べ替え・消せる。空のタイトルは理由を出して断る", async ({
    page,
  }) => {
    const id = await createClassAsTeacher(page, {
      title: `E2E コレクション ${Date.now()}`,
    });

    await expect(page.locator("#class-collections")).toContainText(
      "コレクションを足す"
    );

    // タイトルが空なら作らない。
    const panel = page.locator("#collection-create");
    await panel.locator("summary").click();
    await panel.getByLabel("タイトル").fill(" ");
    // 空白だけは required を通るので、サーバの断りが出る。
    await panel.getByRole("button", { name: "足す" }).click();
    await expect(panel.locator("[data-form-status]")).toHaveText(
      "タイトルを入れてください"
    );

    await page.reload();
    await addCollection(page, {
      title: "第 1 回",
      description: "円を描く\n3 つ以上",
      deadline: FUTURE_DEADLINE,
    });
    await addCollection(page, { title: "第 2 回" });

    const first = collection(page, "第 1 回");
    // 説明はプレーンテキストで改行だけを保つ。締切は閲覧者の時刻帯で出す。
    await expect(first.locator(".collection-description")).toHaveText(
      "円を描く\n3 つ以上",
      { useInnerText: true }
    );
    await expect(first.locator("[data-deadline-line] time")).toHaveAttribute(
      "datetime",
      new Date(2099, 11, 31, 23, 59).toISOString()
    );
    await expect(
      collection(page, "第 2 回").locator("[data-deadline-line]")
    ).toHaveCount(0);

    // 並びは足した順。「下へ」で入れ替わる。端のボタンは押せない。
    const titles = page.locator("[data-collection] .collection-header h3");
    await expect(titles).toHaveText(["第 1 回", "第 2 回"]);
    await expect(first.getByRole("button", { name: "上へ" })).toBeDisabled();
    await first.getByRole("button", { name: "下へ" }).click();
    await expect(titles).toHaveText(["第 2 回", "第 1 回"]);

    // 編集欄には締切がこのブラウザの時刻帯で埋まっている。
    const edit = collection(page, "第 1 回").locator("details", {
      hasText: "コレクションを編集",
    });
    await edit.locator("summary").click();
    await expect(edit.getByLabel(/締切/)).toHaveValue(FUTURE_DEADLINE);

    // 消すときは、提出の記録が消え作品は残ることを確かめさせる。
    page.once("dialog", (dialog) => {
      expect(dialog.message()).toContain("作品そのものは");
      void dialog.accept();
    });
    await collection(page, "第 2 回")
      .getByRole("button", { name: "削除" })
      .click();
    await expect(titles).toHaveText(["第 1 回"]);

    // URL のクラスと違うクラスの口からは、自分のコレクションでも触れない。
    const otherId = "NoSuchClass00000";
    const cid = await collection(page, "第 1 回").getAttribute(
      "data-collection-id"
    );
    expect(
      await callApi(
        page,
        "DELETE",
        `/api/classes/${otherId}/collections/${cid}`
      )
    ).toBe(404);
    expect(
      await callApi(page, "DELETE", `/api/classes/${id}/collections/${cid}`)
    ).toBe(200);
  });

  test("準備中のコレクションは学生に見えず、出すこともできない", async ({
    page,
    browser,
  }) => {
    const id = await createClassAsTeacher(page, {
      title: `E2E 準備中 ${Date.now()}`,
    });
    await addCollection(page, { title: "来週の課題", draft: true });
    await expect(
      collection(page, "来週の課題").locator("[data-draft-mark]")
    ).toBeVisible();
    const cid = await collection(page, "来週の課題").getAttribute(
      "data-collection-id"
    );
    const invite = await inviteUrl(page);

    const context = await studentContext(browser);
    try {
      const student = await context.newPage();
      await joinAsStudent(student, id, invite);
      const sketchId = await saveStudentSketch(student, id, "学生の作品");

      await expect(student.locator("[data-collection]")).toHaveCount(0);
      await expect(student.locator("#class-collections")).toContainText(
        "コレクションはまだありません"
      );
      // 画面に無い口を叩いても、学生には無いのと同じ。
      expect(
        await callApi(
          student,
          "POST",
          `/api/classes/${id}/collections/${cid}/submissions`,
          { sketch: sketchId }
        )
      ).toBe(404);

      // 準備中を外すと見える。
      const edit = collection(page, "来週の課題").locator("details", {
        hasText: "コレクションを編集",
      });
      await edit.locator("summary").click();
      await edit.getByLabel(/準備中/).uncheck();
      await edit.getByRole("button", { name: "保存" }).click();
      await expect(
        collection(page, "来週の課題").locator("[data-draft-mark]")
      ).toHaveCount(0);

      await student.reload();
      await expect(collection(student, "来週の課題")).toBeVisible();
      await expect(collection(student, "来週の課題")).toContainText(
        "まだ何も出ていません"
      );
    } finally {
      await context.close();
    }
  });
});

test.describe("提出と締切", () => {
  test("学生の提出に、締切を過ぎていれば Late が付き、締切を動かすと付け直される", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createClassAsTeacher(page, {
      title: `E2E 提出 ${Date.now()}`,
    });
    await addCollection(page, { title: "過ぎた課題", deadline: PAST_DEADLINE });
    await addCollection(page, {
      title: "先の課題",
      deadline: FUTURE_DEADLINE,
    });
    const invite = await inviteUrl(page);

    const context = await studentContext(browser);
    try {
      const student = await context.newPage();
      await joinAsStudent(student, id, invite);
      const sketchId = await saveStudentSketch(student, id, "円の課題");
      const circle = { id: sketchId, title: "円の課題" };

      // 締切を過ぎていても提出は受ける。印が付く。
      await expect(
        collection(student, "過ぎた課題").locator("[data-deadline-line]")
      ).toContainText("過ぎています");
      await submitOwn(student, "過ぎた課題", circle);
      await submitOwn(student, "先の課題", circle);

      const late = submission(student, "過ぎた課題", "円の課題");
      const onTime = submission(student, "先の課題", "円の課題");
      await expect(late.locator("[data-late]")).toHaveText("Late");
      await expect(onTime.locator("[data-late]")).toHaveCount(0);
      await expect(onTime).toContainText(FAKE_SECOND_VIEWER.login);
      // 出したばかりは今の版と同じなので「提出した版」は出さない。
      await expect(onTime.locator("[data-submitted-revision]")).toHaveCount(0);

      // 限定公開の作品が、教員のクラスページにも並ぶ (クラスの中でだけ見つかる)。
      await page.reload();
      await expect(
        submission(page, "過ぎた課題", "円の課題").locator("[data-late]")
      ).toBeVisible();

      // 教員が締切を過去へ動かすと、もう出ている提出にも Late が付く (保存していない)。
      const edit = collection(page, "先の課題").locator("details", {
        hasText: "コレクションを編集",
      });
      await edit.locator("summary").click();
      await edit.getByLabel(/締切/).fill(PAST_DEADLINE);
      await edit.getByRole("button", { name: "保存" }).click();
      await expect(
        submission(page, "先の課題", "円の課題").locator("[data-late]")
      ).toBeVisible();
      // 締切を外せば印も外れる。
      await collection(page, "先の課題")
        .locator("details", { hasText: "コレクションを編集" })
        .locator("summary")
        .click();
      await collection(page, "先の課題").getByLabel(/締切/).fill("");
      await collection(page, "先の課題")
        .getByRole("button", { name: "保存" })
        .click();
      await expect(
        collection(page, "先の課題").locator("[data-deadline-line]")
      ).toHaveCount(0);
      await expect(
        submission(page, "先の課題", "円の課題").locator("[data-late]")
      ).toHaveCount(0);

      // 学生が作品を直して保存すると、出した版は「提出した版」として辿れる。
      await student.goto(`/edit?sketch=${sketchId}`);
      await expect(saveButton(student)).toHaveAttribute(
        "data-save-status",
        "saved"
      );
      await typeIntoEditor(
        student,
        "function setup() { createCanvas(100, 100); circle(50, 50, 40); }"
      );
      await saveAgain(student);
      await student.goto(`/c/${id}`);
      const revisionLink = submission(student, "先の課題", "円の課題").locator(
        "[data-submitted-revision]"
      );
      await expect(revisionLink).toHaveAttribute("href", /\?rev=/);

      // 出し直すと、版が今のものに揃って「提出した版」は消える。
      await submitOwn(student, "先の課題", circle);
      await expect(revisionLink).toHaveCount(0);

      // 取り下げると一覧から消える (作品は残る)。
      student.once("dialog", (dialog) => void dialog.accept());
      await submission(student, "過ぎた課題", "円の課題")
        .getByRole("button", { name: "取り下げる" })
        .click();
      await expect(
        collection(student, "過ぎた課題").locator("[data-no-submissions]")
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("教員は誰の作品でも例として置ける。学生は他人の作品を出せず、コレクションも触れない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createClassAsTeacher(page, {
      title: `E2E 例 ${Date.now()}`,
    });
    // 教員の作品を作っておく (例として置くもの)。
    await openEditor(page);
    const teacherSketch = await saveNewSketch(page, "教員の見本", "public");
    await page.goto(`/c/${id}`);
    await addCollection(page, { title: "見本と課題" });
    const cid = await collection(page, "見本と課題").getAttribute(
      "data-collection-id"
    );
    const invite = await inviteUrl(page);

    const context = await studentContext(browser);
    try {
      const student = await context.newPage();
      await joinAsStudent(student, id, invite);
      const studentSketch = await saveStudentSketch(student, id, "学生の傑作");

      // 教員: 自分の作品を選んで置く。
      let panel = await openSubmit(collection(page, "見本と課題"));
      await panel.getByLabel("自分の作品から").selectOption(teacherSketch);
      await panel.getByRole("button", { name: "置く" }).click();
      await expect(
        submission(page, "見本と課題", "教員の見本").locator(".mark-example")
      ).toHaveText("例");

      // 教員: 学生の作品をページの URL で置く。
      await page.reload();
      panel = await openSubmit(collection(page, "見本と課題"));
      await panel
        .getByLabel(/作品ページの URL/)
        .fill(
          new URL(`/@${FAKE_SECOND_VIEWER.login}/${studentSketch}`, page.url())
            .href
        );
      await panel.getByRole("button", { name: "置く" }).click();
      await expect(
        submission(page, "見本と課題", "学生の傑作").locator(".mark-example")
      ).toBeVisible();
      // 別のサイトの URL は断る。
      await page.reload();
      panel = await openSubmit(collection(page, "見本と課題"));
      await panel
        .getByLabel(/作品ページの URL/)
        .fill(`https://example.com/@someone/${studentSketch}`);
      await panel.getByRole("button", { name: "置く" }).click();
      await expect(panel.locator("[data-form-status]")).toHaveText(
        "このサイトの作品の URL を入れてください"
      );

      // 学生: 例は見えるが、教員が置いた例は外せない。
      await student.reload();
      const example = submission(student, "見本と課題", "教員の見本");
      await expect(example.locator(".mark-example")).toBeVisible();
      await expect(example.locator("[data-withdraw]")).toHaveCount(0);

      // 学生: 例として置かれた自分の作品を提出に置き直すことはできない (記録が化けない)。
      panel = await openSubmit(collection(student, "見本と課題"));
      await panel.getByLabel("提出する作品").selectOption(studentSketch);
      await panel.getByRole("button", { name: "提出する" }).click();
      await expect(panel.locator("[data-form-status]")).toContainText(
        "例として置いています"
      );

      // 学生: 画面に無い口を直に叩く。
      const base = `/api/classes/${id}/collections`;
      const statuses = {
        otherSketch: await callApi(
          student,
          "POST",
          `${base}/${cid}/submissions`,
          {
            sketch: teacherSketch,
          }
        ),
        create: await callApi(student, "POST", base, { title: "乗っ取り" }),
        edit: await callApi(student, "PATCH", `${base}/${cid}`, {
          title: "乗っ取り",
        }),
        reorder: await callApi(student, "PUT", base, { order: [cid] }),
        remove: await callApi(student, "DELETE", `${base}/${cid}`),
        withdrawExample: await callApi(
          student,
          "DELETE",
          `${base}/${cid}/submissions/${teacherSketch}`
        ),
      };
      expect(statuses).toEqual({
        otherSketch: 403,
        create: 404,
        edit: 404,
        reorder: 404,
        remove: 404,
        withdrawExample: 404,
      });

      // 何も変わっていない。
      await page.reload();
      await expect(
        page.locator("[data-collection] .collection-header h3")
      ).toHaveText(["見本と課題"]);
      await expect(submission(page, "見本と課題", "教員の見本")).toBeVisible();

      // 教員は誰の例でも外せる。
      page.once("dialog", (dialog) => void dialog.accept());
      await submission(page, "見本と課題", "学生の傑作")
        .getByRole("button", { name: "外す" })
        .click();
      await expect(submission(page, "見本と課題", "学生の傑作")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

/**
 * 参加済みの学生が限定公開の作品を 1 つ保存し、クラスページへ戻る。作品 ID を返す。
 * 限定公開にするのは、クラスの中でだけ見つかる提出 (ADR 0035 の決定 3) を確かめるため。
 */
async function saveStudentSketch(
  student: Page,
  classId: string,
  title: string
): Promise<string> {
  await openEditor(student);
  const sketchId = await saveNewSketch(student, title, "unlisted");
  await student.goto(`/c/${classId}`);
  return sketchId;
}
