import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth";
import { findMode } from "@/lib/modes";
import { canUseTab } from "@/lib/roles";
import { DEMO } from "@/lib/sheets";
import { sheetUrl } from "@/lib/stores";

const plain = (message: string, status: number) =>
  new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

export async function GET(request: NextRequest, { params }: { params: Promise<{ mode: string }> }) {
  const user = await currentUser();
  const mode = findMode((await params).mode);
  if (!user || !mode || !canUseTab(user.role, 5)) return plain("この画面を開く権限がありません。", 403);
  if (DEMO) return plain("お試し用の画面では、PDFは作成されません。", 200);

  const { baseRows, lastRow, lastCol } = mode.print;
  const count = Number(request.nextUrl.searchParams.get("count"));
  const lastBlock = baseRows[Math.min(Math.max(Math.trunc(count) || 1, 1), baseRows.length) - 1]!;
  const { id, gid } = user.store.modes[mode.key].print;
  const query = new URLSearchParams({
    format: "pdf",
    gid,
    size: "A4",
    portrait: "true",
    fitw: "true",
    top_margin: "0.4",
    bottom_margin: "0.4",
    left_margin: "0.4",
    right_margin: "0.4",
    sheetnames: "false",
    printtitle: "false",
    pagenumbers: "false",
    gridlines: "false",
    fzr: "false",
    horizontal_alignment: "CENTER",
    vertical_alignment: "TOP",
    r1: "0",
    c1: "0",
    r2: String(lastBlock + lastRow),
    c2: String(lastCol),
  });
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?${query}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!res?.ok || !res.headers.get("content-type")?.includes("pdf")) {
    return plain(`PDFを作れませんでした。印刷用シートを直接開いて印刷してください。\n${sheetUrl({ id, gid })}`, 502);
  }
  const name = encodeURIComponent(`${request.nextUrl.searchParams.get("store") || "印刷"}_${mode.label}.pdf`);
  return new Response(res.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename*=UTF-8''${name}`,
      "Cache-Control": "no-store",
    },
  });
}
