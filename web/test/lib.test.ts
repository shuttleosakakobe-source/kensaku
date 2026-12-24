import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/csv";
import { baseSales, contractCount, contractProducts, formatYen, monthlyAmount, productLabels, wholeYen } from "@/lib/contract";
import { currentRoutes, findCustomer, rosterMismatch, visitDates } from "@/lib/lookups";
import { MODES, findMode } from "@/lib/modes";
import { canUseTab, normalizeRole, visibleTabs } from "@/lib/roles";
import { jstTimestamp } from "@/lib/time";
import * as wf from "@/lib/workflow";

const mode = findMode("route")!;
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

it("どの種類も、申請内容の項目数と状態の列の位置が一致する", () => {
  expect(MODES).toHaveLength(9);
  for (const m of MODES) {
    expect([m.key, m.fields.length]).toEqual([m.key, m.statusCol]);
    expect(new Set(m.fields.map((f) => f.key)).size).toBe(m.fields.length);
  }
});

describe("商品のある申請", () => {
  const order = findMode("order")!;
  const cc = findMode("cc")!;
  const filled = (m: typeof order, more: wf.Values) => ({
    ...Object.fromEntries(m.fields.filter((f) => f.required).map((f) => [f.key, "x"])),
    ...more,
  });

  it("商品記号を入れた行だけ、残りの項目も必須になる", () => {
    expect(wf.missingRequired(order, filled(order, {}))).toEqual([]);
    expect(wf.missingRequired(order, filled(order, { item2_code: "M-75", item2_qty: "1" }))).toEqual(["商品2の単価", "商品2の伝票出力"]);
    expect(wf.missingRequired(order, filled(order, { item1_qty: "1" }))).toContain("商品1の商品コード");
  });
  it("契約内容変更は、A〜D週のどれかが必要。「0」も入力とみなす", () => {
    const side = { item1_after_code: "M-75", item1_after_price: "100", item1_after_cycle: "4" };
    expect(wf.missingRequired(cc, filled(cc, side), true)).toEqual(["商品1の変更後契約数（A〜D週のどれか）"]);
    expect(wf.missingRequired(cc, filled(cc, { ...side, item1_after_c: "0" }), true)).toEqual([]);
  });
  it("増減金額はサーバーで計算し、送られてきた値は使わない", () => {
    const values = wf.submittedValues(cc, {
      item1_before_price: "1100", item1_before_cycle: "4", item1_before_a: "1",
      item1_after_price: "1430", item1_after_cycle: "2", item1_after_a: "1", item1_after_c: "1",
      amount_diff: "999",
    });
    expect(values.amount_diff).toBe("1760");
  });
  it("商品発注以外は、差戻しの修正や承認で商品を書き換えられない", () => {
    const cells = cc.fields.map((f) => (f.key === "item1_after_code" ? "M-90" : ""));
    const revised = wf.revisedValues(cc, { rowId: 2, cells }, { item1_after_code: "改変", reason: "新しい理由" });
    expect([revised.item1_after_code, revised.reason]).toEqual(["M-90", "新しい理由"]);
    const editable = wf.revisedValues(order, { rowId: 2, cells: order.fields.map(() => "") }, { item1_code: "M-75" });
    expect(editable.item1_code).toBe("M-75");
  });
  it("種別が「その他」でなければ、その他の内容は保存しない", () => {
    const ot = findMode("ot")!;
    expect(wf.submittedValues(ot, { category: "コメント", category_detail: "残り" }).category_detail).toBe("");
    expect(wf.submittedValues(ot, { category: "その他", category_detail: "宛名" }).category_detail).toBe("宛名");
  });
});

describe("契約の商品と金額", () => {
  const line = (code: string, price: string, cycle: string, weeks: string[]) => ["A1", "", "", "", "", "", "", "", price, "", code, cycle, ...weeks];
  const products = contractProducts(
    [["見出し"], line("M-75", "1100", "4", ["1", "0", "2", "0"]), line("M-75", "990", "2", ["1", "", "1", ""]), line("", "5", "4", ["1"])],
    "A1",
  );
  it("記号の無い行を除き、同じ記号が重なるときだけ内訳を添える", () => {
    expect(productLabels(products)).toEqual(["M-75（単価1100/周期4/A1B0C2D0）", "M-75（単価990/周期2/A1B-C1D-）"]);
    expect(productLabels(products.slice(0, 1))).toEqual(["M-75"]);
  });
  it("契約数・月額・基礎売上", () => {
    expect(contractCount(["1", "", "1", ""])).toBe("1");
    expect(contractCount(["1", "0", "2", "0"])).toBe("3");
    expect(contractCount(["0", "", "", ""])).toBe("0");
    expect(contractCount(["", "", "", ""])).toBe("");
    expect(monthlyAmount(products[0]!)).toBe(3300);
    expect(monthlyAmount({ price: "1,200", cycle: "0", weeks: ["1"] })).toBe(0);
    expect(baseSales(products)).toBe("5283");
    expect([wholeYen(0.5), wholeYen(1.5), wholeYen(-0.4)]).toEqual(["0", "2", "0"]);
    expect([formatYen("-1234"), formatYen(""), formatYen("未定")]).toEqual(["-1,234円", "", "未定"]);
  });
});

it("担当表と違うルートの発注だけに注意を出す", () => {
  const roster = [["日付", "曜日", "基本", "岡本"], ["1/5", "", "", "14007"], ["1/6", "", "", ""]];
  const check = (date: string, route: string, staff = "岡本") => rosterMismatch(roster, { date, route, staff });
  expect(check("2027/01/05", "14007")).toBe("");
  expect(check("2027/01/05", "11007")).toContain("「14007」");
  expect(check("2027/01/06", "14007")).toContain("割り当てがありません");
  expect(check("2027/01/07", "14007") + check("2027/01/05", "1", "別の人")).toBe("");
});
