import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { MODES } from "@/lib/modes";
import { canSeeRejections } from "@/lib/roles";
import { readSheet } from "@/lib/sheets";
import { rejections, toRows, type Rejection } from "@/lib/workflow";
import { normalizeDateTime } from "@/lib/time";

const STATUSES: Rejection["status"][] = ["未処理", "再送", "削除"];
const list = (v: string | string[] | undefined) => (v === undefined ? undefined : [v].flat());

export default async function RejectionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  if (!canSeeRejections(user.role)) notFound();
  const query = await searchParams;
  const statuses = list(query.status) ?? (query.filtered ? [] : user.store.defaultRejectionStatuses);
  const kind = list(query.mode)?.[0] ?? "";

  const failed: string[] = [];
  const all = await Promise.all(
    MODES.filter((m) => !kind || m.key === kind).map(async (m) => {
      try {
        return rejections(m, toRows(await readSheet(user.store.modes[m.key].target)));
      } catch {
        failed.push(m.label);
        return [];
      }
    }),
  );
  const rows = all
    .flat()
    .filter((r) => statuses.includes(r.status))
    .sort((a, b) => normalizeDateTime(b.date).localeCompare(normalizeDateTime(a.date)));

  return (
    <>
      <h1>差戻し一覧</h1>
      <form className="filters">
        <input type="hidden" name="filtered" value="1" />
        {STATUSES.map((s) => (
          <label key={s} className="check">
            <input type="checkbox" name="status" value={s} defaultChecked={statuses.includes(s)} />
            {s}
          </label>
        ))}
        <select name="mode" defaultValue={kind} aria-label="種類">
          <option value="">すべての種類</option>
          {MODES.map((m) => (
            <option key={m.key} value={m.key}>{m.label}</option>
          ))}
        </select>
        <button className="button plain">表示を更新</button>
      </form>
      {failed.length > 0 && <p className="form-error">読み込めなかった種類があります: {failed.join("、")}</p>}
      {rows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>差戻し日</th><th>担当者</th><th>顧客名</th><th>種類</th><th>差し戻した人</th><th>状況</th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.date}</td><td>{r.applicant}</td><td>{r.customer}</td><td>{r.mode}</td><td>{r.rejector}</td>
                  <td><span className={`state ${r.status === "未処理" ? "open" : ""}`}>{r.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">条件に合う差戻しはありません。</p>
      )}
    </>
  );
}
