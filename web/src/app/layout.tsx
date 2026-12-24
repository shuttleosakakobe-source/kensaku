import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "メンテナンス依頼",
  // ブラウザの自動翻訳は日本語の文言まで書き換え、画面の更新も壊すことがあるため止める
  other: { google: "notranslate" },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja" translate="no">
      <body>{children}</body>
    </html>
  );
}
