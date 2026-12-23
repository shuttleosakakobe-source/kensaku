const JST = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** 日本時間の "YYYY/MM/DD HH:mm:ss"（シートに保存している形式） */
export function jstTimestamp(now = new Date()): string {
  const p = Object.fromEntries(JST.formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}/${p.month}/${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export function jstDate(now = new Date()): string {
  return jstTimestamp(now).slice(0, 10);
}

/** 日付（時刻つきも可）を、大小比較できる "YYYY/MM/DD HH:mm:ss" にそろえる。読めなければ空文字。 */
export function normalizeDateTime(value: string): string {
  const m = value
    .trim()
    .match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (!m) return "";
  const [, y, mo, d, h = "0", mi = "0", s = "0"] = m;
  const two = (n = "0") => n.padStart(2, "0");
  return `${y}/${two(mo)}/${two(d)} ${two(h)}:${two(mi)}:${two(s)}`;
}

export function isSameDay(value: string, now = new Date()): boolean {
  return normalizeDateTime(value).slice(0, 10) === jstDate(now);
}
