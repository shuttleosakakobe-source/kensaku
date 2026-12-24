import type { ReactNode } from "react";
import {
  cancelApproval,
  cancelCheck,
  cancelPrint,
  cancelTransfer,
  checkRequest,
  decideRequest,
  processRequest,
  reviseRequest,
  type Result,
} from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { BulkPanel } from "@/components/bulk-panel";
import { EditFields, InternalNote, ReadFields } from "@/components/fields";
import { PrintPage } from "@/components/print-page";
import { RequestForm } from "@/components/request-form";
import { RouteRequestForm } from "@/components/route-request-form";
import type { User } from "@/lib/auth";
import { rosterMismatch } from "@/lib/lookups";
import type { Mode } from "@/lib/modes";
import { readSheet } from "@/lib/sheets";
import * as wf from "@/lib/workflow";

export type TabProps = {
  user: User;
  mode: Mode;
  target: wf.Row[];
  dest: wf.Row[];
  query: Record<string, string>;
};

const newestFirst = (rows: wf.Row[]) => rows.toReversed();
const get = (mode: Mode, row: wf.Row, key: string) => wf.field(mode, row, key);
const customer = (mode: Mode, row: wf.Row) =>
  `${get(mode, row, "cust_name") || "（顧客名なし）"}（${get(mode, row, "cust_code")}）`;

function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

function Card({ row, title, meta, open, children }: { row: wf.Row; title: string; meta: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details className="card" open={open} data-row={row.rowId}>
      <summary>
        <span className="card-title">{title}</span>
        <span className="card-meta">{meta}</span>
      </summary>
      <div className="card-body">{children}</div>
    </details>
  );
}

function RowForm({
  mode,
  row,
  action,
  children,
  duplicateChoices,
}: {
  mode: Mode;
  row: wf.Row;
  action: (form: FormData) => Promise<Result>;
  children: ReactNode;
  duplicateChoices?: ReactNode;
}) {
  return (
    <ActionForm action={action} duplicateChoices={duplicateChoices}>
      <input type="hidden" name="mode" value={mode.key} />
      <input type="hidden" name="ref" value={wf.rowRef(row)} />
      {children}
    </ActionForm>
  );
}

/** 当日処理した分を元に戻すための一覧（どのタブも同じ形） */
function UndoList({
  mode,
  rows,
  title,
  describe,
  action,
  button,
}: {
  mode: Mode;
  rows: wf.Row[];
  title: string;
  describe: (row: wf.Row) => string;
  action: (form: FormData) => Promise<Result>;
  button: string;
}) {
  return (
    <details className="card subtle">
      <summary>
        {title}（{rows.length}件）
      </summary>
      <ul className="card-body undo-list">
        {!rows.length && <li className="hint">今日処理した分は、ここから元に戻せます。</li>}
        {newestFirst(rows).map((row) => (
          <li key={wf.rowRef(row)}>
            <div>
              {customer(mode, row)}
              <small>{describe(row)}</small>
            </div>
            <RowForm mode={mode} row={row} action={action}>
              <SubmitButton confirm="もう一度押すと取り消します">{button}</SubmitButton>
            </RowForm>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Summary({ mode, row }: { mode: Mode; row: wf.Row }) {
  const [main, ...rest] = mode.summary((key) => get(mode, row, key));
  return (
    <>
      <span className="route">{main}</span>
      {rest.map((text) => <span key={text}>{text}</span>)}
    </>
  );
}

export function ApplyTab({ user, mode, target }: TabProps) {
  const rows = target.filter((r) => wf.isRejectedOf(mode, r, user.name));
  return (
    <>
      {rows.length > 0 && (
        <section>
          <h2>修正が必要な申請</h2>
          {newestFirst(rows).map((row) => (
            <Card key={wf.rowRef(row)} row={row} title={customer(mode, row)} meta={`差戻し理由: ${get(mode, row, "approval_comment") || "記入なし"}`}>
              <RowForm mode={mode} row={row} action={reviseRequest}>
                <EditFields mode={mode} row={row} />
                <div className="actions">
                  <SubmitButton kind="primary" intent="resubmit">修正して再申請</SubmitButton>
                  <SubmitButton kind="danger" intent="withdraw" confirm="もう一度押すと取り下げます">この申請を取り下げる</SubmitButton>
                </div>
              </RowForm>
            </Card>
          ))}
        </section>
      )}
      {mode.key === "route" ? (
        <RouteRequestForm userName={user.name} />
      ) : (
        <RequestForm modeKey={mode.key} userName={user.name} />
      )}
    </>
  );
}

export async function ApproveTab({ user, mode, target }: TabProps) {
  const rows = target.filter((r) => wf.isPending(mode, r));
  const check = rows.length ? mode.rosterCheck : undefined;
  // 担当表が読めなくても、承認の作業は止めない
  const roster = check ? await readSheet(user.store.roster).catch(() => []) : [];
  const mismatch = (row: wf.Row) =>
    check
      ? rosterMismatch(roster, {
          date: get(mode, row, check.date),
          route: get(mode, row, check.route),
          staff: get(mode, row, check.staff),
        })
      : "";
  const missing = (row: wf.Row) =>
    wf.missingRequired(mode, Object.fromEntries(mode.fields.map((f) => [f.key, get(mode, row, f.key)])));
  return (
    <>
      {!rows.length && <Empty>承認待ちの申請はありません。</Empty>}
      {user.store.bulkActions && (
        <BulkPanel
          mode={mode.key}
          kind="approve"
          items={newestFirst(rows).map((row) => {
            const m = missing(row);
            return {
              ref: wf.rowRef(row),
              label: customer(mode, row),
              ...(m.length ? { blocked: `${m.join("・")}が空欄のため選べません` } : {}),
            };
          })}
        />
      )}
      {newestFirst(rows).map((row) => (
        <Card key={wf.rowRef(row)} row={row} title={customer(mode, row)} meta={<><Summary mode={mode} row={row} /><span>{get(mode, row, "applicant")}</span>{mismatch(row) && <span className="state open">担当表と不一致</span>}</>}>
          {mismatch(row) && <p className="caution">{mismatch(row)}</p>}
          <RowForm mode={mode} row={row} action={decideRequest}>
            <EditFields mode={mode} row={row} />
            <label className="field">
              <span>管理職コメント・差戻し理由</span>
              <input name="note" autoComplete="off" />
            </label>
            <div className="actions">
              <SubmitButton kind="primary" intent="approve">承認</SubmitButton>
              <SubmitButton intent="reject">差し戻す</SubmitButton>
              <SubmitButton kind="danger" intent="remove" confirm="もう一度押すと削除します">削除</SubmitButton>
            </div>
          </RowForm>
        </Card>
      ))}
      <UndoList
        mode={mode}
        rows={target.filter((r) => wf.canCancelApproval(mode, r))}
        title="今日承認した申請（転記待ち）"
        describe={(r) => `${get(mode, r, "status")}が承認・${get(mode, r, "approval_time")}`}
        action={cancelApproval}
        button="承認を取り消す"
      />
    </>
  );
}

export function ProcessTab({ mode, target, dest }: TabProps) {
  const rows = target.filter((r) => wf.isTransferable(mode, r));
  return (
    <>
      {!rows.length && <Empty>転記待ちの申請はありません。</Empty>}
      {newestFirst(rows).map((row) => (
        <Card key={wf.rowRef(row)} row={row} title={customer(mode, row)} meta={<><Summary mode={mode} row={row} /><span>承認 {get(mode, row, "status")}</span></>}>
          <InternalNote note={get(mode, row, "approval_comment")} />
          <ReadFields mode={mode} row={row} />
          <RowForm
            mode={mode}
            row={row}
            action={processRequest}
            duplicateChoices={
              <>
                <SubmitButton intent="discard">転記済みの内容を残して終了</SubmitButton>
                <SubmitButton intent="overwrite">今回の内容で上書き</SubmitButton>
              </>
            }
          >
            <div className="grid">
              <label className="field span-3">
                <span>申請者への連絡（転記するとき・任意）</span>
                <textarea name="note" rows={2} />
              </label>
              <label className="field span-3">
                <span>差戻し理由（差し戻すときだけ）</span>
                <textarea name="reason_for_return" rows={2} />
              </label>
            </div>
            <div className="actions">
              <SubmitButton kind="primary" intent="transfer">業務シートへ転記</SubmitButton>
              <SubmitButton intent="reject">申請者へ差し戻す</SubmitButton>
            </div>
          </RowForm>
        </Card>
      ))}
      <UndoList
        mode={mode}
        rows={dest.filter((r) => wf.canCancelTransfer(mode, r))}
        title="今日転記した申請（チェック待ち）"
        describe={(r) => `${get(mode, r, "process_user")}が転記・${get(mode, r, "process_time")}`}
        action={cancelTransfer}
        button="転記を取り消す"
      />
    </>
  );
}

export function CheckTab({ user, mode, dest, query }: TabProps) {
  const unchecked = dest.filter((r) => wf.isUnchecked(mode, r));
  const showAll = query.all === "1";
  const rows = showAll ? newestFirst(dest) : [...unchecked];
  if (query.sort === "store") {
    rows.sort((a, b) => get(mode, a, "store_name").localeCompare(get(mode, b, "store_name"), "ja"));
  }
  return (
    <>
      <form className="filters">
        <input type="hidden" name="tab" value="4" />
        <label className="check"><input type="checkbox" name="all" value="1" defaultChecked={showAll} />チェック済みも表示</label>
        <label className="check"><input type="checkbox" name="sort" value="store" defaultChecked={query.sort === "store"} />加盟店順に並べる</label>
        <button className="button plain">表示を更新</button>
      </form>
      {!rows.length && <Empty>チェック待ちの申請はありません。</Empty>}
      {user.store.bulkActions && (
        <BulkPanel mode={mode.key} kind="check" items={unchecked.map((row) => ({ ref: wf.rowRef(row), label: customer(mode, row) }))} />
      )}
      {rows.map((row) => {
        const checked = !wf.isUnchecked(mode, row);
        return (
          <Card
            key={wf.rowRef(row)}
            row={row}
            title={customer(mode, row)}
            meta={<><Summary mode={mode} row={row} /><span>{get(mode, row, "store_name") || "加盟店未設定"}</span>{checked && <span>チェック済み</span>}</>}
          >
            <InternalNote note={get(mode, row, "approval_comment")} />
            <ReadFields
              mode={mode}
              row={row}
              extra={[
                ["承認者", get(mode, row, "status")],
                ["処理者", get(mode, row, "process_user")],
                ["チェック", [get(mode, row, "check_time"), get(mode, row, "check_user")].filter(Boolean).join(" ")],
              ]}
            />
            {!checked && (
              <RowForm mode={mode} row={row} action={checkRequest}>
                <div className="actions">
                  <SubmitButton kind="primary" intent="done">チェック完了</SubmitButton>
                </div>
                <div className="return-row">
                  <label className="field">
                    <span>差戻し先</span>
                    <select name="return_to">
                      <option>業務担当</option>
                      <option>申請者</option>
                    </select>
                  </label>
                  <label className="field grow">
                    <span>差戻し理由</span>
                    <input name="reason_for_return" autoComplete="off" />
                  </label>
                  <SubmitButton intent="return">差し戻す</SubmitButton>
                </div>
              </RowForm>
            )}
          </Card>
        );
      })}
      <UndoList
        mode={mode}
        rows={dest.filter((r) => wf.canCancelCheck(mode, r))}
        title="今日チェックした申請（印刷待ち）"
        describe={(r) => `${get(mode, r, "check_user")}がチェック・${get(mode, r, "check_time")}`}
        action={cancelCheck}
        button="チェックを取り消す"
      />
    </>
  );
}

export function PrintTab({ mode, dest, query }: TabProps) {
  const rows = dest.filter((r) => wf.isPrintable(mode, r));
  const storeOf = (r: wf.Row) => get(mode, r, "store_name") || "未設定の加盟店";
  const stores = [...new Set(rows.map(storeOf))].sort((a, b) => a.localeCompare(b, "ja"));
  const selected = stores.find((s) => s === query.store) ?? stores[0];
  const mine = rows.filter((r) => storeOf(r) === selected);
  const size = mode.print.baseRows.length;
  const pages = Array.from({ length: Math.ceil(mine.length / size) }, (_, i) => mine.slice(i * size, (i + 1) * size));

  return (
    <>
      {!rows.length && <Empty>印刷待ちの申請はありません。チェックが終わった申請がここに並びます。</Empty>}
      {stores.length > 0 && (
        <nav className="chips" aria-label="加盟店">
          {stores.map((s) => (
            <a key={s} className="chip" href={`?${new URLSearchParams({ tab: "5", store: s })}`} aria-current={s === selected ? "true" : undefined}>
              {s}（{rows.filter((r) => storeOf(r) === s).length}）
            </a>
          ))}
        </nav>
      )}
      {pages.map((page, i) => (
        <PrintPage
          key={page.map(wf.rowRef).join()}
          mode={mode.key}
          refs={page.map(wf.rowRef)}
          storeName={selected!}
          title={`${selected} 様　${i + 1} / ${pages.length}ページ`}
        >
          <ol className="print-preview">
            {page.map((row) => (
              <li key={row.rowId}>
                <InternalNote note={get(mode, row, "approval_comment")} />
                <ReadFields mode={mode} row={row} extra={[["責任者", get(mode, row, "status")], ["処理者", get(mode, row, "process_user")]]} />
              </li>
            ))}
          </ol>
        </PrintPage>
      ))}
      <UndoList
        mode={mode}
        rows={dest.filter((r) => wf.canCancelPrint(mode, r))}
        title="今日印刷した申請"
        describe={(r) => `印刷済み・${get(mode, r, "print_time")}`}
        action={cancelPrint}
        button="印刷済みを解除"
      />
    </>
  );
}

export function SearchTab({ mode, dest, query }: TabProps) {
  const q: wf.SearchQuery = {
    code: (query.code ?? "").trim(),
    applicant: (query.applicant ?? "").trim(),
    basis: query.basis === "processed" ? "processed" : "applied",
    from: query.from ?? "",
    to: query.to ?? "",
  };
  const searched = "code" in query;
  const found = searched ? newestFirst(wf.search(mode, dest, q)) : [];
  return (
    <>
      <form className="panel">
        <input type="hidden" name="tab" value="6" />
        <div className="grid">
          <label className="field span-3"><span>顧客コード</span><input name="code" defaultValue={q.code} /></label>
          <label className="field span-3"><span>担当者名</span><input name="applicant" defaultValue={q.applicant} /></label>
          <label className="field span-2">
            <span>期間の基準</span>
            <select name="basis" defaultValue={q.basis}>
              <option value="applied">申請日</option>
              <option value="processed">処理日</option>
            </select>
          </label>
          <label className="field span-2"><span>開始日</span><input type="date" name="from" defaultValue={q.from} /></label>
          <label className="field span-2"><span>終了日</span><input type="date" name="to" defaultValue={q.to} /></label>
        </div>
        <div className="actions"><button className="button primary">検索</button></div>
      </form>
      {searched && <p className="hint">{found.length ? `${found.length}件見つかりました。` : "条件に合う申請はありませんでした。"}</p>}
      {found.map((row) => (
        <Card key={wf.rowRef(row)} row={row} title={customer(mode, row)} meta={<><Summary mode={mode} row={row} /><span>申請 {get(mode, row, "timestamp")}</span></>}>
          <ReadFields
            mode={mode}
            row={row}
            extra={[
              ["承認者", get(mode, row, "status")],
              ["処理日時", get(mode, row, "process_time")],
              ["処理者", get(mode, row, "process_user")],
            ]}
          />
        </Card>
      ))}
    </>
  );
}
