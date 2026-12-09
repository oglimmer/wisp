import path from 'path';

// The Markdown side of a person's note (main/people.mts): no fs, no electron, so
// scripts/check-people.mjs can run it under plain node.

// The vault folder with one note per person, and the subfolder of the reminder
// inbox (.wisp-inbox) that Sound Recorder drops 1:1 points into.
export const PEOPLE_DIR = 'People';
export const PEOPLE_INBOX = 'one-on-ones';

export const NEXT_HEADING = 'Next 1:1';
// Free notes about the person, under one `### <date> — <meeting>` heading per meeting.
export const NOTES_HEADING = 'Notes';

export type Kind = 'oneonone' | 'note';

export interface DropItem {
  person: string;
  kind: Kind;
  text: string;
  meeting: string;
  date: string;
  /** Vault-relative path of the meeting notes, or ''. */
  file: string;
}

function str(v: unknown) {
  return typeof v === 'string' ? v.trim() : '';
}

// A person's name as a file name: the characters no file system takes (and `/`)
// become spaces, and a leading dot — a hidden file, which the tree would not show —
// is dropped. '' means the name has nothing left to use.
export function personFileName(name: string) {
  return name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .trim();
}

export function template(name: string) {
  return `# ${name}\n\n## ${NEXT_HEADING}\n\n## ${NOTES_HEADING}\n`;
}

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

// The lines of the section under the heading `<level #s> <heading>` (case ignored),
// looked for in lines [from, to): [first body line, end) — end is the next heading
// of the same or a higher level, or `to`. null when there is no such section.
function sectionRange(lines: string[], heading: string, level = 2, from = 0, until?: number) {
  const to = until ?? lines.length;
  const want = heading.toLowerCase();
  let start = -1;
  for (let i = from; i < to; i++) {
    const m = HEADING_RE.exec(lines[i]);
    if (!m) continue;
    if (start >= 0 && m[1].length <= level) return { start, end: i };
    if (start < 0 && m[1].length === level && m[2].toLowerCase() === want) start = i + 1;
  }
  return start >= 0 ? { start, end: to } : null;
}

// Puts `block` after the last non-blank line before `end` (not above `start`): one
// blank line before it if `blankBefore`, one after it if more follows.
function insertAt(lines: string[], start: number, end: number, block: string[], blankBefore: boolean) {
  let at = end;
  while (at > start && !lines[at - 1].trim()) at--;
  const before = blankBefore || at === start ? [''] : [];
  let rest = at;
  while (rest < lines.length && !lines[rest].trim()) rest++;
  const after = rest < lines.length ? [''] : [];
  return [...lines.slice(0, at), ...before, ...block, ...after, ...lines.slice(rest)].join('\n') + '\n';
}

// The heading a meeting's notes go under in Notes: `<date> — [meeting](link)`.
export function notesHeading(it: DropItem) {
  return [it.date, meetingRef(it)].filter(Boolean).join(' — ') || 'Notes';
}

// Puts notes under `### <date> — <meeting>` in the Notes section: under that
// heading if it is there (a second Confirm for the same meeting), else under a new
// one at the end. A missing Notes section is added at the end of the note.
export function insertNotes(text: string, heading: string, items: string[]) {
  let lines = text.replace(/\s+$/, '').split('\n');
  if (!sectionRange(lines, NOTES_HEADING)) lines = [...lines, '', `## ${NOTES_HEADING}`];
  const notes = sectionRange(lines, NOTES_HEADING)!;
  const day = sectionRange(lines, heading, 3, notes.start, notes.end);
  if (day) return insertAt(lines, day.start, day.end, items, false);
  return insertAt(lines, notes.start, notes.end, [`### ${heading}`, '', ...items], true);
}

// Puts `items` at the end of the section's list, after its last non-blank line,
// and keeps one blank line before the next heading. A missing section is added at
// the end of the note.
export function insertIntoSection(text: string, heading: string, items: string[]) {
  const lines = text.replace(/\s+$/, '').split('\n');
  let range = sectionRange(lines, heading);
  if (!range) {
    lines.push('', `## ${heading}`);
    range = { start: lines.length, end: lines.length };
  }
  return insertAt(lines, range.start, range.end, items, false);
}

// A path as a Markdown ref, segment by segment: spaces and parens escaped. The
// same as refs.mts's encodeRef, which cannot be imported here (refs pulls in
// electron through tree.mjs).
function encodeRef(rel: string) {
  return rel
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .join('/');
}

// The meeting, linked from People/ to its notes when they are in the vault.
function meetingRef(it: DropItem) {
  return it.file
    ? `[${it.meeting.replace(/[[\]]/g, '')}](${encodeRef(path.posix.relative(PEOPLE_DIR, it.file))})`
    : it.meeting;
}

// One item as its Markdown line. A note is the text only: its date and meeting are
// in the heading above it.
export function itemLine(it: DropItem) {
  const text = it.text.replace(/\s*\n\s*/g, ' ');
  if (it.kind === 'note') return '- ' + text;
  const source = [meetingRef(it), it.date].filter(Boolean).join(', ');
  return (it.kind === 'oneonone' ? '- [ ] ' : '- ') + text + (source ? ` — ${source}` : '');
}

// Already in the note: the same item text on a list line, ticked or not. A repeat
// merge (the drop was not deleted) and a second Confirm both land here.
export function hasItem(text: string, it: DropItem) {
  const want = it.text.replace(/\s*\n\s*/g, ' ');
  return text.split('\n').some((l) => {
    const m = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(l);
    return !!m && (m[1] === want || m[1].startsWith(want + ' — '));
  });
}

export function readDrop(raw: unknown): DropItem[] {
  const items = raw && (raw as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((x) => {
    const r = (x || {}) as Record<string, unknown>;
    // 'takeaway' (an early Sound Recorder kind, since dropped) is a note.
    const kind: Kind = r.kind === 'note' || r.kind === 'takeaway' ? 'note' : 'oneonone';
    const it = { person: str(r.person), kind, text: str(r.text), meeting: str(r.meeting), date: str(r.date), file: str(r.file) };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date)) it.date = '';
    return it.person && it.text && personFileName(it.person) ? [it] : [];
  });
}

// The open points: `- [ ]` lines in the Next 1:1 section.
export function openPoints(text: string) {
  const lines = text.split('\n');
  const range = sectionRange(lines, NEXT_HEADING);
  if (!range) return 0;
  return lines.slice(range.start, range.end).filter((l) => /^\s*[-*+]\s+\[ \]\s+\S/.test(l)).length;
}
