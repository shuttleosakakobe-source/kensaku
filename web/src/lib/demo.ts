import "server-only";
import { findMode, itemKey } from "./modes";
import { sheetUrl, STORES, USER_MASTER, type ModeKey, type SheetRef, type Store } from "./stores";
import { jstTimestamp } from "./time";

/**
 * 架空データだけで動かすための、メモリ上のスプレッドシート。
 * 書き込みは gas_doPost.js と同じ約束で動く。サーバーを止めると消える。
 */
type Books = Map<string, string[][]>;
const shared = globalThis as typeof globalThis & { __demoBooks?: Books };
const keyOf = (ref: SheetRef) => sheetUrl(ref);

const daysFromNow = (days: number, time = "") =>
  jstTimestamp(new Date(Date.now() + days * 86_400_000)).slice(0, 10) + (time && ` ${time}`);
const monthDay = (days: number) => daysFromNow(days).slice(5).split("/").map(Number).join("/");

const CUSTOMERS = [
  ["みなと通り店", "100101", "喫茶 こもれび", "", "2201"],
  ["みなと通り店", "100102", "青葉クリニック", "", "2201"],
  ["山手店", "100203", "ベーカリー麦の音", "", "2202"],
  ["山手店", "100204", "ひかり保育園", "", "2202"],
];

function routeContent(i: number, time: string, applicant: string, after: string, staff: [string, string]) {
  const [store = "", code = "", name = "", , storeCode = ""] = CUSTOMERS[i] ?? [];
  const before = ["11012", "23007", "14012", "32007"][i] ?? "";
  const from = i % 2 ? ["7", "森田 一"] : ["12", "岡本 京子"];
  return [
    time, applicant, code, name, store, storeCode,
    before, ...from, after, ...staff, daysFromNow(9),
    i === 1 ? "受付は裏口からお願いします" : "", "訪問曜日の変更希望", i === 1 ? "受付 木下" : "店長",
  ];
}

function seedStore(books: Books, store: Store) {
  books.set(keyOf(store.customers), [["加盟店", "顧客コード", "顧客名", "", "加盟店コード"], ...CUSTOMERS]);
  const contract = (
    code: string, staff: string, name: string, day: string, weeks: string[],
    [product, price, cycle]: [string, string, string],
  ) => [code, "", "", "", staff, name, day, "", price, "", product, cycle, ...weeks];
  books.set(keyOf(store.contracts), [
    ["顧客コード"],
    contract("100101", "12", "岡本 京子", "1", ["1", "0", "0", "0"], ["M-75", "1100", "4"]),
    contract("100101", "12", "岡本 京子", "1", ["2", "0", "0", "0"], ["TW-01", "330", "4"]),
    contract("100102", "7", "森田 一", "3", ["0", "1", "0", "1"], ["M-90", "1430", "2"]),
    contract("100203", "12", "岡本 京子", "4", ["1", "0", "0", "0"], ["AR-10", "880", "4"]),
    contract("100204", "7", "森田 一", "2", ["0", "0", "1", "0"], ["M-75", "1100", "4"]),
    contract("100204", "7", "森田 一", "2", ["0", "0", "3", "0"], ["M-75", "990", "4"]),
    contract("100999", "15", "西 真琴", "5", ["1", "0", "0", "0"], ["M-75", "1100", "4"]),
  ]);
  books.set(keyOf(store.roster), [
    ["日付", "曜日", "基本ルート", "岡本 京子", "森田 一", "西 真琴"],
    [monthDay(6), "", "", "11012", "23007", "15015"],
    [monthDay(9), "", "", "14012", "32007", "21015"],
    [monthDay(34), "", "", "11012", "23007", "15015"],
  ]);
  books.set(keyOf(store.staffComments), [
    ["日時", "モード", "顧客コード", "顧客名", "宛先", "コメント", "記入者", "確認", "確認日時"],
    [daysFromNow(-1, "16:20:00"), "ルート変更", "100204", "ひかり保育園", "佐藤 申請", "【管理職による差戻し】変更後の担当者を確認してください", "田中 管理", "", ""],
  ]);
  for (const sheets of Object.values(store.modes)) {
    books.set(keyOf(sheets.target), [["タイムスタンプ"]]);
    books.set(keyOf(sheets.dest), [["タイムスタンプ"]]);
  }
  for (const [key, pair] of Object.entries(samples())) {
    seedMode(books, store, key as Exclude<ModeKey, "route">, pair);
  }
  const nishi: [string, string] = ["15", "西 真琴"];
  books.get(keyOf(store.modes.route.target))?.push(
    [...routeContent(0, daysFromNow(-1, "10:05:12"), "佐藤 申請", "15015", nishi), "申請中"],
    [...routeContent(1, daysFromNow(-1, "11:30:45"), "佐藤 申請", "21015", nishi), "申請中"],
    [...routeContent(3, daysFromNow(-1, "13:12:09"), "佐藤 申請", "15015", ["15", ""]), "差戻し", daysFromNow(-1, "16:20:00"), "変更後の担当者を確認してください", "田中 管理", daysFromNow(-1, "16:20:00")],
    [...routeContent(2, daysFromNow(-2, "09:40:31"), "佐藤 申請", "21015", nishi), "田中 管理", daysFromNow(-1, "17:05:00"), "鍵の受け渡しを確認済み"],
    [...routeContent(0, daysFromNow(-9, "09:00:00"), "佐藤 申請", "23007", ["7", "森田 一"]), "業務転記済"],
    [...routeContent(1, daysFromNow(-3, "09:15:00"), "佐藤 申請", "15015", nishi), "業務転記済"],
  );
  books.get(keyOf(store.modes.route.dest))?.push(
    [...routeContent(0, daysFromNow(-9, "09:00:00"), "佐藤 申請", "23007", ["7", "森田 一"]), "田中 管理", daysFromNow(-9, "17:00:00"), "", daysFromNow(-8, "09:30:00"), "鈴木 業務", daysFromNow(-8, "10:00:00"), "鈴木 業務", daysFromNow(-8, "11:00:00")],
    [...routeContent(1, daysFromNow(-3, "09:15:00"), "佐藤 申請", "15015", nishi), "田中 管理", daysFromNow(-3, "17:10:00"), "", daysFromNow(-2, "09:30:00"), "鈴木 業務"],
  );
}

/** 商品1件目（列名→値）と、そのほかの項目 */
type Sample = { item?: Record<string, string>; [key: string]: string | Record<string, string> | undefined };

const samples = (): Record<Exclude<ModeKey, "route">, [Sample, Sample]> => ({
  order: [
    // 担当表では「11012」の日なので、承認画面に注意が出る
    { item: { code: "M-75", qty: "2", price: "1100", slip: "有" }, delivery_date: daysFromNow(6), route_code: "14012", delivery_person: "岡本 京子", comment: "入口用の追加です" },
    { item: { code: "TW-01", qty: "10", price: "330", slip: "無" }, delivery_date: daysFromNow(9), route_code: "32007", delivery_person: "森田 一" },
  ],
  sroute: [
    { route_before: "11012", date_before: daysFromNow(6), route_after: "15015", date_after: daysFromNow(6), reason: "臨時休業のため", contact_person: "店長" },
    { route_before: "23007", date_before: daysFromNow(6), route_after: "21015", date_after: daysFromNow(9), reason: "院内工事のため", contact_person: "受付 木下" },
  ],
  dq: [
    { item: { code: "M-75", price: "1100", count: "1", change_qty: "3" }, route: "11012", delivery_date: daysFromNow(6), reason: "催事のため", contact_person: "店長" },
    { item: { code: "M-90", price: "1430", count: "1", change_qty: "2" }, route: "23007", delivery_date: daysFromNow(6), reason: "増設のため", contact_person: "受付 木下" },
  ],
  kz: [
    { item: { code: "TW-01", current_balance: "12", new_balance: "10" }, reason: "棚卸しで差が出たため", contact_person: "店長" },
    { item: { code: "M-90", current_balance: "2", new_balance: "3" }, reason: "数え直しのため", contact_person: "受付 木下" },
  ],
  ps: [
    { stop_dates: `${daysFromNow(6)}、${daysFromNow(20)}`, next_visit_date: daysFromNow(34), reason: "改装のため", contact_person: "店長" },
    { stop_dates: daysFromNow(6), next_visit_date: daysFromNow(20), reason: "休診のため", contact_person: "受付 木下" },
  ],
  cc: [
    {
      item: {
        before_code: "M-75", before_price: "1100", before_cycle: "4", before_a: "1",
        after_code: "M-90", after_price: "1430", after_cycle: "4", after_a: "1",
      },
      amount_diff: "330", next_visit: daysFromNow(6), reason: "大きいサイズへの変更", contact_person: "店長",
    },
    {
      item: {
        before_code: "M-90", before_price: "1430", before_cycle: "2", before_b: "1", before_d: "1",
        after_code: "M-90", after_price: "1430", after_cycle: "4", after_b: "1",
      },
      amount_diff: "-1430", next_visit: daysFromNow(9), reason: "交換回数を減らしたい", contact_person: "受付 木下",
    },
  ],
  ot: [
    { category: "住所・電話番号変更", content: "代表電話の番号が変わりました", contact_person: "店長" },
    { category: "その他", category_detail: "請求書の宛名", content: "宛名を法人名に変えてほしい", contact_person: "受付 木下" },
  ],
  cx: [
    { base_sales: "1760", reason: "閉店のため", contact_person: "店長", collection_date: daysFromNow(9), collection_route: "11012" },
    { base_sales: "2860", reason: "移転のため", contact_person: "受付 木下" },
  ],
});

/** ルート変更以外は、承認待ち・転記待ち・未チェックの申請を1件ずつ入れておく */
function seedMode(books: Books, store: Store, key: Exclude<ModeKey, "route">, [first, second]: [Sample, Sample]) {
  const content = (customer: number, time: string, { item = {}, ...sample }: Sample) => {
    const [storeName = "", code = "", name = "", , storeCode = ""] = CUSTOMERS[customer] ?? [];
    const values: Record<string, unknown> = {
      timestamp: time, applicant: "佐藤 申請", cust_code: code, cust_name: name, store_name: storeName, store_code: storeCode,
      ...sample,
      ...Object.fromEntries(Object.entries(item).map(([column, value]) => [itemKey(0, column), value])),
    };
    return findMode(key)!.fields.map((f) => String(values[f.key] ?? ""));
  };
  const processed = content(0, daysFromNow(-3, "09:15:00"), first);
  books.get(keyOf(store.modes[key].target))?.push(
    [...content(0, daysFromNow(-1, "10:20:00"), first), "申請中"],
    [...content(1, daysFromNow(-2, "14:10:00"), second), "田中 管理", daysFromNow(-1, "17:20:00"), ""],
    [...processed, "業務転記済"],
  );
  books.get(keyOf(store.modes[key].dest))?.push(
    [...processed, "田中 管理", daysFromNow(-3, "17:10:00"), "", daysFromNow(-2, "09:30:00"), "鈴木 業務"],
  );
}

function books(): Books {
  if (shared.__demoBooks) return shared.__demoBooks;
  const b: Books = new Map();
  const users = Object.values(STORES).flatMap((s) => [
    ["admin@example.com", s.branch, "高橋 全権", "demo", "", "0"],
    ["kanri@example.com", s.branch, "田中 管理", "demo", "", "1"],
    ["shinsei@example.com", s.branch, "佐藤 申請", "demo", "", "2"],
    ["gyomu@example.com", s.branch, "鈴木 業務", "demo", "", "3"],
  ]);
  b.set(keyOf(USER_MASTER), [["メール", "拠点", "名前", "パスワード", "", "権限", "エリア"], ...users]);
  Object.values(STORES).forEach((s) => seedStore(b, s));
  return (shared.__demoBooks = b);
}

export async function demoRead(ref: SheetRef): Promise<string[][]> {
  return structuredClone(books().get(keyOf(ref)) ?? []);
}

export function demoPost(payload: Record<string, unknown>): { status: string; message?: string } {
  const p = payload as {
    action: string;
    target_sheet_url: string;
    dest_sheet_url: string;
    full_row: string[];
    updated_row: string[];
    transfer_row: string[];
    row_index: number;
    row_key: string;
    row_indices: number[];
    row_keys: string[];
    status_col: number;
    print_col: number;
    print_time: string;
    confirmed_time: string;
  };
  if (p.action === "SYNC_PRINT_STORE_DATA") return { status: "success" };
  const sheet = books().get(p.target_sheet_url);
  if (!sheet) return { status: "error", message: "シートが見つかりません" };

  const resolve = (index: number, ts = "") => {
    if (sheet[index - 1]?.[0] === ts) return index;
    const hits = sheet.flatMap((r, i) => (i > 0 && r[0] === ts ? [i + 1] : []));
    if (hits.length !== 1) throw new Error("書き込み先の行を特定できませんでした");
    return hits[0]!;
  };
  const write = (index: number, col: number, values: string[]) => {
    const row = (sheet[index - 1] ??= []);
    while (row.length < col - 1 + values.length) row.push("");
    row.splice(col - 1, values.length, ...values);
  };

  try {
    if (/^(SUBMIT_|SEND_STAFF_COMMENT)/.test(p.action)) sheet.push([...p.full_row]);
    else if (p.action.startsWith("TRANSFER_")) {
      write(resolve(p.row_index, p.transfer_row[0]), p.status_col, ["業務転記済"]);
      books().get(p.dest_sheet_url)?.push([...p.transfer_row]);
    } else if (p.action === "MARK_PRINTED") {
      const rows = p.row_indices.map((r, i) => resolve(r, p.row_keys[i]));
      rows.forEach((r) => write(r, p.print_col, [p.print_time]));
    } else if (p.action === "CONFIRM_STAFF_COMMENT") {
      write(resolve(p.row_index, p.row_key), 8, ["確認済み", p.confirmed_time]);
    } else if (/^(RESUBMIT|APPROVE|REJECT|DELETE|UPDATE)_/.test(p.action)) {
      write(resolve(p.row_index, p.updated_row[0]), 1, p.updated_row);
    } else return { status: "error", message: `未定義のアクション: ${p.action}` };
    return { status: "success" };
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : String(e) };
  }
}
