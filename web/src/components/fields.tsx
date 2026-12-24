import { contractCount, formatYen } from "@/lib/contract";
import { ITEM_COUNT, itemKey, type Field, type Mode } from "@/lib/modes";
import { field, isLocked, type Row } from "@/lib/workflow";
import { SavedItemEditor } from "./item-editor";

/** 書き換えられる項目だけを、長い文章の欄が最後になるように並べる */
const editable = (mode: Mode) =>
  mode.fields
    .filter((f) => !f.item && !isLocked(mode, f))
    .sort((a, b) => Number(!!a.multiline) - Number(!!b.multiline));

function EditInput({ field: f, value }: { field: Field; value: string }) {
  if (f.options) {
    // 選択肢に無い値がシートに入っていても、勝手に変えない
    const options = f.options.includes(value) ? f.options : [value, ...f.options];
    return (
      <select name={f.key} defaultValue={value}>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    );
  }
  if (f.multiline) return <textarea name={f.key} rows={2} defaultValue={value} />;
  return <input name={f.key} defaultValue={value} autoComplete="off" />;
}

export function EditFields({ mode, row }: { mode: Mode; row: Row }) {
  const { items } = mode;
  return (
    <>
      <div className="grid">
        {editable(mode).map((f) => (
          <label key={f.key} className={`field span-${f.span}`}>
            <span>
              {f.label}
              {f.required && <em>必須</em>}
            </span>
            <EditInput field={f} value={field(mode, row, f.key)} />
          </label>
        ))}
      </div>
      {items?.editable && (
        <SavedItemEditor
          spec={items}
          saved={Object.fromEntries(mode.fields.filter((f) => f.item).map((f) => [f.key, field(mode, row, f.key)]))}
        />
      )}
      {items && !items.editable && (
        <>
          <ItemTable mode={mode} row={row} />
          <Computed mode={mode} row={row} />
          <p className="hint">商品の内容はここでは直せません。直すときは、新規申請からやり直してください。</p>
        </>
      )}
    </>
  );
}

const shown = (f: Field, value: string) => (f.type === "yen" ? formatYen(value) : value);

function Computed({ mode, row }: { mode: Mode; row: Row }) {
  return mode.fields
    .filter((f) => f.computed)
    .map((f) => <p key={f.key}>{f.label}: <strong>{shown(f, field(mode, row, f.key)) || "未計算"}</strong></p>);
}

function ItemTable({ mode, row }: { mode: Mode; row: Row }) {
  const { groups } = mode.items!;
  const lines = Array.from({ length: ITEM_COUNT }, (_, i) =>
    groups.flatMap((group) => {
      const values = group.columns.map((c) => field(mode, row, itemKey(i, c.key)));
      if (!values.some(Boolean)) return [];
      const weeks = group.weeks?.map((w) => field(mode, row, itemKey(i, w)));
      return [{ no: i + 1, title: group.title, values: weeks ? values.toSpliced(1, 0, contractCount(weeks)) : values }];
    }),
  ).flat();
  if (!lines.length) return <p className="hint">商品は入力されていません。</p>;
  const labels = groups[0]!.columns.map((c) => c.label);
  if (groups[0]!.weeks) labels.splice(1, 0, "契約数");
  return (
    <div className="table-wrap item-table">
      <table>
        <thead>
          <tr>
            <th>商品</th>
            {labels.map((l) => <th key={l}>{l}</th>)}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={`${line.no}${line.title}`}>
              <th>{line.no} {line.title}</th>
              {line.values.map((v, i) => <td key={i}>{v}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReadFields({ mode, row, extra = [] }: { mode: Mode; row: Row; extra?: [string, string][] }) {
  const items: [string, string][] = [
    ...mode.fields
      .filter((f) => !f.item)
      .map((f): [string, string] => [f.label, shown(f, field(mode, row, f.key))]),
    ...extra,
  ];
  return (
    <>
      <dl className="facts">
        {items
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {mode.items && <ItemTable mode={mode} row={row} />}
    </>
  );
}

export function InternalNote({ note }: { note: string }) {
  if (!note) return null;
  return (
    <p className="internal-note">
      <strong>社内の連絡事項（印刷されません）</strong>
      {note}
    </p>
  );
}
