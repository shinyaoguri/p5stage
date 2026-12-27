/**
 * 描き直しと、打っている途中の数値の両立 (#1398)。
 *
 * 作品の読み込みや窓の大きさでも画面は描き直す。そのたびに欄を書き換えると、まだ決めていない値が消える。
 */

const typing = new WeakSet<HTMLInputElement>();

/** 打ち始めてから決めるか離れるまでを、途中とみなす。値を受け取る処理より先に呼ぶ。 */
export function watchTyping(field: HTMLInputElement): void {
  field.addEventListener("input", () => typing.add(field));
  for (const end of ["change", "blur"])
    field.addEventListener(end, () => typing.delete(field));
}

/** 欄に今の値を出す。途中なら触らない。 */
export function showNumber(field: HTMLInputElement, value: string): void {
  if (!typing.has(field)) field.value = value;
}
