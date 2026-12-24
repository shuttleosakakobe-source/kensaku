"use client";

import { useRef, useState } from "react";
import { lookupStaffName, lookupVisitDates, submitRequest } from "@/app/actions";
import type { CurrentRoute } from "@/lib/lookups";
import { findMode } from "@/lib/modes";
import { ActionForm, SubmitButton } from "./action-form";
import { CustomerSection, useCustomer } from "./customer-section";
import { DateField } from "./date-field";

const ROUTE_FIELDS = findMode("route")!.fields;
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].join("、");

export function RouteRequestForm({ userName }: { userName: string }) {
  const [round, setRound] = useState(0);
  return <Form key={round} userName={userName} onSent={() => setRound((n) => n + 1)} />;
}

function Form({ userName, onSent }: { userName: string; onSent: () => void }) {
  const [routes, setRoutes] = useState<CurrentRoute[]>([]);
  const [after, setAfter] = useState<string[]>([""]);
  const [manualBefore, setManualBefore] = useState("");
  const [staff, setStaff] = useState({ code: "", name: "" });
  const [dates, setDates] = useState<string[]>([]);
  const [visit, setVisit] = useState("");
  const latest = useRef(0);

  const customer = useCustomer((found) => {
    setRoutes(found.routes);
    setAfter((found.routes.length ? found.routes : [""]).map(() => ""));
    setDates([]);
    if (!found.routes.length) {
      return "ご契約データに今のルートが無いため、変更前ルートを直接入力してください。";
    }
  });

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

  return (
    <ActionForm action={submitRequest} onSuccess={onSent} className="panel">
      <input type="hidden" name="mode" value="route" />
      <h3>新規申請</h3>

      <CustomerSection customer={customer} fields={ROUTE_FIELDS} userName={userName} />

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
      <DateField name="next_visit" label="次回訪問日" required value={visit} onChange={setVisit} choices={dates} />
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
