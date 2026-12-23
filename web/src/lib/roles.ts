export type TabNo = 1 | 2 | 3 | 4 | 5 | 6;

export const TABS: { no: TabNo; label: string }[] = [
  { no: 1, label: "申請・差戻し修正" },
  { no: 2, label: "管理職チェック" },
  { no: 3, label: "業務担当処理" },
  { no: 4, label: "メンテナンスチェック" },
  { no: 5, label: "加盟店別 印刷" },
  { no: 6, label: "過去の申請検索" },
];

/** 権限0＝全部、1＝管理職、2＝申請者、3＝業務担当 */
const ACCESS: Record<string, TabNo[]> = {
  "0": [1, 2, 3, 4, 5, 6],
  "1": [1, 2, 6],
  "2": [1, 6],
  "3": [3, 4, 5, 6],
};

export function normalizeRole(raw: string): string {
  return raw.trim().replace(/\.0$/, "");
}

/** 決まった権限（0〜3）以外の値は、一番狭い「申請と検索だけ」として扱う。 */
export function visibleTabs(role: string): TabNo[] {
  return ACCESS[role] ?? [1, 6];
}

export function canUseTab(role: string, tab: TabNo): boolean {
  return visibleTabs(role).includes(tab);
}

export const isManager = (role: string) => role === "0" || role === "1";
export const isOperator = (role: string) => role === "0" || role === "3";
export const canSeeRejections = (role: string) => isManager(role) || isOperator(role);
