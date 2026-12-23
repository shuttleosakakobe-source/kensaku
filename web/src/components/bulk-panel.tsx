"use client";

import { useState } from "react";
import { bulkProcess } from "@/app/actions";
import { ActionForm, SubmitButton } from "./action-form";

export type BulkItem = { ref: string; label: string; blocked?: string };

export function BulkPanel({ mode, kind, items }: { mode: string; kind: "approve" | "check"; items: BulkItem[] }) {
  const [picked, setPicked] = useState<string[]>([]);
  const available = items.filter((i) => !i.blocked);
  // 処理が終わって一覧から消えた行は、選択からも外す
  const selected = available.filter((i) => picked.includes(i.ref));
  const verb = kind === "check" ? "チェック完了に" : "承認";
  if (items.length < 2) return null;

  return (
    <details className="card subtle">
      <summary>複数件をまとめて{verb}する</summary>
      <ActionForm action={bulkProcess} className="card-body" onSuccess={() => setPicked([])}>
        <input type="hidden" name="mode" value={mode} />
        <input type="hidden" name="kind" value={kind} />
        {selected.map((i) => (
          <input key={i.ref} type="hidden" name="refs" value={i.ref} />
        ))}
        <label className="check">
          <input
            type="checkbox"
            checked={available.length > 0 && selected.length === available.length}
            onChange={(e) => setPicked(e.target.checked ? available.map((i) => i.ref) : [])}
          />
          すべて選ぶ
        </label>
        <ul className="check-list">
          {items.map((i) => (
            <li key={i.ref}>
              <label className="check">
                <input
                  type="checkbox"
                  disabled={!!i.blocked}
                  checked={!i.blocked && picked.includes(i.ref)}
                  onChange={(e) =>
                    setPicked(e.target.checked ? [...picked, i.ref] : picked.filter((r) => r !== i.ref))
                  }
                />
                {i.label}
                {i.blocked && <small>{i.blocked}</small>}
              </label>
            </li>
          ))}
        </ul>
        <div className="actions">
          <SubmitButton
            kind="primary"
            disabled={!selected.length}
            confirm={`${selected.length}件を${verb}する（もう一度押すと実行）`}
          >
            選んだ{selected.length}件を{verb}する
          </SubmitButton>
        </div>
      </ActionForm>
    </details>
  );
}
