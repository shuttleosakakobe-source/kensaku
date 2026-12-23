import type { ReadyMode } from "@/lib/modes";
import { field, type Row } from "@/lib/workflow";

/** 申請日時は書き換えさせないので外し、長い文章の欄は最後に置く */
const editable = (mode: ReadyMode) =>
  mode.fields
    .filter((f) => f.key !== "timestamp")
    .sort((a, b) => Number(!!a.multiline) - Number(!!b.multiline));

export function EditFields({ mode, row }: { mode: ReadyMode; row: Row }) {
  return (
    <div className="grid">
      {editable(mode).map((f) => (
        <label key={f.key} className={`field span-${f.span}`}>
          <span>
            {f.label}
            {f.required && <em>必須</em>}
          </span>
          {f.multiline ? (
            <textarea name={f.key} rows={2} defaultValue={field(mode, row, f.key)} />
          ) : (
            <input name={f.key} defaultValue={field(mode, row, f.key)} autoComplete="off" />
          )}
        </label>
      ))}
    </div>
  );
}

export function ReadFields({ mode, row, extra = [] }: { mode: ReadyMode; row: Row; extra?: [string, string][] }) {
  const items: [string, string][] = [
    ...mode.fields.map((f): [string, string] => [f.label, field(mode, row, f.key)]),
    ...extra,
  ];
  return (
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
