/** ADR 1145。ローカル開発は公開する3環境に含めない。 */
export type Environment = "dev" | "beta" | "production";

export function environmentOrigins(environment: Environment) {
  const domain =
    environment === "production" ? "p5stage.org" : environment + ".p5stage.org";
  return {
    PUBLIC_WEB_ORIGIN: "https://" + domain,
    PUBLIC_PREVIEW_ORIGIN: "https://preview." + domain,
    PUBLIC_CAST_ORIGIN: "https://cast." + domain,
    PUBLIC_SKETCH_ORIGIN_TEMPLATE: "https://s-{key}." + domain,
    PUBLIC_CAST_RUN_ORIGIN_TEMPLATE: "https://c-{key}." + domain,
    PUBLIC_ASSETS_ORIGIN: "https://assets." + domain,
  };
}

/** 本番と手元は従来の設定を読む。新しい環境は名前と接続先の両方が一致したときだけ使う。 */
export function checkOrigins(
  values: Record<string, unknown>,
  worker: "web" | "preview"
): Environment | "local" | null {
  const name = values.P5STAGE_ENVIRONMENT;
  if (
    name === undefined &&
    typeof values.PUBLIC_WEB_ORIGIN === "string" &&
    /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(
      values.PUBLIC_WEB_ORIGIN
    )
  )
    return "local";
  if (name !== undefined && name !== "dev" && name !== "beta") return null;
  const environment = name ?? "production";
  for (const [key, expected] of Object.entries(
    environmentOrigins(environment)
  )) {
    if (worker === "preview" && key === "PUBLIC_ASSETS_ORIGIN") continue;
    if (values[key] !== expected) return null;
  }
  return environment;
}
