/** Googleスプレッドシートが出力するCSVを、すべて文字列のまま読む（"NA"や"007"を変換しない）。 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let started = false;

  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    started = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      started = true;
    } else if (ch === ",") {
      endCell();
      started = true;
    } else if (ch === "\n") {
      endRow();
    } else if (ch !== "\r") {
      cell += ch;
      started = true;
    }
  }
  if (started) endRow();
  return rows;
}
