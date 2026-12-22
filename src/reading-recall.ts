import type { LivedMoment, RememberedScene } from './lived-memory.js';
import type { Store } from './store.js';

interface Row {
  seq: number;
  value: string;
}
interface ReadingCue {
  id: string;
  at: string;
  source: string;
  text: string;
}
interface ReadingVisit {
  anchor: ReadingCue & { matchedPassage: string };
  lastRecordedReading: ReadingCue;
  entry?: { id: string; at: string; actionKind: string; reason: string; point?: [number, number] };
  following: ReadingCue[];
  omitted: number;
  continuationUnknown: boolean;
}
/** Expand a recognized passage into its recorded reading context, using the existing archive. */
export function recallReading(
  store: Store,
  serial: string,
  scene: RememberedScene | undefined,
  now: number,
) {
  if (!scene?.text.trim()) return [];
  // Long literal passages identify content; common buttons and app chrome do not.
  const passages = [
    ...new Set(
      scene.text
        .split(' · ')
        .map((text) => text.trim())
        .filter((text) => text.length >= 24)
        .map((text) => text.slice(0, 64)),
    ),
  ].slice(0, 8);
  if (!passages.length) return [];
  const since = new Date(now - 7 * 86400000).toISOString(),
    until = new Date(now).toISOString();
  const predicate = passages
    .map(() => "instr(json_extract(value,'$.scene.text'),?)>0")
    .join(' OR ');
  const query = `SELECT seq,value FROM lived_moments WHERE serial=? AND package=? AND at>=? AND at<? AND json_extract(value,'$.kind')='screen-reading' AND (${predicate}) ORDER BY seq`;
  const args = [serial, scene.package, since, until, ...passages];
  const anchors = new Map<number, Row>();
  for (const row of [
    ...store.db.prepare(query + ' ASC LIMIT 256').all(...args),
    ...store.db.prepare(query + ' DESC LIMIT 256').all(...args),
  ] as unknown as Row[])
    anchors.set(row.seq, row);
  const ranges: { from: number; to: number }[] = [],
    visits: ReadingVisit[] = [];
  const following = store.db.prepare(
    'SELECT seq,value FROM lived_moments WHERE serial=? AND seq>? AND at<=? ORDER BY seq LIMIT 120',
  );
  for (const row of [...anchors.values()].sort((a, b) => a.seq - b.seq)) {
    if (ranges.some((range) => row.seq >= range.from && row.seq <= range.to)) continue;
    const anchor = JSON.parse(row.value) as LivedMoment;
    const trail: ReadingCue[] = [];
    let lastAt = Date.parse(anchor.at),
      end = row.seq;
    const rows = following.all(serial, row.seq, until) as unknown as Row[];
    for (const next of rows) {
      const moment = JSON.parse(next.value) as LivedMoment;
      if (
        moment.package !== scene.package ||
        Date.parse(moment.at) - lastAt > 30 * 60000 ||
        (anchor.scene?.activity &&
          moment.scene?.activity &&
          anchor.scene.activity !== moment.scene.activity) ||
        (moment.kind === 'action' &&
          (['launch', 'open_url', 'tap', 'long_press'].includes(moment.actionKind ?? '') ||
            (moment.actionKind === 'key' && ['back', 'home', 'recent'].includes(moment.key ?? ''))))
      )
        break;
      lastAt = Date.parse(moment.at);
      end = next.seq;
      if (
        moment.kind === 'screen-reading' &&
        moment.text &&
        moment.text !== anchor.text &&
        !trail.some((read) => read.text === moment.text)
      )
        trail.push({
          id: moment.id,
          at: moment.at,
          source: moment.source,
          text: moment.text.slice(0, 160),
        });
    }
    ranges.push({ from: row.seq, to: end });
    const previous = store.db
      .prepare(
        "SELECT value FROM lived_moments WHERE serial=? AND package=? AND seq<? AND at>=? AND json_extract(value,'$.kind')='action' ORDER BY seq DESC LIMIT 1",
      )
      .get(
        serial,
        scene.package,
        row.seq,
        new Date(Date.parse(anchor.at) - 120000).toISOString(),
      ) as { value: string } | undefined;
    const entry = previous ? (JSON.parse(previous.value) as LivedMoment) : undefined;
    visits.push({
      anchor: {
        id: anchor.id,
        at: anchor.at,
        source: anchor.source,
        text: anchor.text ?? '',
        matchedPassage: passages.find((p) => anchor.scene!.text.includes(p))!,
      },
      lastRecordedReading: trail.at(-1) ?? {
        id: anchor.id,
        at: anchor.at,
        source: anchor.source,
        text: anchor.text ?? '',
      },
      ...(entry
        ? {
            entry: {
              id: entry.id,
              at: entry.at,
              actionKind: entry.actionKind!,
              reason: entry.reason ?? '',
              point: entry.point,
            },
          }
        : {}),
      following: trail,
      omitted: 0,
      continuationUnknown: rows.length === 120 && end === rows.at(-1)?.seq,
    });
  }
  // Reopening the same passage does not replace the developed history with a fresh opening.
  const developed = [...visits].sort(
    (a, b) =>
      b.anchor.at.slice(0, 10).localeCompare(a.anchor.at.slice(0, 10)) ||
      b.following.length - a.following.length ||
      b.anchor.at.localeCompare(a.anchor.at),
  )[0];
  const previousEntries = visits
    .filter(
      (visit) =>
        visit.entry && ['tap', 'long_press', 'launch', 'open_url'].includes(visit.entry.actionKind),
    )
    .slice(-3)
    .map((visit) => ({
      attempt: visit.entry!,
      observed: {
        id: visit.anchor.id,
        at: visit.anchor.at,
        source: visit.anchor.source,
        text: visit.anchor.text,
      },
    }));
  const selected = developed
    ? [
        {
          ...developed,
          previousEntries,
          matchingVisits: visits.length,
          latestMatchedAt: visits.at(-1)!.anchor.at,
        },
      ]
    : [];
  let budget = 6000;
  return selected.flatMap((visit) => {
    const result = {
      ...visit,
      following: [] as typeof visit.following,
      omitted: visit.following.length,
    };
    const overhead = JSON.stringify(result).length;
    if (overhead > budget) return [];
    budget -= overhead;
    const chosen = new Set<number>();
    // Preserve the last recorded progress even when the intervening excerpts do not fit.
    for (const index of [visit.following.length - 1, ...visit.following.map((_, i) => i)]) {
      if (index < 0 || chosen.has(index)) continue;
      const size = JSON.stringify(visit.following[index]).length;
      if (size > budget) continue;
      chosen.add(index);
      budget -= size;
    }
    result.following = [...chosen].sort((a, b) => a - b).map((index) => visit.following[index]);
    result.omitted -= chosen.size;
    return [result];
  });
}
