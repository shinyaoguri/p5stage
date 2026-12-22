/** Dev の開発者の指定 (ADR 1136)。1 つでも不正な値が混ざれば、誰も開発者とみなさない。 */
export function isDeveloper(raw: unknown, id: number | undefined): boolean {
  if (typeof raw !== "string" || id === undefined) return false;
  const ids = raw.split(",").map((value) => value.trim());
  return (
    ids.every(
      (value) =>
        /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))
    ) && ids.includes(String(id))
  );
}
