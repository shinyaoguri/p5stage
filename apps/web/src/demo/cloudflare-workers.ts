/**
 * デモのビルドだけが `cloudflare:workers` の代わりに読む入れ物 (vite/demo-bindings.ts)。
 *
 * `DB`・`CONTENT`・`BLOBS` を `DEMO_STORE` の Durable Object に差し替える。本体のコードは変えない。
 */
import {
  DurableObject as BaseDurableObject,
  env as workerEnv,
} from "cloudflare:workers";

import { demoBindings } from "./bindings";

// @ts-expect-error 型の宣言が `export =` なだけで、実物は普通のモジュール。
export * from "cloudflare:workers";

function withDemo<T extends object>(base: T): T {
  const replaced = demoBindings() as Record<string | symbol, unknown>;
  return new Proxy(base, {
    get: (target, key) =>
      Object.hasOwn(replaced, key) ? replaced[key] : Reflect.get(target, key),
    has: (target, key) =>
      Object.hasOwn(replaced, key) || Reflect.has(target, key),
  });
}

export const env = withDemo(workerEnv);

export class DurableObject<
  E extends object = Env,
> extends BaseDurableObject<E> {
  constructor(ctx: DurableObjectState, bindings: E) {
    super(ctx, withDemo(bindings));
  }
}
