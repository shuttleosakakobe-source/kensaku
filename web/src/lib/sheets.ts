import "server-only";
import { parseCsv } from "./csv";
import { demoPost, demoRead } from "./demo";
import type { SheetRef } from "./stores";

/** Vercelのお試し用URL（preview）は、設定を忘れても実際のシートにつながらないよう架空データにする */
export const DEMO = process.env.DEMO_MODE
  ? process.env.DEMO_MODE === "1"
  : process.env.VERCEL_ENV === "preview";

const TTL_MS = 15_000;
type Entry = { at: number; data: Promise<string[][]> };
const shared = globalThis as typeof globalThis & { __sheetCache?: Map<string, Entry> };
const cache = (shared.__sheetCache ??= new Map());

async function fetchCsv({ id, gid }: SheetRef): Promise<string[][]> {
  const res = await fetch(
    `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&gid=${gid}`,
    { cache: "no-store", signal: AbortSignal.timeout(20_000) },
  );
  // 共有設定で見られないときは、エラーではなくログイン画面のHTMLが返ってくる
  if (!res.ok || !res.headers.get("content-type")?.includes("csv")) {
    throw new Error("スプレッドシートを読み込めませんでした。共有設定を確認してください。");
  }
  return parseCsv(await res.text());
}

/** 画面の表示用。15秒間は同じ内容を使い回す。 */
export function readSheet(ref: SheetRef): Promise<string[][]> {
  if (DEMO) return demoRead(ref);
  const key = `${ref.id}#${ref.gid}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  const data = fetchCsv(ref);
  cache.set(key, { at: Date.now(), data });
  data.catch(() => {
    if (cache.get(key)?.data === data) cache.delete(key);
  });
  return data;
}

/** 書き込みの直前用。必ず最新を読む。 */
export function readSheetFresh(ref: SheetRef): Promise<string[][]> {
  cache.delete(`${ref.id}#${ref.gid}`);
  return readSheet(ref);
}

/** GAS Webアプリへ書き込む。失敗したら、そのまま画面に出せる文章で例外を投げる。 */
export async function postToGas(gasUrl: string, payload: Record<string, unknown>): Promise<void> {
  let result: { status?: string; message?: string };
  try {
    if (DEMO) result = demoPost(payload);
    else {
      const res = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      });
      result = await res.json();
    }
  } catch {
    throw new Error(
      "書き込みの結果を確認できませんでした。反映されている場合もあるので、画面を更新して確かめてからやり直してください。",
    );
  } finally {
    cache.clear();
  }
  if (result.status !== "success") {
    throw new Error(`書き込めませんでした: ${result.message ?? "原因不明のエラー"}`);
  }
}
