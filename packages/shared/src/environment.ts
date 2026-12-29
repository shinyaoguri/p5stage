/** ADR 1145。ローカル開発は公開する3環境に含めない。 */
export type Environment = "dev" | "beta" | "production";

/**
 * PR のデモ (#1607 / ADR 1607)。公開する環境ではなく、偽の GitHub と見本だけで動く。動きは手元と同じで、
 * ホスト名だけが違う。
 */
export type DemoName = `pr${number}-demo`;

export function isDemoName(name: unknown): name is DemoName {
  return typeof name === "string" && /^pr[1-9]\d*-demo$/.test(name);
}

/** #1155。環境名は役割・鍵と同じラベルに置く。Worker Route の先頭 * に続く部分。 */
export function hostSuffix(environment: Environment | DemoName): string {
  return environment === "production"
    ? ".p5stage.org"
    : "-" + environment + ".p5stage.org";
}

export function environmentOrigins(environment: Environment | DemoName) {
  const web =
    environment === "production" ? "p5stage.org" : environment + ".p5stage.org";
  const suffix = hostSuffix(environment);
  return {
    PUBLIC_WEB_ORIGIN: "https://" + web,
    PUBLIC_PREVIEW_ORIGIN: "https://preview" + suffix,
    PUBLIC_CAST_ORIGIN: "https://cast" + suffix,
    PUBLIC_SKETCH_ORIGIN_TEMPLATE: "https://s-{key}" + suffix,
    PUBLIC_CAST_RUN_ORIGIN_TEMPLATE: "https://c-{key}" + suffix,
    PUBLIC_ASSETS_ORIGIN: "https://assets" + suffix,
  };
}

/**
 * 本番と手元は従来の設定を読む。新しい環境は名前と接続先の両方が一致したときだけ使う。
 * デモは接続先を照合したうえで、手元と同じに扱う。
 */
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
  if (
    name !== undefined &&
    name !== "dev" &&
    name !== "beta" &&
    !isDemoName(name)
  )
    return null;
  const environment = name ?? "production";
  for (const [key, expected] of Object.entries(
    environmentOrigins(environment)
  )) {
    if (worker === "preview" && key === "PUBLIC_ASSETS_ORIGIN") continue;
    if (values[key] !== expected) return null;
  }
  return isDemoName(environment) ? "local" : environment;
}
