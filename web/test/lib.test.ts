import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/csv";
import { currentRoutes, findCustomer, visitDates } from "@/lib/lookups";
import { MODES, readyMode } from "@/lib/modes";
import { canUseTab, normalizeRole, visibleTabs } from "@/lib/roles";
import { jstTimestamp } from "@/lib/time";
import * as wf from "@/lib/workflow";

const mode = readyMode("route")!;
const at = (iso: string) => new Date(`${iso}+09:00`);
const content = ["2026/12/20 10:00:00", "佐藤", "100101", "喫茶", "店", "2201", "11012", "12", "岡本", "15015", "15", "西", "2027/01/05", "申請者の声", "理由", "店長"];
const row = (...state: string[]): wf.Row => ({ rowId: 5, cells: [...content, ...state] });
const values = Object.fromEntries(mode.fields.map((f, i) => [f.key, content[i]!]));

describe("CSV", () => {
  it("改行・引用符・NA・先頭ゼロをそのまま読む", () => {
    expect(parseCsv('"a","b"\n"1行目\n2行目","""引用"", NA"\r\n"007",""\n')).toEqual([
      ["a", "b"],
      ["1行目\n2行目", '"引用", NA'],
      ["007", ""],
    ]);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv("a,b")).toEqual([["a", "b"]]);
  });
  it("空行があっても、シートの行番号がずれない", () => {
    const rows = wf.toRows(parseCsv('"見出し","x","y"\n"","",""\n"2026/12/20 10:00:00","佐藤","1"'));
    expect(rows.map((r) => r.rowId)).toEqual([3]);
  });
});

describe("権限", () => {
  it("権限ごとに使えるタブが決まる", () => {
    expect(visibleTabs("1")).toEqual([1, 2, 6]);
    expect(canUseTab("2", 2)).toBe(false);
    expect(normalizeRole(" 3.0 ")).toBe("3");
    expect(visibleTabs("")).toEqual([1, 6]);
  });
});

describe("状態の判定", () => {
  it("承認者名が入っていれば承認済み、決まった状態語なら違う", () => {
    expect(wf.isApproved(mode, row("田中"))).toBe(true);
    for (const s of ["", "申請中", "差戻し", "削除", "業務転記済"]) expect(wf.isApproved(mode, row(s))).toBe(false);
  });
  it("権限者本人の申請は、承認日の17時から業務担当に見える", () => {
    const self = row("高橋", "2026/12/20 10:00:00", wf.SELF_APPROVAL_NOTE);
    expect(wf.isTransferable(mode, self, at("2026-12-20T16:59:59"))).toBe(false);
    expect(wf.isTransferable(mode, self, at("2026-12-20T17:00:00"))).toBe(true);
    const evening = row("高橋", "2026/12/20 18:00:00", wf.SELF_APPROVAL_NOTE);
    expect(wf.isTransferable(mode, evening, at("2026-12-20T18:00:01"))).toBe(true);
    expect(wf.isTransferable(mode, row("田中", "2026/12/20 10:00:00"), at("2026-12-20T10:01:00"))).toBe(true);
  });
  it("取り消せるのは当日の分だけ", () => {
    const r = row("田中", "2026/12/20 10:00:00");
    expect(wf.canCancelApproval(mode, r, at("2026-12-20T23:59:00"))).toBe(true);
    expect(wf.canCancelApproval(mode, r, at("2026-12-21T00:01:00"))).toBe(false);
  });
  it("右端の空の列が省略されていても、未チェックとして数える", () => {
    const dest = [row("田中", "t", "", "2026/12/20 11:00:00", "鈴木")];
    const operator = { name: "鈴木", role: "3" };
    expect(wf.pendingCounts(mode, [], dest, operator)).toEqual({ 1: 0, 3: 0, 4: 1, 5: 0 });
    expect(wf.pendingCounts(mode, [row("申請中")], dest, { name: "佐藤", role: "2" })).toEqual({ 1: 0 });
  });
});

describe("行の照合", () => {
  it("行番号がずれても同じ内容の行を見つけ、内容が変わっていれば見つけない", () => {
    const original = row("申請中");
    const ref = wf.rowRef(original);
    const other = { rowId: 5, cells: [...original.cells.with(2, "999")] };
    expect(wf.findByRef([other, { ...original, rowId: 6 }], ref)?.rowId).toBe(6);
    expect(wf.findByRef([other], ref)).toBeUndefined();
    expect(wf.findByRef([row("申請中", "", "")], ref)?.rowId).toBe(5);
  });
});

describe("書き込む行（列の位置は現行アプリと同じ）", () => {
  const now = "2026/12/21 09:00:00";
  it("申請・承認・差戻し", () => {
    expect(wf.submittedRow(mode, values, { selfApprove: false, now })).toEqual([now, ...content.slice(1), "申請中", "", ""]);
    expect(wf.submittedRow(mode, values, { selfApprove: true, now }).slice(16)).toEqual(["佐藤", now, wf.SELF_APPROVAL_NOTE]);
    const decide = (decision: "approve" | "reject" | "remove") =>
      wf.decidedRow(mode, row("申請中"), values, { decision, by: "田中", note: "メモ", now });
    expect(decide("approve")).toEqual([...content, "田中", now, "メモ", "", ""]);
    expect(decide("reject")).toEqual([...content, "差戻し", now, "メモ", "田中", now]);
    expect(decide("remove")).toEqual([...content, "削除", now, "メモ", "", ""]);
  });
  it("再申請しても、差し戻した人は残る（再送と表示するため）", () => {
    const rejected = row("差戻し", "t1", "理由", "田中", "t2");
    const again = wf.resubmittedRow(mode, rejected, values, { selfApprove: false, now });
    expect(again.slice(16)).toEqual(["申請中", "", "", "田中", "t2"]);
    expect(wf.rejections(mode, [{ rowId: 2, cells: again }])[0]).toMatchObject({ status: "再送", rejector: "田中" });
  });
  it("転記の行には差戻し情報の代わりに処理日時と処理者が入る", () => {
    const approved = row("田中", "t1", "社内メモ", "前の差戻し者", "前の日時");
    expect(wf.transferRow(mode, approved, { by: "鈴木", note: "連絡", now }).slice(16)).toEqual([
      "田中", "t1", "社内メモ\n【業務担当】連絡", now, "鈴木",
    ]);
  });
  it("チェック画面から戻した行は、印刷の一覧に出ない", () => {
    const dest = row("田中", "t1", "", "t2", "鈴木");
    const cells = wf.returnedDestRow(mode, dest, { to: "業務担当", reason: "確認", now });
    const back = { rowId: 5, cells };
    expect(cells).toHaveLength(24);
    expect(wf.isPrintable(mode, back) || wf.isUnchecked(mode, back)).toBe(false);
    expect(wf.canCancelPrint(mode, back, at("2026-12-21T10:00:00"))).toBe(false);
    const origin = wf.backToOperatorRow(mode, row("業務転記済", "t1", "メモ"), dest, "確認");
    expect(wf.isApproved(mode, { rowId: 5, cells: origin })).toBe(true);
    expect(origin[18]).toBe("メモ\n⚠️ メンテナンスチェックからの差戻し理由: 確認");
  });
  it("上書き転記では、前回のチェックと印刷の印を消す", () => {
    const t = wf.transferRow(mode, row("田中", "t", ""), { by: "鈴木", note: "", now });
    expect(wf.overwriteRow(mode, t).slice(21)).toEqual(["", "", ""]);
  });
});

describe("参照データ", () => {
  it("ご契約データからルートコードを作る", () => {
    const line = (day: string, staff: string, weeks: string[]) => ["A1", "", "", "", staff, "岡本", day, "", "", "", "", "", ...weeks];
    const data = [["見出し"], line("4", "7", ["1", "0", "", "2"]), line("4", "7", ["1", "0", "0", "0"])];
    expect(currentRoutes(data, "A1").map((r) => r.route)).toEqual(["14007", "44007"]);
  });
  it("同じ顧客コードが複数あれば最後の行を使う", () => {
    expect(findCustomer([["h"], ["旧店", "A1", "旧", "", "1"], ["新店", "A1", "新", "", "2"]], "A1")?.storeName).toBe("新店");
  });
  it("担当表の月日に、今日以降の年を補う", () => {
    const roster = [["日付", "曜日", "基本", "岡本"], ["12/22", "", "", "14007"], ["1/5", "", "", "14007"], ["12/23", "", "", "14007"], ["2/30", "", "", "14007"]];
    expect(visitDates(roster, ["14007"], "2026/12/23")).toEqual(["2026/12/23", "2027/01/05", "2027/12/22"]);
  });
});

it("日本時間で書き込む", () => {
  expect(jstTimestamp(new Date("2026-12-22T15:00:00Z"))).toBe("2026/12/23 00:00:00");
});

it("どの種類も、状態の列がほかと重ならない位置にある", () => {
  expect(mode.fields).toHaveLength(mode.statusCol);
  expect(MODES).toHaveLength(9);
});
