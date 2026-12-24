import { contractCount, formatYen, monthlyAmount, wholeYen } from "./contract";
import type { ModeKey } from "./stores";

export type Field = {
  key: string;
  label: string;
  required?: boolean;
  multiline?: boolean;
  /** 画面で1行を6つに分けたうちの幅 */
  span: 2 | 3 | 6;
  type?: "date" | "yen";
  options?: string[];
  /** 指定した項目がこの値のときだけ入力する。違うときは空で保存する */
  onlyWhen?: { key: string; is: string };
  /** 日付の候補を、このルートの担当表から出す */
  datesOf?: string;
  /** 新規申請で最初から入れておく値 */
  prefill?: "user" | "currentRoute" | "baseSales";
  /** 計算で決まる値。人は書き換えない */
  computed?: boolean;
  /** 商品欄の一部（ItemSpecから作る） */
  item?: boolean;
};

export type ItemColumn = {
  key: string;
  label: string;
  /** 商品記号を入れた行では必ず入力する */
  required?: boolean;
  options?: string[];
  /** ご契約データの商品を選んだときに入れる値 */
  fill?: "price" | "cycle" | "count" | "week0" | "week1" | "week2" | "week3";
};

/** 商品1件の入力欄のまとまり。契約内容変更だけ「変更前」「変更後」の2つに分かれる。 */
export type ItemGroup = {
  title?: string;
  /** 先頭は必ず商品記号 */
  columns: ItemColumn[];
  /** A〜D週の列。どれか1つは入力が必要で、契約数はここから計算する */
  weeks?: string[];
  /** ご契約データの商品から選べるようにする */
  pick?: boolean;
};

export type ItemSpec = {
  groups: ItemGroup[];
  /** 差戻しの修正や管理職チェックで、商品も書き換えられるか */
  editable: boolean;
  /** 過去の申請から商品を写せるか */
  copyPast: boolean;
};

export type PrintCell = { offset: number; col: number; value: string };
type Get = (key: string) => string;

/**
 * 1種類のメンテナンスの定義。
 * シートの列は「申請内容（fields順）→ 状態から始まる8列」の並びで、9種類とも後半の8列は同じ並び。
 */
export type Mode = {
  key: ModeKey;
  label: string;
  /** 状態（申請中／承認者名／差戻し…）が入る列（0始まり） */
  statusCol: number;
  fields: Field[];
  items?: ItemSpec;
  /** 一覧の見出しに出す要点（先頭を強調する） */
  summary: (get: Get) => string[];
  actions: Record<"submit" | "resubmit" | "approve" | "reject" | "remove" | "transfer" | "check", string>;
  /** 納品日・ルート・納品者を担当表と照らし合わせる項目 */
  rosterCheck?: { date: string; route: string; staff: string };
  print: {
    /** 1ページに並べる各件の先頭行 */
    baseRows: number[];
    /** 1件の先頭行から、PDFに含める最後の行まで */
    lastRow: number;
    lastCol: number;
    /** 加盟店名を書くセル */
    storeCell: "C1" | "I1";
    cells: (get: Get) => PrintCell[];
  };
};

export const ITEM_COUNT = 5;
/** index は0始まり */
export const itemKey = (index: number, column: string) => `item${index + 1}_${column}`;

const itemFields = (spec: ItemSpec): Field[] =>
  Array.from({ length: ITEM_COUNT }, (_, i) =>
    spec.groups.flatMap((g) =>
      g.columns.map(
        (c): Field => ({
          key: itemKey(i, c.key),
          label: `商品${i + 1}の${g.title ?? ""}${c.label}`,
          span: 2,
          item: true,
        }),
      ),
    ),
  ).flat();

const actions = (name: string, transfer = `TRANSFER_${name}_TO_OPERATOR`, check = `UPDATE_${name}_CHECK`, suffix = "_CHANGE") => ({
  submit: `SUBMIT_${name}${suffix}`,
  resubmit: `RESUBMIT_${name}${suffix}`,
  approve: `APPROVE_${name}${suffix}`,
  reject: `REJECT_${name}${suffix}`,
  remove: `DELETE_${name}${suffix}`,
  transfer,
  check,
});

/** 9種類とも、先頭の6列は同じ並び */
const head = ({ applicant = "担当者", codeRequired = true } = {}): Field[] => [
  { key: "timestamp", label: "申請日時", span: 2 },
  { key: "applicant", label: applicant, span: 2 },
  { key: "cust_code", label: "顧客コード", required: codeRequired, span: 2 },
  { key: "cust_name", label: "顧客名", span: 2 },
  { key: "store_name", label: "加盟店", span: 3 },
  { key: "store_code", label: "加盟店コード", span: 3 },
];
const REASON: Field = { key: "reason", label: "理由", span: 3 };
const CONTACT: Field = { key: "contact_person", label: "連絡担当者様", span: 3 };
const NOTE: Field = { key: "comment", label: "特記事項", multiline: true, span: 6 };

// ---- 印刷の部品 ----

const cell = (offset: number, col: number, value: string): PrintCell => ({ offset, col, value });
const honorific = (name: string) => (name.trim() ? `${name} 様` : "");
const noteOf = (get: Get) => get("comment") || "特記事項なし";
const managerOf = (get: Get) => get("status") || "未確認";
const titleRow = (get: Get) => [
  cell(0, 1, get("store_code")),
  cell(0, 2, honorific(get("cust_name"))),
  cell(0, 4, managerOf(get)),
  cell(0, 5, get("process_user")),
];
/** 商品5件を、2行おきに左の列から並べる */
const itemRows = (get: Get, columns: string[]) =>
  Array.from({ length: ITEM_COUNT }, (_, i) =>
    columns.map((c, col) => cell(2 + i * 2, col + 1, get(itemKey(i, c)))),
  ).flat();

const print = (baseRows: number[], lastRow: number, cells: (get: Get) => PrintCell[]): Mode["print"] => ({
  baseRows,
  lastRow,
  lastCol: 5,
  storeCell: "C1",
  cells,
});

const itemCodes = (get: Get, column: string) =>
  Array.from({ length: ITEM_COUNT }, (_, i) => get(itemKey(i, column))).filter(Boolean).join("、");

// ---- 9種類の定義 ----

const ORDER_ITEMS: ItemSpec = {
  editable: true,
  copyPast: true,
  groups: [
    {
      columns: [
        { key: "code", label: "商品コード" },
        { key: "qty", label: "数量", required: true },
        { key: "price", label: "単価", required: true },
        { key: "slip", label: "伝票出力", required: true, options: ["有", "無"] },
      ],
    },
  ],
};

const ORDER: Mode = {
  key: "order",
  label: "商品発注",
  statusCol: 30,
  fields: [
    // 現行アプリと同じく、顧客コードが無い発注も受け付ける
    ...head({ applicant: "申請者名", codeRequired: false }),
    { key: "delivery_date", label: "納品日", required: true, span: 2, type: "date", datesOf: "route_code" },
    { key: "route_code", label: "ルートコード", required: true, span: 2 },
    { key: "delivery_person", label: "納品者", span: 2, prefill: "user" },
    ...itemFields(ORDER_ITEMS),
    { key: "comment", label: "申請コメント", multiline: true, span: 6 },
  ],
  items: ORDER_ITEMS,
  summary: (get) => [itemCodes(get, "code") || "商品なし", `納品 ${get("delivery_date") || "未入力"}`],
  actions: actions("MAINTENANCE", "TRANSFER_TO_OPERATOR", "UPDATE_MAINTENANCE_CHECK", ""),
  rosterCheck: { date: "delivery_date", route: "route_code", staff: "delivery_person" },
  print: print([4, 19, 34], 12, (get) => [
    ...titleRow(get),
    ...itemRows(get, ["code", "qty", "price", "slip"]),
    ...["cust_code", "applicant", "delivery_person", "delivery_date", "route_code"].map((key, i) =>
      cell(2 + i * 2, 5, get(key)),
    ),
    cell(12, 1, noteOf(get)),
  ]),
};

const ROUTE: Mode = {
  key: "route",
  label: "ルート変更",
  statusCol: 16,
  fields: [
    ...head(),
    { key: "route_before", label: "変更前ルート", required: true, span: 2 },
    { key: "op_before_code", label: "変更前担当者コード", span: 2 },
    { key: "op_before_name", label: "変更前担当者", span: 2 },
    { key: "route_after", label: "変更後ルート", required: true, span: 2 },
    { key: "op_after_code", label: "変更後担当者コード", span: 2 },
    { key: "op_after_name", label: "変更後担当者", span: 2 },
    { key: "next_visit", label: "次回訪問日", required: true, span: 2, type: "date", datesOf: "route_after" },
    { key: "comment", label: "申請者コメント", multiline: true, span: 6 },
    { key: "reason", label: "理由", span: 2 },
    { key: "contact_person", label: "連絡担当者", span: 2 },
  ],
  summary: (get) => [
    `${get("route_before") || "未入力"} → ${get("route_after") || "未入力"}`,
    `訪問 ${get("next_visit") || "未入力"}`,
  ],
  actions: actions("ROUTE"),
  print: print([4, 15, 26, 38], 8, (get) => [
    ...titleRow(get),
    cell(2, 1, get("route_before")),
    cell(2, 3, get("route_after")),
    cell(2, 5, get("cust_code")),
    cell(4, 1, get("op_before_name")),
    cell(4, 3, get("op_after_name")),
    cell(4, 5, get("applicant")),
    cell(6, 1, get("next_visit")),
    cell(6, 3, get("reason")),
    cell(8, 1, noteOf(get)),
    cell(8, 5, honorific(get("contact_person"))),
  ]),
};

const SPOT_ROUTE: Mode = {
  key: "sroute",
  label: "単発ルート変更",
  statusCol: 13,
  fields: [
    ...head(),
    { key: "route_before", label: "変更前ルート", required: true, span: 3, prefill: "currentRoute" },
    { key: "date_before", label: "変更前日付", required: true, span: 3, type: "date" },
    { key: "route_after", label: "変更後ルート", required: true, span: 3 },
    { key: "date_after", label: "変更後日付", required: true, span: 3, type: "date", datesOf: "route_after" },
    { key: "comment", label: "申請者コメント", multiline: true, span: 6 },
    REASON,
    { ...CONTACT, label: "連絡担当者" },
  ],
  summary: (get) => [
    `${get("route_before") || "未入力"} → ${get("route_after") || "未入力"}`,
    `${get("date_before") || "未入力"} → ${get("date_after") || "未入力"}`,
  ],
  actions: actions("SPOT_ROUTE"),
  print: print([4, 15, 26, 38], 8, (get) => [
    ...titleRow(get),
    cell(2, 1, get("route_before")),
    cell(2, 3, get("route_after")),
    cell(2, 5, get("cust_code")),
    cell(4, 1, get("date_before")),
    cell(4, 3, get("date_after")),
    cell(4, 5, get("applicant")),
    cell(6, 1, get("reason")),
    cell(8, 1, noteOf(get)),
    cell(8, 5, honorific(get("contact_person"))),
  ]),
};

const QTY_ITEMS: ItemSpec = {
  editable: false,
  copyPast: true,
  groups: [
    {
      pick: true,
      columns: [
        { key: "code", label: "商品記号" },
        { key: "price", label: "単価", fill: "price" },
        { key: "count", label: "契約数", fill: "count" },
        { key: "change_qty", label: "変更数", required: true },
      ],
    },
  ],
};

const DELIVERY_QTY: Mode = {
  key: "dq",
  label: "納品数量変更",
  statusCol: 31,
  fields: [
    ...head(),
    ...itemFields(QTY_ITEMS),
    { key: "route", label: "納品ルート", required: true, span: 3 },
    { key: "delivery_date", label: "納品日", required: true, span: 3, type: "date" },
    REASON,
    NOTE,
    CONTACT,
  ],
  items: QTY_ITEMS,
  summary: (get) => [itemCodes(get, "code") || "商品なし", `納品 ${get("delivery_date") || "未入力"}`],
  actions: actions("DELIVERY_QTY"),
  print: print([4, 21, 38], 14, (get) => [
    ...titleRow(get),
    ...itemRows(get, ["code", "count", "price", "change_qty"]),
    cell(2, 5, get("cust_code")),
    cell(4, 5, get("applicant")),
    cell(6, 5, get("delivery_date")),
    cell(8, 5, get("route")),
    cell(10, 5, honorific(get("contact_person"))),
    cell(12, 1, get("reason")),
    cell(14, 1, noteOf(get)),
  ]),
};

const BALANCE_ITEMS: ItemSpec = {
  editable: false,
  copyPast: false,
  groups: [
    {
      pick: true,
      columns: [
        { key: "code", label: "商品記号" },
        { key: "current_balance", label: "現在の客中残", required: true },
        { key: "new_balance", label: "変更後の客中残", required: true },
      ],
    },
  ],
};

const CUSTOMER_BALANCE: Mode = {
  key: "kz",
  label: "客中残訂正",
  statusCol: 24,
  fields: [...head(), ...itemFields(BALANCE_ITEMS), REASON, CONTACT, NOTE],
  items: BALANCE_ITEMS,
  summary: (get) => [itemCodes(get, "code") || "商品なし"],
  actions: actions("CUSTOMER_BALANCE"),
  print: print([4, 19, 34], 11, (get) => [
    ...titleRow(get),
    ...itemRows(get, ["code", "current_balance", "new_balance"]),
    cell(2, 4, get("applicant")),
    cell(2, 5, get("cust_code")),
    cell(4, 4, get("reason")),
    cell(10, 4, honorific(get("contact_person"))),
    cell(11, 1, noteOf(get)),
  ]),
};

const PERIOD_STOP: Mode = {
  key: "ps",
  label: "期間ストップ",
  statusCol: 11,
  fields: [
    ...head(),
    { key: "stop_dates", label: "ストップ日（複数あればまとめて入力）", required: true, multiline: true, span: 6 },
    { key: "next_visit_date", label: "次回訪問日", required: true, span: 2, type: "date" },
    { ...REASON, span: 2 },
    { ...CONTACT, span: 2 },
    NOTE,
  ],
  summary: (get) => [
    `ストップ ${get("stop_dates").replace(/\s+/g, " ") || "未入力"}`,
    `次回訪問 ${get("next_visit_date") || "未入力"}`,
  ],
  actions: actions("PERIOD_STOP"),
  print: print([4, 13, 22, 31], 6, (get) => [
    ...titleRow(get),
    cell(2, 1, get("stop_dates")),
    cell(2, 3, get("next_visit_date")),
    cell(2, 5, get("cust_code")),
    cell(4, 1, get("reason") || "特になし"),
    cell(4, 5, get("applicant")),
    cell(6, 1, noteOf(get)),
    cell(6, 5, honorific(get("contact_person"))),
  ]),
};

const contractGroup = (when: "before" | "after", title: string): ItemGroup => {
  const fill = (value: ItemColumn["fill"]) => (when === "before" ? { fill: value } : {});
  const weeks = ["a", "b", "c", "d"].map((w) => `${when}_${w}`);
  return {
    title,
    pick: true,
    weeks,
    columns: [
      { key: `${when}_code`, label: "商品記号" },
      { key: `${when}_price`, label: "単価", required: true, ...fill("price") },
      { key: `${when}_cycle`, label: "周期", required: true, ...fill("cycle") },
      ...weeks.map((key, i) => ({ key, label: `${"ABCD"[i]}週`, ...fill(`week${i as 0 | 1 | 2 | 3}`) })),
    ],
  };
};

const CONTRACT_ITEMS: ItemSpec = {
  editable: false,
  copyPast: false,
  groups: [contractGroup("before", "変更前"), contractGroup("after", "変更後")],
};

const contractWeeks = (get: Get, i: number, when: string) =>
  ["a", "b", "c", "d"].map((w) => get(itemKey(i, `${when}_${w}`)));

export function contractTotals(get: Get) {
  const total = (when: string) =>
    Array.from({ length: ITEM_COUNT }, (_, i) =>
      monthlyAmount({
        price: get(itemKey(i, `${when}_price`)),
        cycle: get(itemKey(i, `${when}_cycle`)),
        weeks: contractWeeks(get, i, when),
      }),
    ).reduce((a, b) => a + b, 0);
  const [before, after] = [total("before"), total("after")];
  return { before: wholeYen(before), after: wholeYen(after), diff: wholeYen(after - before) };
}

const CONTRACT: Mode = {
  key: "cc",
  label: "契約内容変更",
  statusCol: 81,
  fields: [
    ...head(),
    ...itemFields(CONTRACT_ITEMS),
    { ...REASON, span: 2 },
    { ...CONTACT, span: 2 },
    NOTE,
    { key: "amount_diff", label: "増減金額", span: 2, type: "yen", computed: true },
    { key: "next_visit", label: "次回訪問日", span: 2, type: "date" },
  ],
  items: CONTRACT_ITEMS,
  summary: (get) => [
    `${itemCodes(get, "before_code") || "なし"} → ${itemCodes(get, "after_code") || "なし"}`,
    `増減 ${formatYen(get("amount_diff")) || "未計算"}`,
  ],
  actions: actions("CONTRACT", "TRANSFER_CONTRACT_CHANGE_TO_OPERATOR", "UPDATE_CONTRACT_CHANGE_CHECK"),
  print: {
    baseRows: [4, 18, 32],
    lastRow: 12,
    lastCol: 16,
    storeCell: "I1",
    cells: (get) => [
      cell(0, 1, get("store_code")),
      cell(0, 3, honorific(get("cust_name"))),
      cell(0, 8, get("cust_code")),
      cell(0, 10, get("applicant")),
      cell(0, 12, managerOf(get)),
      cell(0, 15, get("process_user")),
      ...Array.from({ length: ITEM_COUNT }, (_, i) =>
        ["before", "after"]
          .flatMap((when) => {
            const weeks = contractWeeks(get, i, when);
            const cycle = get(itemKey(i, `${when}_cycle`));
            return [
              get(itemKey(i, `${when}_code`)),
              contractCount(weeks),
              get(itemKey(i, `${when}_price`)),
              cycle && `${cycle}W`,
              ...weeks,
            ];
          })
          .map((value, col) => cell(3 + i, col + 1, value)),
      ).flat(),
      cell(9, 1, get("reason")),
      cell(9, 9, honorific(get("contact_person"))),
      cell(9, 12, formatYen(get("amount_diff"))),
      cell(11, 1, noteOf(get)),
      cell(11, 12, get("next_visit")),
    ],
  },
};

const categoryOf = (get: Get) =>
  get("category") === "その他" && get("category_detail")
    ? `その他（${get("category_detail")}）`
    : get("category") || "未設定";

const OTHER: Mode = {
  key: "ot",
  label: "その他",
  statusCol: 11,
  fields: [
    ...head(),
    {
      key: "category",
      label: "種別",
      span: 3,
      options: ["住所・電話番号変更", "コメント", "未収金・過入金変更", "その他"],
    },
    { key: "category_detail", label: "その他の内容（種別が「その他」のとき）", span: 3, onlyWhen: { key: "category", is: "その他" } },
    { key: "content", label: "内容", multiline: true, span: 6 },
    CONTACT,
    NOTE,
  ],
  summary: (get) => [categoryOf(get)],
  actions: actions("OTHER_MAINTENANCE"),
  print: print([4, 13, 22, 31, 40], 6, (get) => [
    ...titleRow(get),
    cell(2, 1, categoryOf(get)),
    cell(2, 3, get("applicant")),
    cell(2, 4, honorific(get("contact_person"))),
    cell(2, 5, get("cust_code")),
    cell(4, 1, get("content") || "特になし"),
    cell(6, 1, noteOf(get)),
  ]),
};

const CANCEL: Mode = {
  key: "cx",
  label: "解約",
  statusCol: 12,
  fields: [
    ...head(),
    { key: "base_sales", label: "基礎売上（円）", span: 3, type: "yen", prefill: "baseSales" },
    { key: "reason", label: "解約理由", required: true, multiline: true, span: 6 },
    { ...CONTACT, required: true },
    { key: "collection_date", label: "回収日", span: 3, type: "date" },
    { key: "collection_route", label: "回収ルート", span: 3 },
    NOTE,
  ],
  summary: (get) => [
    `回収 ${get("collection_date") || "未定"}`,
    `基礎売上 ${formatYen(get("base_sales")) || "未計算"}`,
  ],
  actions: actions("CANCEL"),
  print: print([4, 13, 22, 31, 40], 6, (get) => [
    ...titleRow(get),
    cell(2, 1, get("reason") || "特になし"),
    cell(4, 1, get("collection_date")),
    cell(4, 2, get("collection_route")),
    cell(4, 3, honorific(get("contact_person"))),
    cell(4, 4, formatYen(get("base_sales")) || "0円"),
    cell(6, 1, noteOf(get)),
  ]),
};

export const MODES: Mode[] = [
  ORDER,
  ROUTE,
  SPOT_ROUTE,
  DELIVERY_QTY,
  CUSTOMER_BALANCE,
  PERIOD_STOP,
  CONTRACT,
  OTHER,
  CANCEL,
];

export const findMode = (key: string): Mode | undefined => MODES.find((m) => m.key === key);
