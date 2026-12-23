"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type NavItem = { key: string; label: string; badge?: { tab: number; text: string } };

export function ModeNav({ items, rejections }: { items: NavItem[]; rejections: boolean }) {
  const path = usePathname();
  return (
    <nav className="modes" aria-label="メンテナンスの種類">
      {items.map(({ key, label, badge }) => (
        <Link
          key={key}
          href={`/${key}${badge ? `?tab=${badge.tab}` : ""}`}
          prefetch={false}
          aria-current={path === `/${key}` ? "page" : undefined}
        >
          {label}
          {badge && <span className={`badge tab-${badge.tab}`}>{badge.text}</span>}
        </Link>
      ))}
      {rejections && (
        <Link href="/rejections" prefetch={false} aria-current={path === "/rejections" ? "page" : undefined}>
          差戻し一覧
        </Link>
      )}
    </nav>
  );
}
