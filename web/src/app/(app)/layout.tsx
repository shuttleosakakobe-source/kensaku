import { Suspense, type ReactNode } from "react";
import { confirmNoticeAction, logoutAction } from "@/app/actions";
import { ActionForm, SubmitButton, ToastProvider } from "@/components/action-form";
import { ModeNav, type NavItem } from "@/components/mode-nav";
import { requireUser, type User } from "@/lib/auth";
import { unreadNotices } from "@/lib/comments";
import { MODES } from "@/lib/modes";
import { canSeeRejections, type TabNo } from "@/lib/roles";
import { DEMO, readSheet } from "@/lib/sheets";
import { pendingCounts, toRows } from "@/lib/workflow";

export const dynamic = "force-dynamic";

const COUNT_LABELS: Partial<Record<TabNo, string>> = {
  1: "差戻し",
  2: "承認待ち",
  3: "転記待ち",
  4: "未チェック",
  5: "未印刷",
};

const plainItems: NavItem[] = MODES.map((m) => ({ key: m.key, label: m.label }));

async function Nav({ user }: { user: User }) {
  const items = await Promise.all(
    plainItems.map(async (item, i): Promise<NavItem> => {
      try {
        const { target, dest } = user.store.modes[MODES[i]!.key];
        const [t, d] = await Promise.all([readSheet(target), readSheet(dest)]);
        const counts = pendingCounts(MODES[i]!, toRows(t), toRows(d), user);
        const first = Object.entries(counts).find(([, n]) => n > 0);
        if (!first) return item;
        const [tab, count] = first;
        return { ...item, badge: { tab: Number(tab), text: `${COUNT_LABELS[Number(tab) as TabNo]} ${count}` } };
      } catch {
        return item;
      }
    }),
  );
  return <ModeNav items={items} rejections={canSeeRejections(user.role)} />;
}

async function Notices({ user }: { user: User }) {
  const notices = await unreadNotices(user.store, user.name).catch(() => []);
  if (!notices.length) return null;
  return (
    <details className="card notice" open>
      <summary>あなた宛てのお知らせ {notices.length}件</summary>
      <ul className="card-body notice-list">
        {notices.map((n) => (
          <li key={`${n.rowId}:${n.timestamp}`}>
            <div>
              <p>{n.comment}</p>
              <small>
                {n.mode}・{n.custName}（{n.custCode}）・{n.from}より・{n.timestamp}
              </small>
            </div>
            <ActionForm action={confirmNoticeAction}>
              <input type="hidden" name="row_id" value={n.rowId} />
              <input type="hidden" name="timestamp" value={n.timestamp} />
              <SubmitButton>確認した</SubmitButton>
            </ActionForm>
          </li>
        ))}
      </ul>
    </details>
  );
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  return (
    <ToastProvider>
      {DEMO && <p className="demo-bar">お試し用の画面です。架空のデータだけで動き、実際のシートには書き込みません。</p>}
      <header className="top">
        <strong>メンテナンス依頼</strong>
        <span className="who">
          {user.store.branch}　{user.name}
        </span>
        <form action={logoutAction}>
          <button className="button quiet">ログアウト</button>
        </form>
      </header>
      <Suspense fallback={<ModeNav items={plainItems} rejections={canSeeRejections(user.role)} />}>
        <Nav user={user} />
      </Suspense>
      <main className="page">
        <Suspense>
          <Notices user={user} />
        </Suspense>
        {children}
      </main>
    </ToastProvider>
  );
}
