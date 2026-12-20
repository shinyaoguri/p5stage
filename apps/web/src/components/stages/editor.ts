import { sha256Hex } from "@p5stage/shared";
import {
  MODEL_BYTES,
  MAX_SOLIDS,
  parseStage,
  type Stage,
} from "../../lib/stages/model";
import type { ModelMesh } from "./mesh";

async function send<T>(
  path: string,
  body: BodyInit,
  method = "POST"
): Promise<T> {
  const response = await fetch(path, {
    method,
    body,
    headers: {
      "Content-Type":
        typeof body === "string" ? "application/json" : "model/gltf-binary",
    },
  });
  const result = (await response.json()) as T & { message?: string };
  if (!response.ok)
    throw new Error(
      result.message ?? "保存できませんでした。ログインと通信を確認してください"
    );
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
    const [{ mountStageEditor, newScene }, { readModel }] = await Promise.all([
      import("./stage-editor-scene"),
      import("./mesh"),
    ]);
    const scene = source?.scene ?? newScene();
    for (const s of scene.solids) {
      if (!s.hash || models.has(s.hash)) continue;
      const res = await fetch("/api/stages/" + source!.id + "/" + s.hash);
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
        error instanceof Error ? error.message : "保存できませんでした";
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
        if (selected.size > MODEL_BYTES) throw new Error("GLB は20MBまでです");
        if (handle.snapshot().solids.length >= MAX_SOLIDS)
          throw new Error("立体は128個までです");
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
    async function save(asCopy: boolean, openCast: boolean) {
      if (root.inert) return;
      root.inert = true;
      status.textContent = "保存中…";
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
          if (hash !== s.hash)
            throw new Error("GLB の保存を確認できませんでした");
          registered.add(hash);
        }
        const next = await send<Stage>(
          prior ? "/api/stages/" + prior.id : "/api/stages",
          JSON.stringify({ ...input, revision: prior?.revision }),
          prior ? "PUT" : "POST"
        );
        current = next;
        name.value = next.name;
        visibility.value = next.visibility;
        root.querySelector('[data-part="title"]')!.textContent =
          "ステージを編集";
        const detail =
          root.querySelector<HTMLAnchorElement>('[data-part="path"]')!;
        detail.querySelector("span")!.textContent = "ステージの詳細";
        const back = root.querySelector<HTMLAnchorElement>(
          '[data-part="size-back"]'
        )!;
        detail.href = back.href = "/stages/" + next.id;
        back.querySelector("span")!.textContent = "ステージの詳細へ";
        history.replaceState(null, "", "/stages/" + next.id + "/edit");
        editing = null;
        copy.hidden = true;
        handle.saved(next.version);
        if (openCast && root.dataset.cast) {
          const target = new URL("/", root.dataset.cast);
          target.searchParams.set("stage", next.id);
          location.assign(target);
        }
      } catch (error) {
        report(error);
        copy.hidden = !current;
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
    loading.textContent =
      "模型を読み込めませんでした。再読み込みしてください。";
    root
      .querySelectorAll("button:not([popovertarget]),input,select")
      .forEach((el) => el.setAttribute("disabled", ""));
  }
}
