import type { ModeDef, ReadyMode } from "./modes";
import { isManager, isOperator, type TabNo } from "./roles";
import { isSameDay, jstTimestamp, normalizeDateTime } from "./time";

/** 状態の列から数えた位置。申請・承認シートでは +3,+4 が差戻し情報、業務データシートでは処理情報になる。 */
export const OFFSET = {
  status: 0,
  approval_time: 1,
  approval_comment: 2,
  rejector_name: 3,
  reject_date: 4,
  process_time: 3,
  process_user: 4,
  check_time: 5,
  check_user: 6,
  print_time: 7,
} as const;
export type StateKey = keyof typeof OFFSET;

export const COL = { timestamp: 0, applicant: 1, cust_code: 2, cust_name: 3 } as const;

export const STATUS = {
  pending: "申請中",
  rejected: "差戻し",
  removed: "削除",
  transferred: "業務転記済",
} as const;

export const SELF_APPROVAL_NOTE = "権限者本人の申請のため管理職チェック不要";
export const SELF_REAPPROVAL_NOTE = "権限者本人の再申請のため管理職チェック不要";
/** 差戻しで役目を終えた業務データが、印刷の一覧に出ないようにする印 */
const NOT_FOR_PRINT = "差戻し済みのため印刷対象外";
const SELF_APPROVAL_RELEASE_HOUR = "17:00:00";

/** 見出しを除いた1行。rowIdはシート上の行番号（1始まり）。 */
export type Row = { rowId: number; cells: string[] };

/** 右端の列がすべて空だとCSVでは列ごと省略されるため、必ずこの関数を通して読む。 */
export const cellAt = (row: Row, index: number) => (row.cells[index] ?? "").trim();
export const state = (mode: ModeDef, row: Row, key: StateKey) =>
  cellAt(row, mode.statusCol + OFFSET[key]);

export function field(mode: ReadyMode, row: Row, key: string): string {
  if (key in OFFSET) return state(mode, row, key as StateKey);
  const index = mode.fields.findIndex((f) => f.key === key);
  if (index < 0) throw new Error(`不明な項目: ${key}`);
  return (row.cells[index] ?? "").trim();
}

export function toRows(csv: string[][]): Row[] {
  return csv
    .map((cells, i) => ({ rowId: i + 1, cells }))
    .slice(1)
    .filter((r) => cellAt(r, COL.timestamp) || cellAt(r, COL.cust_code));
}

/** 行の内容から作る目印。画面を開いたあとに誰かが行を変えていないかを確かめるのに使う。 */
export function signature(row: Row): string {
  const text = JSON.stringify(row.cells.join("\u0001").replace(/\u0001+$/, ""));
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    a = Math.imul(a ^ ch, 2654435761);
    b = Math.imul(b ^ ch, 1597334677);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

export const rowRef = (row: Row) => `${row.rowId}:${signature(row)}`;

/** 行番号がずれていても、内容が同じ行を見つける。内容が変わっていれば見つからない。 */
export function findByRef(rows: Row[], ref: string): Row | undefined {
  const [id, sig] = ref.split(":");
  const same = rows.filter((r) => signature(r) === sig);
  return same.find((r) => r.rowId === Number(id)) ?? (same.length === 1 ? same[0] : undefined);
}

// ---- 状態の判定 ----

export const isPending = (mode: ModeDef, row: Row) => state(mode, row, "status") === STATUS.pending;

export const isRejectedOf = (mode: ModeDef, row: Row, userName: string) =>
  state(mode, row, "status") === STATUS.rejected &&
  userName !== "" &&
  cellAt(row, COL.applicant) === userName;

/** 承認済みで、まだ業務担当に転記されていない（状態の列に承認者名が入っている） */
export function isApproved(mode: ModeDef, row: Row): boolean {
  const s = state(mode, row, "status");
  return s !== "" && !(Object.values(STATUS) as string[]).includes(s);
}

/** 権限者本人の申請は、承認日の17時まで業務担当には見せない。 */
export function isHeldUntilEvening(mode: ModeDef, row: Row, now = new Date()): boolean {
  if (!state(mode, row, "approval_comment").includes("管理職チェック不要")) return false;
  const approved = normalizeDateTime(state(mode, row, "approval_time"));
  if (!approved) return false;
  const release = `${approved.slice(0, 10)} ${SELF_APPROVAL_RELEASE_HOUR}`;
  return approved < release && jstTimestamp(now) < release;
}

export const isTransferable = (mode: ModeDef, row: Row, now = new Date()) =>
  isApproved(mode, row) && !isHeldUntilEvening(mode, row, now);

export const isUnchecked = (mode: ModeDef, row: Row) => state(mode, row, "check_time") === "";

export const isPrintable = (mode: ModeDef, row: Row) =>
  !isUnchecked(mode, row) && state(mode, row, "print_time") === "";

// 取り消しは、古い処理を誤って戻さないよう当日分だけに限る
export const canCancelApproval = (mode: ModeDef, row: Row, now = new Date()) =>
  isApproved(mode, row) && isSameDay(state(mode, row, "approval_time"), now);
export const canCancelTransfer = (mode: ModeDef, row: Row, now = new Date()) =>
  isUnchecked(mode, row) && isSameDay(state(mode, row, "process_time"), now);
export const canCancelCheck = (mode: ModeDef, row: Row, now = new Date()) =>
  isPrintable(mode, row) && isSameDay(state(mode, row, "check_time"), now);
export const canCancelPrint = (mode: ModeDef, row: Row, now = new Date()) =>
  !state(mode, row, "print_time").includes(NOT_FOR_PRINT) &&
  isSameDay(state(mode, row, "print_time"), now);

/** タブごとに、このユーザーが対応すべき件数 */
export function pendingCounts(
  mode: ModeDef,
  target: Row[],
  dest: Row[],
  user: { name: string; role: string },
  now = new Date(),
): Partial<Record<TabNo, number>> {
  const counts: Partial<Record<TabNo, number>> = {
    1: target.filter((r) => isRejectedOf(mode, r, user.name)).length,
  };
  if (isManager(user.role)) counts[2] = target.filter((r) => isPending(mode, r)).length;
  if (isOperator(user.role)) {
    counts[3] = target.filter((r) => isTransferable(mode, r, now)).length;
    counts[4] = dest.filter((r) => isUnchecked(mode, r)).length;
    counts[5] = dest.filter((r) => isPrintable(mode, r)).length;
  }
  return counts;
}

export function missingRequired(mode: ReadyMode, values: Record<string, string>): string[] {
  return mode.fields.filter((f) => f.required && !values[f.key]?.trim()).map((f) => f.label);
}

// ---- シートに書き込む行の組み立て ----

const pad = (cells: string[], width: number) =>
  Array.from({ length: Math.max(width, cells.length) }, (_, i) => cells[i] ?? "");

function withState(mode: ModeDef, cells: string[], values: Partial<Record<StateKey, string>>): string[] {
  const last = Math.max(...Object.keys(values).map((k) => OFFSET[k as StateKey]));
  const next = pad(cells, mode.statusCol + last + 1);
  for (const [key, value] of Object.entries(values)) {
    next[mode.statusCol + OFFSET[key as StateKey]] = value;
  }
  return next;
}

/** 申請・承認シートで使う範囲（申請内容〜差戻し日）だけに切りそろえる */
const targetCells = (mode: ModeDef, row: Row) =>
  pad(row.cells, mode.statusCol + 5).slice(0, mode.statusCol + 5);

export const contentCells = (mode: ReadyMode, values: Record<string, string>) =>
  mode.fields.map((f) => (values[f.key] ?? "").trim());

export function submittedRow(
  mode: ReadyMode,
  values: Record<string, string>,
  opts: { selfApprove: boolean; now: string },
): string[] {
  const cells = contentCells(mode, { ...values, timestamp: opts.now });
  return withState(
    mode,
    cells,
    opts.selfApprove
      ? { status: values.applicant ?? "", approval_time: opts.now, approval_comment: SELF_APPROVAL_NOTE }
      : { status: STATUS.pending, approval_time: "", approval_comment: "" },
  );
}

export function resubmittedRow(
  mode: ReadyMode,
  row: Row,
  values: Record<string, string>,
  opts: { selfApprove: boolean; now: string },
): string[] {
  const cells = contentCells(mode, { ...values, timestamp: field(mode, row, "timestamp") });
  return withState(
    mode,
    cells,
    opts.selfApprove
      ? {
          status: values.applicant ?? "",
          approval_time: opts.now,
          approval_comment: SELF_REAPPROVAL_NOTE,
          rejector_name: "",
          reject_date: "",
        }
      : {
          status: STATUS.pending,
          approval_time: "",
          approval_comment: "",
          // 差戻し一覧で「再送」と表示するために残す
          rejector_name: state(mode, row, "rejector_name"),
          reject_date: state(mode, row, "reject_date") || state(mode, row, "approval_time"),
        },
  );
}

export function withdrawnRow(mode: ReadyMode, row: Row, now: string): string[] {
  return withState(mode, targetCells(mode, row), {
    status: STATUS.removed,
    approval_time: now,
    approval_comment: "",
  });
}

export function decidedRow(
  mode: ReadyMode,
  row: Row,
  values: Record<string, string>,
  opts: { decision: "approve" | "reject" | "remove"; by: string; note: string; now: string },
): string[] {
  const cells = contentCells(mode, { ...values, timestamp: field(mode, row, "timestamp") });
  const rejected = opts.decision === "reject";
  return withState(mode, cells, {
    status: { approve: opts.by, reject: STATUS.rejected, remove: STATUS.removed }[opts.decision],
    approval_time: opts.now,
    approval_comment: opts.note,
    rejector_name: rejected ? opts.by : "",
    reject_date: rejected ? opts.now : "",
  });
}

export const reopenedRow = (mode: ReadyMode, row: Row) =>
  withState(mode, targetCells(mode, row), {
    status: STATUS.pending,
    approval_time: "",
    approval_comment: "",
    rejector_name: "",
    reject_date: "",
  });

const appendNote = (current: string, note: string) => (current ? `${current}\n${note}` : note);

export function transferRow(
  mode: ReadyMode,
  row: Row,
  opts: { by: string; note: string; now: string },
): string[] {
  const note = state(mode, row, "approval_comment");
  const cells = pad(row.cells, mode.statusCol + 3).slice(0, mode.statusCol + 3);
  return withState(mode, cells, {
    approval_comment: opts.note ? appendNote(note, `【業務担当】${opts.note}`) : note,
    process_time: opts.now,
    process_user: opts.by,
  });
}

/** 転記済みの行を上書きするとき。前回のチェック・印刷の印を消して、もう一度チェック対象に戻す。 */
export const overwriteRow = (mode: ReadyMode, transfer: string[]) =>
  withState(mode, transfer, { check_time: "", check_user: "", print_time: "" });

export const closedAsTransferredRow = (mode: ReadyMode, row: Row) =>
  withState(mode, row.cells, { status: STATUS.transferred });

export const operatorRejectedRow = (
  mode: ReadyMode,
  row: Row,
  opts: { by: string; reason: string; now: string },
) =>
  withState(mode, targetCells(mode, row), {
    status: STATUS.rejected,
    approval_time: opts.now,
    approval_comment: opts.reason,
    rejector_name: opts.by,
    reject_date: opts.now,
  });

/** チェック画面から業務担当へ戻す：元の承認者名を書き戻して、転記待ちに復帰させる */
export const backToOperatorRow = (mode: ReadyMode, target: Row, dest: Row, reason: string) =>
  withState(mode, targetCells(mode, target), {
    status: state(mode, dest, "status"),
    approval_comment: appendNote(
      state(mode, target, "approval_comment"),
      `⚠️ メンテナンスチェックからの差戻し理由: ${reason}`,
    ),
  });

export const checkedRow = (mode: ReadyMode, row: Row, opts: { by: string; now: string }) =>
  withState(mode, row.cells, { check_time: opts.now, check_user: opts.by });

export const uncheckedRow = (mode: ReadyMode, row: Row) =>
  withState(mode, row.cells, { check_time: "", check_user: "" });

export const unprintedRow = (mode: ReadyMode, row: Row) =>
  withState(mode, row.cells, { print_time: "" });

export const returnedDestRow = (
  mode: ReadyMode,
  row: Row,
  opts: { to: string; reason: string; now: string },
) =>
  withState(mode, row.cells, {
    check_time: opts.now,
    check_user: `↩️ 差戻し（${opts.to}）: ${opts.reason}`,
    print_time: `（${NOT_FOR_PRINT}・${opts.now}）`,
  });

/** 転記先に同じ申請（顧客コード＋申請日時）がすでにあるか */
export const findTransferred = (dest: Row[], row: Row) =>
  dest.find(
    (d) =>
      cellAt(d, COL.cust_code) === cellAt(row, COL.cust_code) &&
      cellAt(d, COL.timestamp) === cellAt(row, COL.timestamp),
  );

// ---- 差戻し一覧・検索 ----

export type Rejection = {
  date: string;
  applicant: string;
  customer: string;
  mode: string;
  rejector: string;
  status: "未処理" | "再送" | "削除";
};

export function rejections(mode: ModeDef, target: Row[]): Rejection[] {
  return target.flatMap((row) => {
    const status = state(mode, row, "status");
    const rejector = state(mode, row, "rejector_name");
    let label: Rejection["status"];
    if (status === STATUS.rejected) label = "未処理";
    else if (rejector && status === STATUS.pending) label = "再送";
    else if (rejector && status === STATUS.removed) label = "削除";
    else return [];
    return [
      {
        date:
          state(mode, row, "reject_date") ||
          (label === "未処理" ? state(mode, row, "approval_time") : ""),
        applicant: cellAt(row, COL.applicant),
        customer: cellAt(row, COL.cust_name),
        mode: mode.label,
        rejector,
        status: label,
      },
    ];
  });
}

export type SearchQuery = {
  code: string;
  applicant: string;
  basis: "applied" | "processed";
  from: string;
  to: string;
};

export function search(mode: ModeDef, dest: Row[], q: SearchQuery): Row[] {
  return dest.filter((row) => {
    if (q.code && cellAt(row, COL.cust_code) !== q.code) return false;
    if (q.applicant && !cellAt(row, COL.applicant).includes(q.applicant)) return false;
    if (!q.from && !q.to) return true;
    const raw = q.basis === "processed" ? state(mode, row, "process_time") : cellAt(row, COL.timestamp);
    const day = normalizeDateTime(raw).slice(0, 10);
    const bound = (d: string) => d.replaceAll("-", "/");
    return day !== "" && (!q.from || day >= bound(q.from)) && (!q.to || day <= bound(q.to));
  });
}

