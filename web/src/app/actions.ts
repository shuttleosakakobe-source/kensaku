"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { login, logout, requireUser, type User } from "@/lib/auth";
import { confirmNotice, sendNotice, unreadNotices } from "@/lib/comments";
import { baseSales, contractProducts, type Product } from "@/lib/contract";
import { currentRoutes, findCustomer, staffNameByCode, visitDates, type CurrentRoute, type Customer } from "@/lib/lookups";
import { findMode, type Mode } from "@/lib/modes";
import { canUseTab, isManager, type TabNo } from "@/lib/roles";
import { postToGas, readSheet, readSheetFresh } from "@/lib/sheets";
import { isStoreId, sheetUrl } from "@/lib/stores";
import { jstDate, jstTimestamp } from "@/lib/time";
import * as wf from "@/lib/workflow";

export type Result = {
  ok: boolean;
  message: string;
  duplicate?: boolean;
  /** 一覧が変わって入力欄ごと消えることがあるので、画面の外枠側に知らせる */
  announce?: boolean;
};

/** 利用者にそのまま見せてよいエラー */
class Problem extends Error {}
/** 画面を開いたあとに、処理する行が変わっていた */
class Stale extends Problem {
  constructor() {
    super("ほかの人が先に処理したか、内容が変わっています。最新の表示を確認してからやり直してください。");
  }
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const done = (message: string): Result => ({ ok: true, message });

async function run(work: () => Promise<Result>): Promise<Result> {
  let result: Result;
  try {
    result = await work();
  } catch (e) {
    if (!(e instanceof Error) || "digest" in e) throw e;
    if (!(e instanceof Problem)) console.error(e);
    result = { ok: false, message: e.message, announce: e instanceof Stale };
  }
  refresh();
  return result;
}

async function open(form: FormData, tab: TabNo): Promise<{ user: User; mode: Mode }> {
  const user = await requireUser();
  const mode = findMode(text(form, "mode"));
  if (!mode || !canUseTab(user.role, tab)) throw new Problem("この操作を行う権限がありません。");
  return { user, mode };
}

const sheetsOf = (user: User, mode: Mode) => user.store.modes[mode.key];
const freshTarget = async (user: User, mode: Mode) =>
  wf.toRows(await readSheetFresh(sheetsOf(user, mode).target));
const freshDest = async (user: User, mode: Mode) =>
  wf.toRows(await readSheetFresh(sheetsOf(user, mode).dest));

/** 画面で見ていた行を最新のシートから探し直し、まだ処理してよい状態かを確かめる。 */
function pick(rows: wf.Row[], ref: string, allowed: (row: wf.Row) => boolean): wf.Row {
  const row = wf.findByRef(rows, ref);
  if (!row || !allowed(row)) throw new Stale();
  return row;
}

function update(
  user: User,
  mode: Mode,
  sheet: "target" | "dest",
  action: string,
  row: wf.Row,
  updated: string[],
): Promise<void> {
  return postToGas(user.store.gasUrl, {
    action,
    target_sheet_url: sheetUrl(sheetsOf(user, mode)[sheet]),
    row_index: row.rowId,
    updated_row: updated,
    match_cust_code: wf.field(mode, row, "cust_code"),
  });
}

/** 本体の書き込みは済んでいるので、お知らせだけ失敗しても処理全体は成功として扱う。 */
async function notify(
  user: User,
  mode: Mode,
  row: { custCode: string; custName: string },
  to: string,
  comment: string,
): Promise<string> {
  if (!to) return "";
  try {
    await sendNotice(user.store, { mode: mode.label, ...row, to, comment, from: user.name });
    return "";
  } catch {
    return `（${to}さんへのお知らせは送れませんでした。直接お伝えください）`;
  }
}

const customerOf = (mode: Mode, row: wf.Row) => ({
  custCode: wf.field(mode, row, "cust_code"),
  custName: wf.field(mode, row, "cust_name"),
});

function readValues(mode: Mode, form: FormData): wf.Values {
  return Object.fromEntries(mode.fields.map((f) => [f.key, text(form, f.key)]));
}

function requireFields(mode: Mode, values: wf.Values, checkItems?: boolean) {
  const missing = wf.missingRequired(mode, values, checkItems);
  if (missing.length) throw new Problem(`${missing.map((m) => `「${m}」`).join("")}を入力してください。`);
}

// ---- ログイン ----

export async function loginAction(form: FormData): Promise<Result> {
  const store = text(form, "store");
  const email = text(form, "email");
  const password = text(form, "password");
  if (!isStoreId(store) || !email || !password) {
    return { ok: false, message: "メールアドレスとパスワードを入力してください。" };
  }
  try {
    const ok = await login({ email, password, store, remember: form.get("remember") === "on" });
    if (!ok) return { ok: false, message: "店舗・メールアドレス・パスワードのどれかが違います。" };
  } catch (e) {
    console.error(e);
    return { ok: false, message: e instanceof Error ? e.message : "ログインできませんでした。" };
  }
  redirect("/");
}

export async function logoutAction(): Promise<void> {
  await logout();
  redirect("/login");
}

// ---- 入力の補助 ----

export type CustomerInfo = {
  customer: Customer;
  routes: CurrentRoute[];
  products: Product[];
  baseSales: string;
};

export async function lookupCustomer(code: string): Promise<CustomerInfo | null> {
  const { store } = await requireUser();
  const [master, contracts] = await Promise.all([readSheet(store.customers), readSheet(store.contracts)]);
  const customer = findCustomer(master, code.trim());
  if (!customer) return null;
  const products = contractProducts(contracts, customer.code);
  return { customer, routes: currentRoutes(contracts, customer.code), products, baseSales: baseSales(products) };
}

/** 同じ顧客の、業務シートに転記済みの申請（新しい順に10件まで） */
export async function lookupPastRequests(modeKey: string, code: string): Promise<wf.Values[]> {
  const user = await requireUser();
  const mode = findMode(modeKey);
  if (!mode?.items?.copyPast || !canUseTab(user.role, 1) || !code.trim()) return [];
  return wf
    .toRows(await readSheet(user.store.modes[mode.key].dest))
    .filter((r) => wf.field(mode, r, "cust_code") === code.trim())
    .slice(-10)
    .reverse()
    .map((r) => Object.fromEntries(mode.fields.map((f) => [f.key, wf.field(mode, r, f.key)])));
}

export async function lookupStaffName(code: string): Promise<string> {
  const { store } = await requireUser();
  return code.trim() ? staffNameByCode(await readSheet(store.contracts), code.trim()) : "";
}

export async function lookupVisitDates(routes: string[]): Promise<string[]> {
  const { store } = await requireUser();
  return visitDates(await readSheet(store.roster), routes, jstDate());
}

// ---- 申請・差戻し修正 ----

export async function submitRequest(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 1);
    const values = wf.submittedValues(mode, readValues(mode, form));
    requireFields(mode, values, true);
    if (!values.applicant) values.applicant = user.name;
    const selfApprove = isManager(user.role);
    await postToGas(user.store.gasUrl, {
      action: mode.actions.submit,
      target_sheet_url: sheetUrl(sheetsOf(user, mode).target),
      full_row: wf.submittedRow(mode, values, { selfApprove, now: jstTimestamp() }),
    });
    return done(selfApprove ? "申請しました。管理職チェックは不要なので、承認済みです。" : "申請しました。");
  });
}

export async function reviseRequest(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 1);
    const row = pick(await freshTarget(user, mode), text(form, "ref"), (r) =>
      wf.isRejectedOf(mode, r, user.name),
    );
    const rejector = wf.state(mode, row, "rejector_name");
    const now = jstTimestamp();

    if (text(form, "intent") === "withdraw") {
      await update(user, mode, "target", mode.actions.remove, row, wf.withdrawnRow(mode, row, now));
      const warn = await notify(user, mode, customerOf(mode, row), rejector, "差し戻された申請を削除（取り下げ）しました。");
      return done(`申請を取り下げました。${warn}`);
    }

    const values = wf.revisedValues(mode, row, readValues(mode, form));
    requireFields(mode, values);
    if (!values.applicant) values.applicant = user.name;
    const updated = wf.resubmittedRow(mode, row, values, { selfApprove: isManager(user.role), now });
    await update(user, mode, "target", mode.actions.resubmit, row, updated);
    const customer = { custCode: values.cust_code ?? "", custName: values.cust_name ?? "" };
    const warn = await notify(user, mode, customer, rejector, "差戻しを修正し、再申請しました。");
    return done(`再申請しました。${warn}`);
  });
}

// ---- 管理職チェック ----

export async function decideRequest(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 2);
    const intent = text(form, "intent");
    if (intent !== "approve" && intent !== "reject" && intent !== "remove") throw new Problem("操作を選んでください。");
    const row = pick(await freshTarget(user, mode), text(form, "ref"), (r) => wf.isPending(mode, r));
    const values = wf.revisedValues(mode, row, readValues(mode, form));
    if (intent === "approve") requireFields(mode, values);
    const note = text(form, "note");
    const updated = wf.decidedRow(mode, row, values, { decision: intent, by: user.name, note, now: jstTimestamp() });
    await update(user, mode, "target", mode.actions[intent], row, updated);
    if (intent !== "reject") return done(intent === "approve" ? "承認しました。" : "申請を削除しました。");
    const warn = await notify(
      user,
      mode,
      { custCode: values.cust_code ?? "", custName: values.cust_name ?? "" },
      values.applicant ?? "",
      note
        ? `【管理職による差戻し】${note}`
        : "【管理職による差戻し】内容をご確認のうえ、再申請してください。",
    );
    return done(`申請者へ差し戻しました。${warn}`);
  });
}

export async function cancelApproval(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 2);
    const row = pick(await freshTarget(user, mode), text(form, "ref"), (r) => wf.canCancelApproval(mode, r));
    await update(user, mode, "target", mode.actions.resubmit, row, wf.reopenedRow(mode, row));
    return done("承認を取り消し、承認待ちに戻しました。");
  });
}

/** 選んだ複数件を、内容を変えずにまとめて承認／チェック完了にする。 */
export async function bulkProcess(form: FormData): Promise<Result> {
  return run(async () => {
    const kind = text(form, "kind") === "check" ? "check" : "approve";
    const { user, mode } = await open(form, kind === "check" ? 4 : 2);
    if (!user.store.bulkActions) throw new Problem("この店舗では一括処理を使えません。");
    const refs = form.getAll("refs").map(String);
    if (!refs.length) throw new Problem("処理する申請を選んでください。");
    const rows = kind === "check" ? await freshDest(user, mode) : await freshTarget(user, mode);
    const now = jstTimestamp();

    const processOne = async (ref: string) => {
      if (kind === "check") {
        const row = pick(rows, ref, (r) => wf.isUnchecked(mode, r));
        return update(user, mode, "dest", mode.actions.check, row, wf.checkedRow(mode, row, { by: user.name, now }));
      }
      const row = pick(rows, ref, (r) => wf.isPending(mode, r));
      const values = Object.fromEntries(mode.fields.map((f) => [f.key, wf.field(mode, row, f.key)]));
      requireFields(mode, values);
      const updated = wf.decidedRow(mode, row, values, { decision: "approve", by: user.name, note: "", now });
      return update(user, mode, "target", mode.actions.approve, row, updated);
    };

    const outcomes: PromiseSettledResult<void>[] = [];
    for (let i = 0; i < refs.length; i += 8) {
      outcomes.push(...(await Promise.allSettled(refs.slice(i, i + 8).map(processOne))));
    }
    const failures = outcomes.filter((o) => o.status === "rejected");
    const verb = kind === "check" ? "チェック完了に" : "承認";
    const count = refs.length - failures.length;
    if (!failures.length) return done(`${count}件をまとめて${verb}しました。`);
    const reason = failures[0]!.reason;
    return {
      ok: false,
      announce: true,
      message: `${count}件を${verb}しました。${failures.length}件はできませんでした: ${reason instanceof Error ? reason.message : reason}`,
    };
  });
}

// ---- 業務担当処理 ----

export async function processRequest(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 3);
    const intent = text(form, "intent");
    const row = pick(await freshTarget(user, mode), text(form, "ref"), (r) => wf.isTransferable(mode, r));
    const now = jstTimestamp();
    const applicant = wf.field(mode, row, "applicant");
    const approver = wf.state(mode, row, "status");

    if (intent === "reject") {
      const reason = text(form, "reason_for_return");
      if (!reason) throw new Problem("差戻し理由を入力してください。");
      const updated = wf.operatorRejectedRow(mode, row, { by: user.name, reason, now });
      await update(user, mode, "target", mode.actions.reject, row, updated);
      const warn = await notify(user, mode, customerOf(mode, row), applicant, `【業務担当による差戻し】${reason}`);
      return done(`申請者へ差し戻しました。${warn}`);
    }

    const note = text(form, "note");
    const transfer = wf.transferRow(mode, row, { by: user.name, note, now });
    const existing = wf.findTransferred(await freshDest(user, mode), row);

    if (existing && intent === "transfer") {
      return {
        ok: false,
        duplicate: true,
        message: "この申請はすでに転記されています。転記済みの内容を残すか、今回の内容で上書きするかを選んでください。",
      };
    }
    if (existing) {
      if (intent !== "overwrite" && intent !== "discard") throw new Problem("操作を選んでください。");
      if (intent === "overwrite") {
        await update(user, mode, "dest", mode.actions.check, existing, wf.overwriteRow(mode, transfer));
      }
      await update(user, mode, "target", mode.actions.approve, row, wf.closedAsTransferredRow(mode, row));
      if (intent === "discard") return done("転記済みの内容を残して、この申請を終了しました。");
    } else {
      await postToGas(user.store.gasUrl, {
        action: mode.actions.transfer,
        target_sheet_url: sheetUrl(sheetsOf(user, mode).target),
        dest_sheet_url: sheetUrl(sheetsOf(user, mode).dest),
        row_index: row.rowId,
        transfer_row: transfer,
        status_col: mode.statusCol + 1,
      });
    }

    let warn = "";
    if (note) {
      for (const to of new Set([applicant, approver])) {
        warn += await notify(user, mode, customerOf(mode, row), to, note);
      }
    }
    return done(`${existing ? "今回の内容で上書きしました" : "業務シートへ転記しました"}。${warn}`);
  });
}

// ---- メンテナンスチェック ----

async function returnToEarlierStep(
  user: User,
  mode: Mode,
  row: wf.Row,
  to: "業務担当" | "申請者",
  reason: string,
): Promise<string> {
  const target = (await freshTarget(user, mode)).filter(
    (r) => wf.state(mode, r, "status") === wf.STATUS.transferred,
  );
  const origin = wf.findTransferred(target, row);
  if (!origin) throw new Problem("元の申請が見つかりませんでした。ほかの人がすでに処理した可能性があります。");
  const now = jstTimestamp();

  if (to === "業務担当") {
    await update(user, mode, "target", mode.actions.approve, origin, wf.backToOperatorRow(mode, origin, row, reason));
  } else {
    const updated = wf.operatorRejectedRow(mode, origin, { by: user.name, reason, now });
    await update(user, mode, "target", mode.actions.reject, origin, updated);
  }
  await update(user, mode, "dest", mode.actions.check, row, wf.returnedDestRow(mode, row, { to, reason, now }));

  const customer = customerOf(mode, row);
  const approver = wf.state(mode, row, "status");
  let warn = "";
  if (approver !== user.name) {
    warn += await notify(user, mode, customer, approver, `【${to}への差戻し】${reason}`);
  }
  if (to === "申請者") {
    const applicant = wf.field(mode, origin, "applicant");
    warn += await notify(user, mode, customer, applicant, `【メンテナンスチェックによる差戻し】${reason}`);
  }
  return warn;
}

export async function cancelTransfer(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 3);
    const row = pick(await freshDest(user, mode), text(form, "ref"), (r) => wf.canCancelTransfer(mode, r));
    const warn = await returnToEarlierStep(user, mode, row, "業務担当", "業務担当による転記取り消し");
    return done(`転記を取り消し、転記待ちに戻しました。${warn}`);
  });
}

export async function checkRequest(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 4);
    const row = pick(await freshDest(user, mode), text(form, "ref"), (r) => wf.isUnchecked(mode, r));
    if (text(form, "intent") === "return") {
      const to = text(form, "return_to") === "申請者" ? "申請者" : "業務担当";
      const reason = text(form, "reason_for_return");
      if (!reason) throw new Problem("差戻し理由を入力してください。");
      const warn = await returnToEarlierStep(user, mode, row, to, reason);
      return done(`${to}へ差し戻しました。${warn}`);
    }
    const updated = wf.checkedRow(mode, row, { by: user.name, now: jstTimestamp() });
    await update(user, mode, "dest", mode.actions.check, row, updated);
    return done("チェックを完了しました。");
  });
}

export async function cancelCheck(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 4);
    const row = pick(await freshDest(user, mode), text(form, "ref"), (r) => wf.canCancelCheck(mode, r));
    await update(user, mode, "dest", mode.actions.check, row, wf.uncheckedRow(mode, row));
    return done("チェックを取り消し、未チェックに戻しました。");
  });
}

// ---- 印刷 ----

async function pickPrintRows(user: User, mode: Mode, form: FormData): Promise<wf.Row[]> {
  const refs = form.getAll("refs").map(String);
  if (!refs.length || refs.length > mode.print.baseRows.length) throw new Stale();
  const rows = await freshDest(user, mode);
  return refs.map((ref) => pick(rows, ref, (r) => wf.isPrintable(mode, r)));
}

export async function preparePrint(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 5);
    const rows = await pickPrintRows(user, mode, form);
    const storeName = wf.field(mode, rows[0]!, "store_name");
    const title = `${storeName || "未設定の加盟店"} 様`;
    const { baseRows, storeCell, cells } = mode.print;
    await postToGas(user.store.gasUrl, {
      action: "SYNC_PRINT_STORE_DATA",
      print_sheet_url: sheetUrl(sheetsOf(user, mode).print),
      store_name: storeName,
      ...(storeCell === "C1" ? { c1_value: title } : { header_cells: [{ cell: storeCell, value: title }] }),
      // 使わない枠も空で送り、前に印刷した内容が残らないようにする
      blocks: baseRows.map((start, i) => {
        const row = rows[i];
        return {
          start_row: start,
          cells: row
            ? cells((key) => wf.field(mode, row, key))
            : cells(() => "").map((c) => ({ ...c, value: "" })),
        };
      }),
    });
    return done("印刷用シートに反映しました。");
  });
}

export async function markPrinted(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 5);
    const rows = await pickPrintRows(user, mode, form);
    await postToGas(user.store.gasUrl, {
      action: "MARK_PRINTED",
      target_sheet_url: sheetUrl(sheetsOf(user, mode).dest),
      row_indices: rows.map((r) => r.rowId),
      row_keys: rows.map((r) => wf.field(mode, r, "timestamp")),
      print_time: jstTimestamp(),
      print_col: mode.statusCol + wf.OFFSET.print_time + 1,
    });
    return done("印刷済みにしました。");
  });
}

export async function cancelPrint(form: FormData): Promise<Result> {
  return run(async () => {
    const { user, mode } = await open(form, 5);
    const row = pick(await freshDest(user, mode), text(form, "ref"), (r) => wf.canCancelPrint(mode, r));
    await update(user, mode, "dest", mode.actions.check, row, wf.unprintedRow(mode, row));
    return done("印刷済みを解除しました。");
  });
}

// ---- お知らせ ----

export async function confirmNoticeAction(form: FormData): Promise<Result> {
  return run(async () => {
    const user = await requireUser();
    const id = Number(text(form, "row_id"));
    const timestamp = text(form, "timestamp");
    const notice = (await unreadNotices(user.store, user.name)).find(
      (n) => n.rowId === id && n.timestamp === timestamp,
    );
    if (!notice) throw new Stale();
    await confirmNotice(user.store, notice);
    return done("確認済みにしました。");
  });
}
