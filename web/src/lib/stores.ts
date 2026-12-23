/** 店舗ごとの接続先。神戸と京都の違いはすべてこのファイルに集める。 */

export type StoreId = "kobe" | "kyoto";
export type ModeKey = "order" | "route" | "sroute" | "dq" | "kz" | "ps" | "cc" | "ot" | "cx";

export type SheetRef = { id: string; gid: string };
export type ModeSheets = { target: SheetRef; dest: SheetRef; print: SheetRef };

export type Store = {
  id: StoreId;
  /** ユーザーマスターのB列（拠点）と一致する名前 */
  branch: string;
  gasUrl: string;
  customers: SheetRef;
  contracts: SheetRef;
  roster: SheetRef;
  staffComments: SheetRef;
  modes: Record<ModeKey, ModeSheets>;
  /** 複数件をまとめて承認・チェックする機能（現行は京都だけ） */
  bulkActions: boolean;
  /** 差戻し一覧を開いたときに最初から選ばれている状況 */
  defaultRejectionStatuses: string[];
};

const COMMON_MASTER = "1AkMb1J2m3VZAIyMCKmr3T3E8-kJB0BDDdWQJuEn7YGc";

/** 神戸・京都で共通のユーザーマスター */
export const USER_MASTER: SheetRef = { id: COMMON_MASTER, gid: "0" };

/** gidは [申請・承認シート, 業務データシート, 印刷シート] の順 */
function modeSheets(
  staffBook: string,
  officeBook: string,
  gids: Record<ModeKey, [string, string, string]>,
): Record<ModeKey, ModeSheets> {
  return Object.fromEntries(
    Object.entries(gids).map(([key, [target, dest, print]]) => [
      key,
      {
        target: { id: staffBook, gid: target },
        dest: { id: officeBook, gid: dest },
        print: { id: officeBook, gid: print },
      },
    ]),
  ) as Record<ModeKey, ModeSheets>;
}

const KOBE_OFFICE = "1iiiCnlP0_wLgIJ092qiorb-Dj4O1GwNt_J9z92VXQNI";
const KYOTO_OFFICE = "1SYJ5WlSZku_mSJSH803kKNEe4zMQL6UJ0UdXxx6N4aA";

export const STORES: Record<StoreId, Store> = {
  kobe: {
    id: "kobe",
    branch: "神戸中央店",
    gasUrl:
      "https://script.google.com/macros/s/AKfycbwvdmyHj_VgN_Q8azYypr82zyOk8p-j2wObG1rtvGTbpkeMWtMPAmkKqmfb11xDM09Rtg/exec",
    customers: { id: COMMON_MASTER, gid: "127347205" },
    contracts: { id: COMMON_MASTER, gid: "2011677989" },
    roster: { id: COMMON_MASTER, gid: "1244262789" },
    staffComments: { id: KOBE_OFFICE, gid: "876912853" },
    modes: modeSheets("1Fwdtp6ZLvbg3_ksslQgHPcL0CENZ4JXjZ2cInvWlhXo", KOBE_OFFICE, {
      order: ["0", "0", "457221393"],
      route: ["569308342", "1247639196", "1261728197"],
      sroute: ["1712868005", "640102641", "1222824394"],
      dq: ["683944837", "1651430066", "765708679"],
      kz: ["1426054920", "311903417", "1068328164"],
      ps: ["377209026", "1919780984", "1073593000"],
      cc: ["40673825", "1232708804", "88627179"],
      ot: ["1623118092", "1292519782", "1519347246"],
      cx: ["1701467342", "2129132264", "2137607944"],
    }),
    bulkActions: false,
    defaultRejectionStatuses: ["未処理"],
  },
  kyoto: {
    id: "kyoto",
    branch: "京都中央店",
    gasUrl:
      "https://script.google.com/macros/s/AKfycby-P6VKAEPWVaLu1MRZeR1pIZYeN8s6yD3rsY1D3qDcvvgtpzR8WmazD2cdvHgZXIRV3A/exec",
    customers: { id: COMMON_MASTER, gid: "291761179" },
    contracts: { id: COMMON_MASTER, gid: "1075842706" },
    roster: { id: "1psNFcJnLEtKA5aV8L1S2lz1Lf43CbMtHgK3wiYQjm3M", gid: "1244262789" },
    staffComments: { id: KYOTO_OFFICE, gid: "1951557240" },
    modes: modeSheets("1IeHd44h8DLVQ5lfzrUfOqQTeCqwKZxyTZncsx5zmIKI", KYOTO_OFFICE, {
      order: ["1545570796", "246490748", "466714305"],
      route: ["818808630", "890306702", "883066081"],
      sroute: ["286281139", "1154501548", "1791720150"],
      dq: ["1429225027", "251703059", "1612478478"],
      kz: ["1987434805", "1809423102", "452341821"],
      ps: ["2012966878", "1906766883", "792533808"],
      cc: ["996744145", "180097524", "1390409653"],
      ot: ["1535241029", "1619894071", "1299348821"],
      cx: ["48515062", "1754362072", "383277195"],
    }),
    bulkActions: true,
    defaultRejectionStatuses: ["未処理", "削除", "再送"],
  },
};

export function isStoreId(value: unknown): value is StoreId {
  return value === "kobe" || value === "kyoto";
}

export function sheetUrl({ id, gid }: SheetRef): string {
  return `https://docs.google.com/spreadsheets/d/${id}/edit?gid=${gid}#gid=${gid}`;
}
