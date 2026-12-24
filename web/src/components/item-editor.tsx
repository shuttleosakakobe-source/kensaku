"use client";

import { useState } from "react";
import { contractCount, formatYen, hideZero, productLabels, type Product } from "@/lib/contract";
import { contractTotals, ITEM_COUNT, itemKey, type ItemColumn, type ItemGroup, type ItemSpec } from "@/lib/modes";

/** 商品1件分。valuesは列名→入力値、pickは「まとまりの番号→選んだ商品の番号」。 */
export type ItemRow = { id: number; values: Record<string, string>; pick: Record<number, string> };

const MANUAL = "manual";
let nextId = 0;
export const emptyItem = (): ItemRow => ({ id: nextId++, values: {}, pick: {} });

/** 保存されている値から、入力のある商品だけを取り出す（最低1件は欄を出す） */
export function itemsFrom(spec: ItemSpec, values: Record<string, string>): ItemRow[] {
  const columns = spec.groups.flatMap((g) => g.columns.map((c) => c.key));
  const rows = Array.from({ length: ITEM_COUNT }, (_, i) => ({
    ...emptyItem(),
    values: Object.fromEntries(columns.map((c) => [c, values[itemKey(i, c)] ?? ""])),
  })).filter((r) => Object.values(r.values).some(Boolean));
  return rows.length ? rows : [emptyItem()];
}

function contractValue(product: Product, fill: ItemColumn["fill"]): string {
  if (fill === "price") return hideZero(product.price);
  if (fill === "cycle") return hideZero(product.cycle);
  if (fill === "count") return contractCount(product.weeks);
  return hideZero(product.weeks[Number(fill?.at(-1))] ?? "");
}

/** 契約にある商品なら、単価などを今の契約の値にそろえる */
export function withContract(spec: ItemSpec, row: ItemRow, products: Product[]): ItemRow {
  return spec.groups.reduce((acc, group, g) => {
    const index = products.findIndex((p) => p.code === acc.values[group.columns[0]!.key]);
    return group.pick && index >= 0 ? pickProduct(acc, group, g, String(index), products) : acc;
  }, row);
}

function pickProduct(row: ItemRow, group: ItemGroup, g: number, choice: string, products: Product[]): ItemRow {
  const product = products[Number(choice)];
  const values = { ...row.values, [group.columns[0]!.key]: (choice && product?.code) || "" };
  for (const c of group.columns) {
    if (c.fill && choice !== MANUAL) values[c.key] = choice && product ? contractValue(product, c.fill) : "";
  }
  return { ...row, values, pick: { ...row.pick, [g]: choice } };
}

type Props = { spec: ItemSpec; rows: ItemRow[]; onChange: (rows: ItemRow[]) => void; products?: Product[] };

export function ItemEditor({ spec, rows, onChange, products = [] }: Props) {
  const labels = productLabels(products);
  const replace = (index: number, row: ItemRow) => onChange(rows.map((r, i) => (i === index ? row : r)));
  const totals = contractTotals((key) => {
    const [, no, column] = key.match(/^item(\d)_(.+)$/) ?? [];
    return rows[Number(no) - 1]?.values[column ?? ""] ?? "";
  });

  return (
    <div className="items">
      {rows.map((row, i) => (
        <fieldset key={row.id} className="item">
          <legend>商品 {i + 1}</legend>
          {spec.groups.map((group, g) => {
            const [code, ...rest] = group.columns;
            const used = !!row.values[code!.key];
            const choosing = !!group.pick && products.length > 0;
            const manual = !choosing || row.pick[g] === MANUAL;
            const set = (key: string, value: string) =>
              replace(i, { ...row, values: { ...row.values, [key]: value } });
            const name = (c: ItemColumn) => `商品${i + 1}の${group.title ?? ""}${c.label}`;
            return (
              <div key={g} className="item-group">
                {group.title && <strong>{group.title}</strong>}
                <div className="item-fields">
                  <label className="field code">
                    <span>{code!.label}</span>
                    {choosing && (
                      <select
                        aria-label={`${name(code!)}を選ぶ`}
                        value={row.pick[g] ?? ""}
                        onChange={(e) => replace(i, pickProduct(row, group, g, e.target.value, products))}
                      >
                        <option value="">選んでください</option>
                        {labels.map((label, n) => <option key={n} value={n}>{label}</option>)}
                        <option value={MANUAL}>一覧に無い商品を入力する</option>
                      </select>
                    )}
                    {manual ? (
                      <input
                        name={itemKey(i, code!.key)}
                        aria-label={name(code!)}
                        value={row.values[code!.key] ?? ""}
                        autoComplete="off"
                        onChange={(e) => set(code!.key, e.target.value)}
                      />
                    ) : (
                      <input type="hidden" name={itemKey(i, code!.key)} value={row.values[code!.key] ?? ""} />
                    )}
                  </label>
                  {group.weeks && (
                    <div className="field">
                      <span>契約数{used && <em>必須</em>}</span>
                      <output>{contractCount(group.weeks.map((w) => row.values[w] ?? "")) || "―"}</output>
                    </div>
                  )}
                  {rest.map((c) => (
                    <label key={c.key} className={`field${group.weeks?.includes(c.key) ? " week" : ""}`}>
                      <span>{c.label}{used && c.required && <em>必須</em>}</span>
                      {c.options ? (
                        <select
                          name={itemKey(i, c.key)}
                          aria-label={name(c)}
                          value={row.values[c.key] ?? ""}
                          onChange={(e) => set(c.key, e.target.value)}
                        >
                          <option value=""></option>
                          {c.options.map((o) => <option key={o}>{o}</option>)}
                        </select>
                      ) : (
                        <input
                          name={itemKey(i, c.key)}
                          aria-label={name(c)}
                          value={row.values[c.key] ?? ""}
                          autoComplete="off"
                          onChange={(e) => set(c.key, e.target.value)}
                        />
                      )}
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
          {rows.length > 1 && (
            <button type="button" className="button danger" onClick={() => onChange(rows.filter((r) => r !== row))}>
              商品{i + 1}を消す
            </button>
          )}
        </fieldset>
      ))}
      {rows.length < ITEM_COUNT && (
        <div className="actions">
          <button type="button" className="button plain" onClick={() => onChange([...rows, emptyItem()])}>
            商品を追加（最大{ITEM_COUNT}件）
          </button>
        </div>
      )}
      {spec.groups.some((g) => g.weeks) && (
        <dl className="totals" aria-live="polite">
          <div><dt>変更前の月額</dt><dd>{formatYen(totals.before)}</dd></div>
          <div><dt>変更後の月額</dt><dd>{formatYen(totals.after)}</dd></div>
          <div><dt>増減金額</dt><dd>{formatYen(totals.diff)}</dd></div>
        </dl>
      )}
    </div>
  );
}

/** 申請済みの商品を直す欄（差戻しの修正・管理職チェック） */
export function SavedItemEditor({ spec, saved }: { spec: ItemSpec; saved: Record<string, string> }) {
  const [rows, setRows] = useState(() => itemsFrom(spec, saved));
  return <ItemEditor spec={spec} rows={rows} onChange={setRows} />;
}
