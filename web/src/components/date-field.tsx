"use client";

type Props = {
  name: string;
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  /** 担当表にある日付。押すとその日が入る */
  choices?: string[];
};

/** 日付は「2026/12/24」の形で保存する */
export function DateField({ name, label, required, value, onChange, choices = [] }: Props) {
  return (
    <div className="visit">
      <label className="field">
        <span>{label}{required && <em>必須</em>}</span>
        <input
          type="date"
          value={value.replaceAll("/", "-")}
          onChange={(e) => onChange(e.target.value.replaceAll("-", "/"))}
        />
      </label>
      <input type="hidden" name={name} value={value} />
      {choices.length > 0 && (
        <div className="date-choices" role="group" aria-label="担当表にある日付">
          <span>担当表の日付</span>
          {choices.map((d) => (
            <button key={d} type="button" className="chip" aria-pressed={value === d} onClick={() => onChange(d)}>
              {d}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
