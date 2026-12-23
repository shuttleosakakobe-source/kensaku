import "server-only";
import { postToGas, readSheet } from "./sheets";
import { sheetUrl, type Store } from "./stores";
import { jstTimestamp } from "./time";

/** 業務連絡シート: A=日時 B=種類 C=顧客コード D=顧客名 E=宛先 F=本文 G=記入者 H=確認済み I=確認日時 */
export type Notice = {
  rowId: number;
  timestamp: string;
  mode: string;
  custCode: string;
  custName: string;
  comment: string;
  from: string;
};

export async function unreadNotices(store: Store, userName: string): Promise<Notice[]> {
  if (!userName) return [];
  const rows = await readSheet(store.staffComments);
  return rows
    .map((r, i) => ({ r, rowId: i + 1 }))
    .slice(1)
    .filter(({ r }) => (r[4] ?? "").trim() === userName && !(r[7] ?? "").trim())
    .map(({ r, rowId }) => ({
      rowId,
      timestamp: r[0] ?? "",
      mode: r[1] ?? "",
      custCode: r[2] ?? "",
      custName: r[3] ?? "",
      comment: r[5] ?? "",
      from: r[6] ?? "",
    }))
    .reverse();
}

export function sendNotice(
  store: Store,
  n: { mode: string; custCode: string; custName: string; to: string; comment: string; from: string },
): Promise<void> {
  return postToGas(store.gasUrl, {
    action: "SEND_STAFF_COMMENT",
    target_sheet_url: sheetUrl(store.staffComments),
    full_row: [jstTimestamp(), n.mode, n.custCode, n.custName, n.to, n.comment, n.from, "", ""],
  });
}

export function confirmNotice(store: Store, notice: Notice): Promise<void> {
  return postToGas(store.gasUrl, {
    action: "CONFIRM_STAFF_COMMENT",
    target_sheet_url: sheetUrl(store.staffComments),
    row_index: notice.rowId,
    row_key: notice.timestamp,
    cust_code: notice.custCode,
    confirmed_time: jstTimestamp(),
  });
}
