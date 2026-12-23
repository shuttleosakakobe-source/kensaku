"use client";

export default function ErrorPage() {
  return (
    <div className="panel">
      <h2>データを読み込めませんでした</h2>
      <p>通信が混み合っているか、シートの共有設定が変わった可能性があります。</p>
      <div className="actions">
        <button className="button primary" onClick={() => location.reload()}>もう一度読み込む</button>
      </div>
    </div>
  );
}
