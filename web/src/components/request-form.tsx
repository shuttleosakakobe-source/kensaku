"use client";

import { useRef, useState } from "react";
import { lookupPastRequests, lookupVisitDates, submitRequest } from "@/app/actions";
import type { CurrentRoute } from "@/lib/lookups";
import type { Product } from "@/lib/contract";
import { findMode, type Field, type Mode } from "@/lib/modes";
import { ActionForm, SubmitButton } from "./action-form";
import { CustomerSection, useCustomer } from "./customer-section";
import { DateField } from "./date-field";
import { emptyItem, ItemEditor, itemsFrom, withContract, type ItemRow } from "./item-editor";

type Props = { modeKey: string; userName: string };
const HEAD_COLUMNS = 6;

/** ルート変更以外の8種類の新規申請。項目は modes.ts の定義から作る。 */
export function RequestForm(props: Props) {
  const [round, setRound] = useState(0);
  return <Form key={round} {...props} onSent={() => setRound((n) => n + 1)} />;
}

function Form({ modeKey, userName, onSent }: Props & { onSent: () => void }) {
  const mode = findMode(modeKey)!;
  const own = mode.fields.slice(HEAD_COLUMNS);
  // 日付の候補はルートで決まるので、ルートを先に聞く
  const inputs = own
    .filter((f) => !f.item && !f.computed)
    .sort((a, b) => Number(a.datesOf === b.key) - Number(b.datesOf === a.key));
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(inputs.map((f) => [f.key, f.prefill === "user" ? userName : (f.options?.[0] ?? "")])),
  );
  const [items, setItems] = useState<ItemRow[]>(() => [emptyItem()]);
  const [products, setProducts] = useState<Product[]>([]);
  const [routes, setRoutes] = useState<CurrentRoute[]>([]);
  const [dates, setDates] = useState<string[]>([]);
  const latest = useRef(0);

  const customer = useCustomer((found) => {
    setProducts(found.products);
    setRoutes(found.routes);
    // 前に検索した顧客の商品が残ると取り違えるので、選び直してもらう
    if (mode.items?.groups.some((g) => g.pick)) setItems([emptyItem()]);
    const filled = Object.fromEntries(
      inputs.flatMap((f) => {
        if (f.prefill === "baseSales") return [[f.key, found.baseSales]];
        if (f.prefill === "currentRoute") return [[f.key, found.routes.length === 1 ? found.routes[0]!.route : ""]];
        return [];
      }),
    );
    setValues((v) => ({ ...v, ...filled }));
    if ("route_before" in filled && !found.routes.length) {
      return "ご契約データに今のルートが無いため、変更前ルートを直接入力してください。";
    }
  });

  const set = (key: string, value: string) => setValues((v) => ({ ...v, [key]: value }));

  async function findDates(route: string) {
    const mine = ++latest.current;
    const found = await lookupVisitDates([route]).catch(() => []);
    if (mine === latest.current) setDates(found);
  }

  const itemsAt = own.findIndex((f) => f.item);
  const sections = itemsAt < 0 ? [inputs] : [inputs.filter((f) => own.indexOf(f) < itemsAt), inputs.filter((f) => own.indexOf(f) > itemsAt)];

  const grid = (fields: Field[]) =>
    fields.length > 0 && (
      <div className="grid">
        {fields
          .filter((f) => !f.onlyWhen || values[f.onlyWhen.key] === f.onlyWhen.is)
          .map((f) => (
            <Input
              key={f.key}
              field={f}
              value={values[f.key] ?? ""}
              onChange={(v) => set(f.key, v)}
              onBlur={own.some((o) => o.datesOf === f.key) ? () => findDates(values[f.key] ?? "") : undefined}
              dates={f.datesOf ? dates : []}
              choices={f.prefill === "currentRoute" ? routes.map((r) => r.route) : []}
            />
          ))}
      </div>
    );

  return (
    <ActionForm action={submitRequest} onSuccess={onSent} className="panel">
      <input type="hidden" name="mode" value={mode.key} />
      <h3>新規申請</h3>
      <CustomerSection customer={customer} fields={mode.fields} userName={userName} />
      {mode.items ? (
        <>
          {grid(sections[0]!)}
          <h4>商品</h4>
          {mode.items.copyPast && (
            <PastRequests
              mode={mode}
              code={customer.values.cust_code || customer.code}
              onCopy={(past) => {
                customer.setValues({
                  cust_code: past.cust_code ?? "",
                  cust_name: past.cust_name ?? "",
                  store_name: past.store_name ?? "",
                  store_code: past.store_code ?? "",
                });
                const spec = mode.items!;
                setItems(
                  itemsFrom(spec, past).map((row) => {
                    const current = withContract(spec, row, products);
                    // 今の契約に無い商品は、当時の内容をそのまま直接入力の欄に入れる
                    return current === row ? { ...row, pick: { 0: "manual" } } : current;
                  }),
                );
              }}
            />
          )}
          <ItemEditor spec={mode.items} rows={items} onChange={setItems} products={products} />
          {grid(sections[1]!)}
        </>
      ) : (
        grid(sections[0]!)
      )}
      <div className="actions">
        <SubmitButton kind="primary">申請を送信</SubmitButton>
      </div>
    </ActionForm>
  );
}

function Input({ field: f, value, onChange, onBlur, dates, choices }: {
  field: Field;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  dates: string[];
  choices: string[];
}) {
  if (f.type === "date") {
    return (
      <div className={`span-${dates.length ? 6 : f.span}`}>
        <DateField name={f.key} label={f.label} required={f.required} value={value} onChange={onChange} choices={dates} />
      </div>
    );
  }
  const props = {
    name: f.key,
    value,
    onBlur,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  };
  const options = f.options ?? (choices.length > 1 ? ["", ...choices] : undefined);
  return (
    <label className={`field span-${f.span}`}>
      <span>{f.label}{f.required && <em>必須</em>}</span>
      {options ? (
        <select {...props}>
          {options.map((o) => <option key={o} value={o}>{o || "選んでください"}</option>)}
        </select>
      ) : f.multiline ? (
        <textarea {...props} rows={2} />
      ) : (
        <input {...props} autoComplete="off" />
      )}
    </label>
  );
}

function PastRequests({ mode, code, onCopy }: {
  mode: Mode;
  code: string;
  onCopy: (past: Record<string, string>) => void;
}) {
  const [found, setFound] = useState<Record<string, string>[] | null>(null);
  const [message, setMessage] = useState("");

  async function load() {
    setFound(null);
    if (!code.trim()) return setMessage("先に顧客コードを入力してください。");
    setMessage("読み込んでいます…");
    try {
      const past = await lookupPastRequests(mode.key, code);
      setFound(past);
      setMessage(past.length ? "" : "この顧客の過去の申請は見つかりませんでした。");
    } catch {
      setMessage("過去の申請を読み込めませんでした。少し待ってからもう一度押してください。");
    }
  }

  return (
    <div className="past">
      <button type="button" className="button plain" onClick={load}>過去の申請から商品を写す</button>
      {message && <p className="hint" role="status">{message}</p>}
      {found && found.length > 0 && (
        <ul className="undo-list">
          {found.map((past) => (
            <li key={past.timestamp}>
              <div>
                {mode.summary((key) => past[key] ?? "")[0]}
                <small>申請 {past.timestamp}</small>
              </div>
              <button
                type="button"
                className="button plain"
                onClick={() => {
                  onCopy(past);
                  setFound(null);
                  setMessage("商品を写しました。ルートと納品日は、あらためて入力してください。");
                }}
              >
                この内容を写す
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
