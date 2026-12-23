"use client";

import { useState, type ReactNode } from "react";
import { markPrinted, preparePrint } from "@/app/actions";
import { ActionForm, SubmitButton } from "./action-form";

type Props = { mode: string; refs: string[]; storeName: string; title: string; children: ReactNode };

/** 印刷用シートは全員で1枚を共有しているので、反映→PDF→印刷済み の順に1ページずつ進める。 */
export function PrintPage({ mode, refs, storeName, title, children }: Props) {
  const [ready, setReady] = useState(false);
  const hidden = (
    <>
      <input type="hidden" name="mode" value={mode} />
      {refs.map((r) => (
        <input key={r} type="hidden" name="refs" value={r} />
      ))}
    </>
  );
  const pdf = `/${mode}/pdf?${new URLSearchParams({ count: String(refs.length), store: storeName })}`;

  return (
    <section className="panel">
      <h3>{title}</h3>
      {children}
      {ready ? (
        <>
          <p className="hint">印刷用シートに反映しました。PDFを印刷したら「印刷済みにする」を押してください。</p>
          <div className="actions">
            <a className="button primary" href={pdf} target="_blank" rel="noreferrer">PDFを開く</a>
            <ActionForm action={markPrinted}>
              {hidden}
              <SubmitButton>印刷済みにする</SubmitButton>
            </ActionForm>
            <button type="button" className="button plain" onClick={() => setReady(false)}>反映をやり直す</button>
          </div>
        </>
      ) : (
        <ActionForm action={preparePrint} onSuccess={() => setReady(true)}>
          {hidden}
          <div className="actions">
            <SubmitButton kind="primary">反映してPDFを作る</SubmitButton>
          </div>
        </ActionForm>
      )}
    </section>
  );
}
