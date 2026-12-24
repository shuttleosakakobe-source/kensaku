/** 顧客マスター・ご契約データ・ルート担当表からの読み取り（いずれも1行目は見出し） */

export type Customer = { code: string; name: string; storeName: string; storeCode: string };
export type CurrentRoute = { route: string; staffCode: string; staffName: string };

const at = (row: string[] | undefined, i: number) => (row?.[i] ?? "").trim();

/** A=加盟店, B=顧客コード, C=顧客名, E=加盟店コード。同じコードが複数あれば最後の行を使う。 */
export function findCustomer(master: string[][], code: string): Customer | undefined {
  const row = master.slice(1).findLast((r) => at(r, 1) === code);
  return row && { code, name: at(row, 2), storeName: at(row, 0), storeCode: at(row, 4) };
}

/** 契約週(M〜P列)に0以外が入っている週ごとに、週番号＋曜日(G列)＋担当者コード3桁(E列) がルートコードになる。 */
export function currentRoutes(contracts: string[][], custCode: string): CurrentRoute[] {
  const found = new Map<string, CurrentRoute>();
  for (const row of contracts.slice(1)) {
    if (at(row, 0) !== custCode) continue;
    const staffCode = at(row, 4);
    [12, 13, 14, 15].forEach((col, i) => {
      if (["", "0"].includes(at(row, col))) return;
      const route = `${i + 1}${at(row, 6)}${staffCode.padStart(3, "0")}`;
      if (!found.has(route)) found.set(route, { route, staffCode, staffName: at(row, 5) });
    });
  }
  return [...found.values()];
}

export function staffNameByCode(contracts: string[][], staffCode: string): string {
  return at(contracts.slice(1).find((r) => at(r, 4) === staffCode), 5);
}

const monthDay = (text: string) => {
  const m = text.match(/^(?:\d{4}[/年-])?(\d{1,2})[/月-](\d{1,2})/);
  return m && { month: Number(m[1]), day: Number(m[2]) };
};

/**
 * 納品日・ルート・納品者が担当表と食い違っていれば、その説明を返す。
 * 納品者の列や日付が担当表に無いときは判断できないので、何も言わない。
 */
export function rosterMismatch(
  roster: string[][],
  request: { date: string; route: string; staff: string },
): string {
  const { date, route, staff } = request;
  const col = staff ? (roster[0] ?? []).findIndex((name, i) => i >= 3 && name.trim() === staff) : -1;
  const wanted = monthDay(date);
  if (col < 0 || !wanted) return "";
  const row = roster.slice(1).find((r) => {
    const d = monthDay(at(r, 0));
    return d?.month === wanted.month && d.day === wanted.day;
  });
  if (!row) return "";
  const actual = at(row, col);
  if (!actual) return `担当表では、${staff}さんは${date}の割り当てがありません。`;
  return actual === route
    ? ""
    : `担当表では、${date}の${staff}さんのルートは「${actual}」です（申請は「${route}」）。`;
}

/**
 * 担当表（A列=月日、D列以降=担当者ごとのルート）から、そのルートを回る日を探す。
 * 担当表には年が無いので、今日以降でいちばん近い年を補う。
 */
export function visitDates(roster: string[][], routes: string[], today: string): string[] {
  const wanted = new Set(routes.map((r) => r.trim()).filter(Boolean));
  const thisYear = Number(today.slice(0, 4));
  const dates = new Set<string>();
  for (const row of roster.slice(1)) {
    if (!row.slice(3).some((c) => wanted.has(c.trim()))) continue;
    const found = monthDay(at(row, 0));
    if (!found) continue;
    const { month, day } = found;
    const inYear = (y: number) =>
      `${y}/${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")}`;
    const year = inYear(thisYear) >= today ? thisYear : thisYear + 1;
    const real = new Date(Date.UTC(year, month - 1, day));
    if (real.getUTCMonth() === month - 1 && real.getUTCDate() === day) dates.add(inYear(year));
  }
  return [...dates].sort();
}
