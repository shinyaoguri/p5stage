import { sha256Hex } from "@p5stage/shared";
import {
  MODEL_BYTES,
  MAX_SOLIDS,
  parseStage,
  StageError,
  type Stage,
  type StageInput,
} from "../../lib/stages/model";
import type { ModelMesh } from "./mesh";
import { stageEditorMessages } from "../../lib/i18n/stage-editor";
import { stageNames } from "../../lib/i18n/stage-names";
import { stagePageMessages } from "../../lib/i18n/stages";
import {
  saveRequest,
  sendSave,
  type SaveResult,
} from "../../scripts/autosave/save-request";
import { actionButton, startAutoSave } from "../../scripts/autosave/save-state";
import { askConfirm } from "../../scripts/ui/confirm-dialog";
import { pageLocale, pagePath } from "../../scripts/ui/page-locale";

const locale = pageLocale();
const t = stageEditorMessages(locale);
const files = stagePageMessages(locale);
const names = stageNames(locale);

/** 模型のファイルを送る。届いた中身が違えば、保存できたと言わない。 */
async function sendModel(hash: string, bytes: BlobPart): Promise<SaveResult> {
  let stored = "";
  const result = await sendSave(
    "/api/stages/models",
    {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "model/gltf-binary" },
      body: new Blob([bytes]),
    },
    async (response) => {
      stored = ((await response.json()) as { hash: string }).hash;
    }
  );
  return result.ok && stored !== hash ? refused(t.glbUnconfirmed) : result;
}

/** 同じものを送り直しても通らない。 */
const refused = (message: string): SaveResult => ({
  ok: false,
  failure: { kind: "rejected", message, final: true },
});

export async function startEditor(root: HTMLElement) {
  const name = root.querySelector<HTMLInputElement>('[data-control="name"]')!;
  const visibility = root.querySelector<HTMLElement & { value: string }>(
    '[data-control="visibility"]'
  )!;
  const status = root.querySelector<HTMLElement>('[data-part="status"]')!;
  const loading = root.querySelector<HTMLElement>('[data-part="loading"]')!;
  const cast = root.querySelector<HTMLButtonElement>('[data-control="cast"]')!;
  const state = root.querySelector<HTMLElement>('[data-part="save-state"]')!;
  const file = root.querySelector<HTMLInputElement>("[data-model]")!;
  const source: Stage | null = JSON.parse(root.dataset.initial!);
  let current = root.dataset.copy === "true" ? null : source;
  /** 新しく作るときの元。 */
  let origin = source;
  const models = new Map<string, ModelMesh>();
  const registered = new Set<string>();
  root.inert = true;
  try {
    const [{ mountStageEditor, newScene, emptyScene }, { readModel }] =
      await Promise.all([import("./stage-editor-scene"), import("./mesh")]);
    const scene =
      source?.scene ??
      (root.dataset.venue === undefined
        ? newScene()
        : emptyScene(Number(root.dataset.venue)));
    for (const s of scene.solids) {
      if (!s.hash || models.has(s.hash)) continue;
      const res = await fetch("/api/stages/" + source!.id + "/" + s.hash, {
        redirect: "error",
      });
      if (!res.ok) throw new Error();
      models.set(
        s.hash,
        await readModel(new Uint8Array(await res.arrayBuffer()))
      );
      if (current) registered.add(s.hash);
    }
    const handle = mountStageEditor(root, scene, models, () => saver.touch());
    loading.remove();
    root.inert = false;
    const report = (error: unknown) => {
      status.textContent =
        error instanceof StageError
          ? error.text[locale]
          : error instanceof Error
            ? error.message
            : t.importFailed;
    };
    // 数値の入力中だけ change より先に離脱を防ぐ。確定後は配置を戻した結果も反映する。
    let editing: HTMLInputElement | null = null;
    root.addEventListener("input", (event) => {
      if (event.target === name) saver.touch();
      if (
        event.target instanceof HTMLInputElement &&
        event.target.hasAttribute("data-k")
      )
        editing = event.target;
    });
    root.addEventListener("change", (event) => {
      if (event.target === editing) editing = null;
    });
    // 保存できていない変更があれば、自動保存が自分で止める。
    window.addEventListener("beforeunload", (e) => {
      if (editing?.isConnected) e.preventDefault();
    });

    /* ---------- 自動保存 (#1504 / ADR 1461) ---------- */
    const title = () =>
      name.value.trim() || (current?.name ?? name.defaultValue);
    name.addEventListener("change", () => {
      name.value = title();
      saver.commit();
    });
    let shown = visibility.value;
    visibility.addEventListener("change", async () => {
      if (
        visibility.value === "public" &&
        !(await askConfirm({
          title: t.publishAsk,
          body: [t.publishNote],
          confirmLabel: t.publish,
        }))
      ) {
        visibility.value = shown;
        return;
      }
      shown = visibility.value;
      saver.commit();
    });

    const content = () => ({
      name: title(),
      visibility: shown,
      scene: handle.snapshot(),
    });
    let saved = JSON.stringify(content());
    /** 触っていなくても作る。「Cast で開く」と「複製する」が立てる。 */
    let creating = false;
    /** 送ったのに、返事の無かったもの。 */
    const lost = new Set<string>();
    const formOf = ({ name, visibility, scene }: StageInput) =>
      JSON.stringify([name, visibility, scene]);

    async function send(input: StageInput): Promise<SaveResult> {
      for (const { hash } of input.scene.solids) {
        if (!hash || registered.has(hash)) continue;
        const result = await sendModel(hash, models.get(hash)!.bytes);
        if (!result.ok) return result;
        registered.add(hash);
      }
      const put = (prior: Stage | null) =>
        saveRequest(
          prior
            ? "/api/stages/" + prior.id
            : "/api/stages" + (origin ? "?from=" + origin.id : ""),
          prior ? "PUT" : "POST",
          { ...input, revision: prior?.revision },
          async (response) => settle((await response.json()) as Stage)
        );
      let result = await put(current);
      if (current && lost.size && conflicted(result)) {
        // 返事だけが届かなかった自分の保存を、別の画面の変更と取り違えない。
        const now = await latest(current.id);
        if (now && lost.has(formOf(now))) result = await put(now);
      }
      if (result.ok) lost.clear();
      else if (result.failure.kind === "offline") lost.add(formOf(input));
      return result;
    }

    const conflicted = (result: SaveResult) =>
      !result.ok &&
      result.failure.kind === "rejected" &&
      result.failure.code === "conflict";

    async function latest(id: string): Promise<Stage | null> {
      try {
        const response = await fetch("/api/stages/" + id);
        return response.ok ? ((await response.json()) as Stage) : null;
      } catch {
        return null;
      }
    }

    /** 保存できたものを、編集しているものにする。 */
    function settle(next: Stage) {
      const first = current?.id !== next.id;
      current = origin = next;
      root.dataset.version = String(next.version);
      if (!first) return;
      root.querySelector('[data-part="title"]')!.textContent = t.editTitle;
      const detail =
        root.querySelector<HTMLAnchorElement>('[data-part="path"]')!;
      detail.querySelector("span")!.textContent = t.detail;
      const back = root.querySelector<HTMLAnchorElement>(
        '[data-part="size-back"]'
      )!;
      detail.href = back.href = pagePath("/stages/" + next.id);
      back.querySelector("span")!.textContent = t.toDetail;
      history.replaceState(null, "", pagePath("/stages/" + next.id + "/edit"));
    }

    /** 今の形を、限定公開の新しいステージにして続ける。 */
    function duplicate() {
      current = null;
      creating = true;
      visibility.value = shown = "unlisted";
      saver.retry();
    }

    const saver = startAutoSave(
      state,
      () => {
        const now = content();
        const text = JSON.stringify(now);
        if (text === saved && !creating) return { kind: "clean" };
        return {
          kind: "ready",
          send: () => {
            try {
              return send(parseStage(now));
            } catch (error) {
              // 映す面が無いなど、まだ保存できる形になっていない。
              if (!(error instanceof StageError)) throw error;
              return Promise.resolve(refused(error.text[locale]));
            }
          },
          settled: () => {
            saved = text;
            creating = false;
          },
        };
      },
      {
        remedy: (failure) => {
          if (failure.kind !== "rejected" || failure.code !== "conflict")
            return undefined;
          const choices = document.createElement("span");
          const reload = actionButton(t.reload, () => {
            saver.stop();
            location.reload();
          });
          choices.appendChild(reload);
          choices.appendChild(document.createTextNode(" "));
          choices.appendChild(actionButton(t.duplicate, duplicate));
          return choices;
        },
        onState: (now) => {
          // まだ何も作っていなければ、保存済みとも言わない。
          state.hidden = !current && now.status === "saved";
          const code =
            now.status === "failed" && now.failure.kind === "rejected"
              ? now.failure.code
              : null;
          // 複製できるなら、手元へ逃がさなくてよい。
          download.hidden = now.status !== "failed" || code === "conflict";
          cast.hidden = code === "stage_unavailable";
        },
      }
    );
    state.hidden = !current;
    if (current) root.dataset.version = String(current.version);

    cast.addEventListener("click", async () => {
      if (!root.dataset.cast) return;
      cast.disabled = true;
      creating = !current;
      saver.commit();
      await saver.flush();
      cast.disabled = false;
      if (!current || saver.state.status !== "saved") return;
      const target = new URL(pagePath("/"), root.dataset.cast);
      target.searchParams.set("stage", current.id);
      location.assign(target);
    });

    root
      .querySelector("[data-import]")!
      .addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      const selected = file.files?.[0];
      file.value = "";
      if (!selected) return;
      root.inert = true;
      try {
        if (selected.size > MODEL_BYTES) throw new Error(t.glbTooLarge);
        if (handle.snapshot().solids.length >= MAX_SOLIDS)
          throw new Error(t.tooManyFaces);
        const bytes = new Uint8Array(await selected.arrayBuffer());
        const hash = await sha256Hex(bytes);
        if (!models.has(hash)) models.set(hash, await readModel(bytes));
        handle.addModel(hash, selected.name.slice(0, 100));
      } catch (error) {
        report(error);
      } finally {
        root.inert = false;
      }
    });
    const download = root.querySelector<HTMLButtonElement>(
      '[data-control="export"]'
    )!;
    const dialog = root.querySelector<HTMLDialogElement>("[data-export]")!;
    const links = dialog.querySelector<HTMLElement>("[data-downloads]")!;
    dialog.addEventListener("close", () => {
      for (const link of links.querySelectorAll("a"))
        URL.revokeObjectURL(link.href);
      links.replaceChildren();
    });
    download.addEventListener("click", () => {
      // 保存用の正規化を通さず、未送信の GLB も含めて手元の入力から作る。
      const scene = handle.snapshot();
      const input = { name: name.value, visibility: shown, scene };
      function add(file: string, label: string, blob: Blob) {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = file;
        link.textContent = label;
        links.appendChild(link);
      }
      add(
        "stage.json",
        files.settingsFile,
        new Blob([JSON.stringify(input, null, 2)], { type: "application/json" })
      );
      const seen = new Set<string>();
      for (const { hash, name } of scene.solids) {
        if (!hash || seen.has(hash)) continue;
        seen.add(hash);
        add(
          hash + ".glb",
          files.modelFile(names.name(name)),
          new Blob([models.get(hash)!.bytes], { type: "model/gltf-binary" })
        );
      }
      dialog.showModal();
    });
  } catch {
    root.inert = false;
    loading.textContent = t.loadFailed;
    root
      .querySelectorAll("button:not([popovertarget]),input,select")
      .forEach((el) => el.setAttribute("disabled", ""));
  }
}
