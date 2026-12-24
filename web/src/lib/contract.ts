/** ご契約データの商品と、契約金額の計算（画面とサーバーの両方で使う） */

export type Product = {
  code: string;
  price: string;
  cycle: string;
  /** A〜D週の納品数 */
  weeks: string[];
};

const at = (row: string[], i: number) => (row[i] ?? "").trim();

/** 数字として読めないものは0。全角数字や「1,200」のような桁区切りも読む。 */
export function toNumber(value: string): number {
  const text = value.normalize("NFKC").replaceAll(",", "").trim();
  const n = text === "" ? 0 : Number(text);
  return Number.isFinite(n) ? n : 0;
}

/** A=顧客コード, I=契約税込単価, K=商品記号, L=交換周期, M〜P=A〜D週の納品数 */
export function contractProducts(contracts: string[][], custCode: string): Product[] {
  return contracts
    .slice(1)
    .filter((r) => at(r, 0) === custCode && at(r, 10) !== "")
    .map((r) => ({
      code: at(r, 10),
      price: at(r, 8),
      cycle: at(r, 11),
      weeks: [12, 13, 14, 15].map((i) => at(r, i)),
    }));
}

/** 同じ商品記号が複数あるときだけ、見分けられるよう内訳を添える */
export function productLabels(products: Product[]): string[] {
  return products.map((p) => {
    if (products.filter((q) => q.code === p.code).length === 1) return p.code;
    const [a, b, c, d] = p.weeks.map((w) => w || "-");
    return `${p.code}（単価${p.price || "-"}/周期${p.cycle || "-"}/A${a}B${b}C${c}D${d}）`;
  });
}

/** 契約どおりの値を入力欄に入れるとき、0は空欄として見せる */
export const hideZero = (value: string) =>
  value.trim() !== "" && Number(value.trim()) === 0 ? "" : value.trim();

/** 契約数。0以外の週の数がすべて同じならその数、違えば合計にする。 */
function quantity(weeks: string[]): number {
  const filled = weeks.map(toNumber).filter((n) => n !== 0);
  return new Set(filled).size === 1 ? filled[0]! : filled.reduce((sum, n) => sum + n, 0);
}

/** 契約数の表示用。A〜D週がすべて空欄のときだけ空にする（「0」は入力済みとして扱う）。 */
export const contractCount = (weeks: string[]) =>
  weeks.some((w) => w.trim()) ? String(quantity(weeks)) : "";

/** 月額換算: 契約数 ×（4 ÷ 交換周期）× 単価 */
export function monthlyAmount({ price, cycle, weeks }: Omit<Product, "code">): number {
  const every = toNumber(cycle);
  return every === 0 ? 0 : quantity(weeks) * (4 / every) * toNumber(price);
}

/** 解約の「基礎売上」。現行アプリと同じく、月額換算の合計にC週納品数の数字も足す。 */
export const baseSales = (products: Product[]) =>
  wholeYen(products.reduce((sum, p) => sum + monthlyAmount(p) + toNumber(p.weeks[2] ?? ""), 0));

/** 円未満を丸める。ちょうど半分のときは、現行アプリ（Python）と同じく偶数側に寄せる。 */
export function wholeYen(amount: number): string {
  const floor = Math.floor(amount);
  const rest = amount - floor;
  const rounded = rest === 0.5 ? floor + (floor % 2 === 0 ? 0 : 1) : Math.round(amount);
  return String(rounded || 0);
}

/** 「-1,234円」の形にする。数字でなければそのまま返す。 */
export function formatYen(value: string): string {
  if (value.trim() === "" || !Number.isFinite(Number(value))) return value;
  return `${Number(wholeYen(Number(value))).toLocaleString("en-US")}円`;
}
