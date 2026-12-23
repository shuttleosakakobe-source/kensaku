import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { findMode, readyMode } from "@/lib/modes";
import { TABS, visibleTabs, type TabNo } from "@/lib/roles";
import { readSheet } from "@/lib/sheets";
import { pendingCounts, toRows } from "@/lib/workflow";
import { ApplyTab, ApproveTab, CheckTab, PrintTab, ProcessTab, SearchTab, type TabProps } from "./tabs";

const VIEWS: Record<TabNo, (props: TabProps) => React.ReactNode> = {
  1: ApplyTab,
  2: ApproveTab,
  3: ProcessTab,
  4: CheckTab,
  5: PrintTab,
  6: SearchTab,
};

export default async function ModePage({
  params,
  searchParams,
}: {
  params: Promise<{ mode: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { mode: key } = await params;
  const user = await requireUser();
  const def = findMode(key);
  if (!def) notFound();
  const mode = readyMode(key);
  if (!mode) {
    return (
      <div className="panel">
        <h2>{def.label}</h2>
        <p>この種類は準備中です。これまでのアプリをお使いください。</p>
      </div>
    );
  }

  const raw = await searchParams;
  const query = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, (Array.isArray(v) ? v[0] : v) ?? ""]),
  );
  const sheets = user.store.modes[mode.key];
  const [target, dest] = (await Promise.all([readSheet(sheets.target), readSheet(sheets.dest)])).map(toRows);
  const counts = pendingCounts(mode, target!, dest!, user);
  const allowed = visibleTabs(user.role);
  const tab = allowed.find((t) => t === Number(query.tab)) ?? allowed[0]!;
  const View = VIEWS[tab];

  return (
    <>
      <h1>{mode.label}</h1>
      <nav className="tabs" aria-label="作業">
        {TABS.filter((t) => allowed.includes(t.no)).map((t) => (
          <Link key={t.no} href={`/${key}?tab=${t.no}`} prefetch={false} aria-current={t.no === tab ? "page" : undefined}>
            {t.label}
            {!!counts[t.no] && <span className={`badge tab-${t.no}`}>{counts[t.no]}</span>}
          </Link>
        ))}
      </nav>
      <View user={user} mode={mode} target={target!} dest={dest!} query={query} />
    </>
  );
}
