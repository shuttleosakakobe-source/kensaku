"use client";

import { useRef, useState } from "react";
import { lookupCustomer, lookupStaffName, lookupVisitDates, submitRequest } from "@/app/actions";
import type { CurrentRoute } from "@/lib/lookups";
import { ActionForm, SubmitButton } from "./action-form";

const EMPTY = { code: "", name: "", storeName: "", storeCode: "" };
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].join("、");

export function RouteRequestForm({ userName }: { userName: string }) {
  const [round, setRound] = useState(0);
  return <Form key={round} userName={userName} onSent={() => setRound((n) => n + 1)} />;
}

function Form({ userName, onSent }: { userName: string; onSent: () => void }) {
  const [code, setCode] = useState("");
  const [customer, setCustomer] = useState(EMPTY);
  const [routes, setRoutes] = useState<CurrentRoute[]>([]);
  const [after, setAfter] = useState<string[]>([""]);
  const [manualBefore, setManualBefore] = useState("");
  const [staff, setStaff] = useState({ code: "", name: "" });
  const [dates, setDates] = useState<string[]>([]);
  const [visit, setVisit] = useState("");
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState("");
  const latest = useRef(0);

  async function search() {
    if (!code.trim()) return setMessage("顧客コードを入力してください。");
    setSearching(true);
    setMessage("");
    try {
      const found = await lookupCustomer(code);
      if (!found) return setMessage("この顧客コードは顧客マスターに見つかりませんでした。");
      setCustomer(found.customer);
      setRoutes(found.routes);
      setAfter((found.routes.length ? found.routes : [""]).map(() => ""));
      setDates([]);
      if (!found.routes.length) {
        setMessage("ご契約データに今のルートが無いため、変更前ルートを直接入力してください。");
      }
    } catch {
      setMessage("顧客情報を読み込めませんでした。少し待ってからもう一度検索してください。");
    } finally {
      setSearching(false);
    }
  }

  async function findDates() {
    const mine = ++latest.current;
    const found = await lookupVisitDates(after).catch(() => []);
    if (mine === latest.current) setDates(found);
  }

  async function findStaff(staffCode: string) {
    const name = await lookupStaffName(staffCode).catch(() => "");
    setStaff((s) => (s.code === staffCode && name ? { ...s, name } : s));
  }

  // 今のルートが複数あるときは、変更後を入力した組だけを申請する（どれをどれに変えるかを取り違えないため）
  const filled = routes.filter((_, i) => after[i]?.trim());
  const changing = filled.length ? filled : routes;

  const edit = (key: keyof typeof EMPTY) => ({
    value: customer[key],
    onChange: (e: { target: { value: string } }) => setCustomer({ ...customer, [key]: e.target.value }),
  });

  return (
    <ActionForm action={submitRequest} onSuccess={onSent} className="panel">
      <input type="hidden" name="mode" value="route" />
      <h3>新規申請</h3>

      <div className="search-row">
        <label className="field">
          <span>顧客コードで検索</span>
          <input
            value={code}
            inputMode="numeric"
            autoComplete="off"
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && search()}
          />
        </label>
        <button type="button" className="button primary" onClick={search} disabled={searching}>
          {searching ? "検索中…" : "検索"}
        </button>
      </div>
      {message && <p className="hint" role="status">{message}</p>}

      <div className="grid">
        <label className="field span-2">
          <span>顧客コード<em>必須</em></span>
          <input name="cust_code" {...edit("code")} autoComplete="off" />
        </label>
        <label className="field span-2">
          <span>顧客名</span>
          <input name="cust_name" {...edit("name")} autoComplete="off" />
        </label>
        <label className="field span-2">
          <span>担当者</span>
          <input name="applicant" defaultValue={userName} autoComplete="off" />
        </label>
        <label className="field span-3">
          <span>加盟店</span>
          <input name="store_name" {...edit("storeName")} autoComplete="off" />
        </label>
        <label className="field span-3">
          <span>加盟店コード</span>
          <input name="store_code" {...edit("storeCode")} autoComplete="off" />
        </label>
      </div>

      <h4>ルート</h4>
      {routes.length > 1 && (
        <p className="hint">今のルートが{routes.length}件あります。変更するルートだけ、右側に入力してください。</p>
      )}
      <div className="route-pairs">
        {after.map((value, i) => (
          <div key={routes[i]?.route ?? i} className="route-pair">
            <label className="field">
              <span>変更前ルート<em>必須</em></span>
              {routes[i] ? (
                <input value={routes[i].route} readOnly />
              ) : (
                <input value={manualBefore} onChange={(e) => setManualBefore(e.target.value)} autoComplete="off" />
              )}
            </label>
            <span className="arrow" aria-hidden>→</span>
            <label className="field">
              <span>変更後ルート{after.length === 1 && <em>必須</em>}</span>
              <input
                value={value}
                autoComplete="off"
                onChange={(e) => setAfter(after.map((v, j) => (j === i ? e.target.value : v)))}
                onBlur={findDates}
              />
            </label>
          </div>
        ))}
      </div>
      <input
        type="hidden"
        name="route_before"
        value={routes.length ? changing.map((r) => r.route).join("、") : manualBefore}
      />
      <input type="hidden" name="route_after" value={after.map((v) => v.trim()).filter(Boolean).join("、")} />

      <div className="grid">
        <label className="field span-3">
          <span>変更前担当者コード</span>
          <input name="op_before_code" value={unique(changing.map((r) => r.staffCode))} readOnly />
        </label>
        <label className="field span-3">
          <span>変更前担当者</span>
          <input name="op_before_name" value={unique(changing.map((r) => r.staffName))} readOnly />
        </label>
        <label className="field span-3">
          <span>変更後担当者コード</span>
          <input
            name="op_after_code"
            value={staff.code}
            autoComplete="off"
            onChange={(e) => setStaff({ ...staff, code: e.target.value })}
            onBlur={(e) => findStaff(e.target.value)}
          />
        </label>
        <label className="field span-3">
          <span>変更後担当者</span>
          <input
            name="op_after_name"
            value={staff.name}
            autoComplete="off"
            placeholder="コードを入れると自動で入ります"
            onChange={(e) => setStaff({ ...staff, name: e.target.value })}
          />
        </label>
      </div>

      <h4>訪問と連絡</h4>
      <div className="visit">
        <label className="field">
          <span>次回訪問日<em>必須</em></span>
          <input
            type="date"
            value={visit.replaceAll("/", "-")}
            onChange={(e) => setVisit(e.target.value.replaceAll("-", "/"))}
          />
        </label>
        <input type="hidden" name="next_visit" value={visit} />
        {dates.length > 0 && (
          <div className="date-choices" role="group" aria-label="担当表にある訪問日">
            <span>担当表の訪問日</span>
            {dates.map((d) => (
              <button key={d} type="button" className="chip" aria-pressed={visit === d} onClick={() => setVisit(d)}>
                {d}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid">
        <label className="field span-3">
          <span>理由</span>
          <input name="reason" autoComplete="off" />
        </label>
        <label className="field span-3">
          <span>連絡担当者</span>
          <input name="contact_person" autoComplete="off" />
        </label>
        <label className="field span-6">
          <span>コメント</span>
          <textarea name="comment" rows={2} placeholder="連絡事項や補足があれば" />
        </label>
      </div>

      <div className="actions">
        <SubmitButton kind="primary">申請を送信</SubmitButton>
      </div>
    </ActionForm>
  );
}
