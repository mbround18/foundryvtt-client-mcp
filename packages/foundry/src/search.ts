/** Lower case, without accents and punctuation. */
const plain = (text: string) =>
  text.normalize("NFD").replace(/[\p{M}'’]/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const SMALL = new Set(["a", "an", "and", "for", "of", "the", "to", "with"]);
/** The words that count: "Potion of Healing" is looked for as "potion" and "healing". */
export function wordsOf(query: string): string[] {
  const all = plain(query).split(" ").filter(Boolean);
  const telling = all.filter((w) => !SMALL.has(w));
  return telling.length ? telling : all;
}

/** How well a name fits, best first from 0; undefined if a word is missing. */
export function rank(name: string | undefined, query: string): number | undefined {
  if (!query.trim()) return 0;
  const [text, wanted] = [plain(name ?? ""), plain(query)];
  if (!wanted) return name?.includes(query.trim()) ? 0 : undefined;
  if (text === wanted) return 0;
  const words = wordsOf(query);
  // "firebolt" is Fire Bolt too.
  const [joined, wantedJoined] = [text.replaceAll(" ", ""), wanted.replaceAll(" ", "")];
  const allStart = words.every((w) => ` ${text}`.includes(` ${w}`));
  if (joined === wantedJoined || (allStart && wordsOf(text).length === words.length)) return 1;
  if (text.startsWith(wanted)) return 2;
  if (` ${text}`.includes(` ${wanted}`)) return 3;
  if (allStart) return 4;
  return words.every((w) => text.includes(w)) || joined.includes(wantedJoined) ? 5 : undefined;
}

/** Whether two words differ by a typing mistake or two: a letter wrong, missing, extra, or swapped with the next. */
function alike(a: string, b: string): boolean {
  const allowed = Math.min(a.length, b.length) < 4 ? 0 : Math.max(a.length, b.length) < 8 ? 1 : 2;
  if (Math.abs(a.length - b.length) > allowed) return false;
  let [older, last] = [[] as number[], Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      row[j] = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, older[j - 2]! + 1);
    }
    [older, last] = [last, row];
  }
  return last[b.length]! <= allowed;
}

/** For a search that found nothing: up to five things whose name shares most words with the query, give or take a typing mistake. */
export function near<T extends { name?: string }>(things: T[], query: string): T[] {
  const words = wordsOf(query);
  return things
    .map((thing) => {
      const name = wordsOf(thing.name ?? "");
      return { thing, shared: words.filter((w) => name.some((n) => n === w || alike(n, w))).length, length: name.length };
    })
    .filter(({ shared }) => shared * 2 > words.length)
    .sort((a, b) => b.shared - a.shared || a.length - b.length)
    .slice(0, 5)
    .map(({ thing }) => thing);
}
