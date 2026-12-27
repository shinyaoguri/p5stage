import { sha256Hex } from "@p5stage/shared";
import {
  MODEL_BYTES,
  MAX_SOLIDS,
  parseStage,
  StageError,
  type Stage,
} from "../../lib/stages/model";
import type { ModelMesh } from "./mesh";
import { stageEditorMessages } from "../../lib/i18n/stage-editor";
import { stageNames } from "../../lib/i18n/stage-names";
import { stagePageMessages } from "../../lib/i18n/stages";
import { apiMessage, pageLocale, pagePath } from "../../scripts/ui/page-locale";

const locale = pageLocale();
const t = stageEditorMessages(locale);
const files = stagePageMessages(locale);
const names = stageNames(locale);

class StageUnavailable extends Error {}

async function send<T>(
  path: string,
  body: BodyInit,
  method = "POST"
): Promise<T> {
  const response = await fetch(path, {
    redirect: "error",
    method,
    body,
    headers: {
      "Content-Type":
        typeof body === "string" ? "application/json" : "model/gltf-binary",
    },
  });
  const result = (await response.json()) as T & {
    error?: string;
  };
  if (!response.ok && result.error === "stage_unavailable")
    throw new StageUnavailable(apiMessage(result) ?? t.saveFailed);
  if (!response.ok) throw new Error(apiMessage(result) ?? t.saveFailed);
  return result;
}

export async function startEditor(root: HTMLElement) {
  const name = root.querySelector<HTMLInputElement>('[data-control="name"]')!;
  const visibility = root.querySelector<HTMLElement & { value: string }>(
    '[data-control="visibility"]'
  )!;
  const status = root.querySelector<HTMLElement>('[data-part="status"]')!;
  const loading = root.querySelector<HTMLElement>('[data-part="loading"]')!;
  const copy = root.querySelector<HTMLButtonElement>('[data-control="copy"]')!;
  const file = root.querySelector<HTMLInputElement>("[data-model]")!;
  const source: Stage | null = JSON.parse(root.dataset.initial!);
  let current = root.dataset.copy === "true" ? null : source;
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
    const handle = mountStageEditor(root, scene, current?.version ?? 0, models);
    loading.remove();
    root.inert = false;
    const report = (error: unknown) => {
      status.textContent =
        error instanceof StageError
          ? error.text[locale]
          : error instanceof Error
            ? error.message
            : t.saveError;
    };
    // 数値の入力中だけ change より先に離脱を防ぐ。確定後は配置を戻した結果も反映する。
    let editing: HTMLInputElement | null = null;
    root.addEventListener("input", (event) => {
      if (event.target === name || event.target === visibility) {
        handle.detailsChanged(
          name.value !== (current?.name ?? name.defaultValue) ||
            visibility.value !== (current?.visibility ?? "unlisted")
        );
        return;
      }
      if (
        event.target instanceof HTMLInputElement &&
        event.target.hasAttribute("data-k")
      )
        editing = event.target;
    });
    root.addEventListener("change", (event) => {
      if (event.target === editing) editing = null;
    });
    window.addEventListener("beforeunload", (e) => {
      if (!editing?.isConnected && !status.dataset.dirty) return;
      e.preventDefault();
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
      const input = { name: name.value, visibility: visibility.value, scene };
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
    async function save(asCopy: boolean, openCast: boolean) {
      if (root.inert) return;
      root.inert = true;
      status.textContent = t.saving;
      try {
        const prior = asCopy ? null : current;
        const input = parseStage({
          name: name.value,
          visibility: asCopy ? "unlisted" : visibility.value,
          scene: handle.snapshot(),
        });
        for (const s of input.scene.solids) {
          if (!s.hash || registered.has(s.hash)) continue;
          const { hash } = await send<{ hash: string }>(
            "/api/stages/models",
            models.get(s.hash)!.bytes
          );
          if (hash !== s.hash) throw new Error(t.glbUnconfirmed);
          registered.add(hash);
        }
        const next = await send<Stage>(
          prior
            ? "/api/stages/" + prior.id
            : asCopy || source
              ? "/api/stages?from=" + (current ?? source)!.id
              : "/api/stages",
          JSON.stringify({ ...input, revision: prior?.revision }),
          prior ? "PUT" : "POST"
        );
        current = next;
        name.value = next.name;
        visibility.value = next.visibility;
        root.querySelector('[data-part="title"]')!.textContent = t.editTitle;
        const detail =
          root.querySelector<HTMLAnchorElement>('[data-part="path"]')!;
        detail.querySelector("span")!.textContent = t.detail;
        const back = root.querySelector<HTMLAnchorElement>(
          '[data-part="size-back"]'
        )!;
        detail.href = back.href = pagePath("/stages/" + next.id);
        back.querySelector("span")!.textContent = t.toDetail;
        history.replaceState(
          null,
          "",
          pagePath("/stages/" + next.id + "/edit")
        );
        editing = null;
        download.hidden = true;
        copy.hidden = true;
        handle.saved(next.version);
        if (openCast && root.dataset.cast) {
          const target = new URL(pagePath("/"), root.dataset.cast);
          target.searchParams.set("stage", next.id);
          location.assign(target);
        }
      } catch (error) {
        report(error);
        download.hidden = false;
        copy.hidden = !current || error instanceof StageUnavailable;
        if (error instanceof StageUnavailable) {
          for (const key of ["save", "cast"])
            root.querySelector<HTMLButtonElement>(
              '[data-control="' + key + '"]'
            )!.hidden = true;
        }
      } finally {
        root.inert = false;
      }
    }
    root
      .querySelector('[data-control="save"]')!
      .addEventListener("click", () => void save(false, false));
    root
      .querySelector('[data-control="cast"]')!
      .addEventListener("click", () => void save(false, true));
    copy.addEventListener("click", () => void save(true, false));
  } catch {
    root.inert = false;
    loading.textContent = t.loadFailed;
    root
      .querySelectorAll("button:not([popovertarget]),input,select")
      .forEach((el) => el.setAttribute("disabled", ""));
  }
}
