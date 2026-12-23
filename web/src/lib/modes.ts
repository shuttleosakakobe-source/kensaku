import type { ModeKey } from "./stores";

export type Field = {
  key: string;
  label: string;
  required?: boolean;
  multiline?: boolean;
  /** 画面で1行を6つに分けたうちの幅 */
  span: 2 | 3 | 6;
};

export type PrintCell = { offset: number; col: number; value: string };

/**
 * 1種類のメンテナンスの定義。
 * シートの列は「申請内容（fields順）→ 状態から始まる8列」の並びで、9種類とも後半の8列は同じ並び。
 */
export type ModeDef = {
  key: ModeKey;
  label: string;
  /** 状態（申請中／承認者名／差戻し…）が入る列（0始まり） */
  statusCol: number;
};

export type ReadyMode = ModeDef & {
  fields: Field[];
  actions: Record<"submit" | "resubmit" | "approve" | "reject" | "remove" | "transfer" | "check", string>;
  print: {
    /** 1ページに並べる各件の先頭行 */
    baseRows: number[];
    cells: (get: (key: string) => string) => PrintCell[];
  };
};

export const MODES: ModeDef[] = [
  { key: "order", label: "商品発注", statusCol: 30 },
  { key: "route", label: "ルート変更", statusCol: 16 },
  { key: "sroute", label: "単発ルート変更", statusCol: 13 },
  { key: "dq", label: "納品数量変更", statusCol: 31 },
  { key: "kz", label: "客中残訂正", statusCol: 24 },
  { key: "ps", label: "期間ストップ", statusCol: 11 },
  { key: "cc", label: "契約内容変更", statusCol: 81 },
  { key: "ot", label: "その他", statusCol: 11 },
  { key: "cx", label: "解約", statusCol: 12 },
];

const honorific = (name: string) => (name.trim() ? `${name} 様` : "");

const ROUTE: ReadyMode = {
  key: "route",
  label: "ルート変更",
  statusCol: 16,
  fields: [
    { key: "timestamp", label: "申請日時", span: 2 },
    { key: "applicant", label: "担当者", span: 2 },
    { key: "cust_code", label: "顧客コード", required: true, span: 2 },
    { key: "cust_name", label: "顧客名", span: 2 },
    { key: "store_name", label: "加盟店", span: 3 },
    { key: "store_code", label: "加盟店コード", span: 3 },
    { key: "route_before", label: "変更前ルート", required: true, span: 2 },
    { key: "op_before_code", label: "変更前担当者コード", span: 2 },
    { key: "op_before_name", label: "変更前担当者", span: 2 },
    { key: "route_after", label: "変更後ルート", required: true, span: 2 },
    { key: "op_after_code", label: "変更後担当者コード", span: 2 },
    { key: "op_after_name", label: "変更後担当者", span: 2 },
    { key: "next_visit", label: "次回訪問日", required: true, span: 2 },
    { key: "comment", label: "申請者コメント", multiline: true, span: 6 },
    { key: "reason", label: "理由", span: 2 },
    { key: "contact_person", label: "連絡担当者", span: 2 },
  ],
  actions: {
    submit: "SUBMIT_ROUTE_CHANGE",
    resubmit: "RESUBMIT_ROUTE_CHANGE",
    approve: "APPROVE_ROUTE_CHANGE",
    reject: "REJECT_ROUTE_CHANGE",
    remove: "DELETE_ROUTE_CHANGE",
    transfer: "TRANSFER_ROUTE_TO_OPERATOR",
    check: "UPDATE_ROUTE_CHECK",
  },
  print: {
    baseRows: [4, 15, 26, 38],
    cells: (get) => [
      { offset: 0, col: 1, value: get("store_code") },
      { offset: 0, col: 2, value: honorific(get("cust_name")) },
      { offset: 0, col: 4, value: get("status") },
      { offset: 0, col: 5, value: get("process_user") },
      { offset: 2, col: 1, value: get("route_before") },
      { offset: 2, col: 3, value: get("route_after") },
      { offset: 2, col: 5, value: get("cust_code") },
      { offset: 4, col: 1, value: get("op_before_name") },
      { offset: 4, col: 3, value: get("op_after_name") },
      { offset: 4, col: 5, value: get("applicant") },
      { offset: 6, col: 1, value: get("next_visit") },
      { offset: 6, col: 3, value: get("reason") },
      { offset: 8, col: 1, value: get("comment") },
      { offset: 8, col: 5, value: honorific(get("contact_person")) },
    ],
  },
};

const READY: Partial<Record<ModeKey, ReadyMode>> = { route: ROUTE };

export function findMode(key: string): ModeDef | undefined {
  return MODES.find((m) => m.key === key);
}

export function readyMode(key: string): ReadyMode | undefined {
  return READY[key as ModeKey];
}
