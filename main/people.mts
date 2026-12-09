import path from 'path';
import fs from 'fs';
import { handle } from './ipc.mjs';
import { noteOwnWrite } from './watch.mjs';
import { assertInsideVault, vaultPath } from './guards.mjs';
import { REMINDER_INBOX } from './tree.mjs';
import { NEXT_HEADING, PEOPLE_DIR, PEOPLE_INBOX, hasItem, insertIntoSection, insertNotes, itemLine, notesHeading, openPoints, personFileName, readDrop, template } from './people-notes.mjs';
import type { DropItem } from './people-notes.mjs';
import type { Person } from '../types/ipc';

const fsp = fs.promises;

// ---- People: one note per person I have 1:1s with ----
//
// `People/<Name>.md` is an ordinary note — edited, ticked and committed like any
// other — with two sections the app knows by name:
//
//   ## Next 1:1      a checklist: what to bring up next time. `- [ ]` is open.
//   ## Notes         free notes, under `### <date> — <meeting>`, one heading per meeting.
//
// Anything else in the note is the user's and is never touched. The sidebar's
// "1:1s" view lists the people and counts the open points (renderer/tree.ts).
//
// Sound Recorder hands over what it found in a meeting, once the user confirmed it,
// by dropping `{ items: [{ person, kind, text, meeting, date, file }] }` (kind: oneonone
// or note) into
// `.wisp-inbox/one-on-ones/` — a subfolder, so a Wisp without this module (which
// merges and then deletes every `*.json` at the inbox's top level as reminders) leaves
// these drops alone instead of deleting them as empty. Same rules as the reminder
// inbox otherwise: written under a dot name and renamed, merged on every read, the
// note written before the drop is deleted, and a repeat is a no-op (an item whose
// line is already in the note is skipped).

// The note for `name` in People/: the existing one when a name differs only in
// case ("anna" finds Anna.md), else the path a new one gets.
async function noteFor(dir: string, name: string) {
  const base = personFileName(name);
  if (!base) return null;
  let names: string[] = [];
  try {
    names = await fsp.readdir(dir);
  } catch {}
  const hit = names.find((n) => n.toLowerCase() === `${base}.md`.toLowerCase());
  return path.join(dir, hit || `${base}.md`);
}

// Merges every drop in the inbox into the people's notes. `skip` is the note open
// in the editor with unsaved changes: its autosave would write the old buffer back
// over the merge, so a drop for that person waits for the next read.
async function mergePeopleInbox(baseFolder: string, skip: string | null) {
  let dir: string;
  let names: string[];
  try {
    dir = assertInsideVault(baseFolder, path.join(baseFolder, REMINDER_INBOX, PEOPLE_INBOX));
    names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort();
  } catch {
    return;
  }
  const peopleDir = assertInsideVault(baseFolder, path.join(baseFolder, PEOPLE_DIR));
  for (const name of names) {
    let items: DropItem[];
    try {
      items = readDrop(JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8')));
    } catch {
      continue; // unreadable or not JSON: left in place
    }
    const byNote = new Map<string, DropItem[]>();
    for (const it of items) {
      const note = await noteFor(peopleDir, it.person);
      if (note) byNote.set(note, [...(byNote.get(note) || []), it]);
    }
    if (skip && [...byNote.keys()].some((n) => path.resolve(n) === path.resolve(skip))) continue;
    await fsp.mkdir(peopleDir, { recursive: true });
    for (const [note, list] of byNote) {
      assertInsideVault(baseFolder, note);
      const exists = fs.existsSync(note);
      let text = exists ? await fsp.readFile(note, 'utf8') : template(list[0].person);
      const fresh = list.filter((it) => !hasItem(text, it));
      const points = fresh.filter((it) => it.kind === 'oneonone').map(itemLine);
      if (points.length) text = insertIntoSection(text, NEXT_HEADING, points);
      // Notes: one dated heading per meeting.
      const notes = fresh.filter((it) => it.kind === 'note');
      for (const heading of new Set(notes.map(notesHeading))) {
        text = insertNotes(text, heading, notes.filter((it) => notesHeading(it) === heading).map(itemLine));
      }
      // Not noteOwnWrite: this *is* news to the renderer — the tree, the 1:1 counts
      // and an open copy of the note all have to be re-read.
      if (fresh.length || !exists) await fsp.writeFile(note, text, 'utf8');
    }
    await fsp.rm(path.join(dir, name), { force: true });
  }
}

handle('read-people', async (baseFolder, skip) => {
  if (!baseFolder || !fs.existsSync(baseFolder)) return { ok: true, people: [] };
  await mergePeopleInbox(baseFolder, typeof skip === 'string' ? skip : null);
  const dir = assertInsideVault(baseFolder, path.join(baseFolder, PEOPLE_DIR));
  let names: string[] = [];
  try {
    names = (await fsp.readdir(dir)).filter((n) => n.toLowerCase().endsWith('.md') && !n.startsWith('.'));
  } catch {
    return { ok: true, people: [] };
  }
  const people: Person[] = [];
  for (const n of names) {
    const file = path.join(dir, n);
    try {
      const st = await fsp.stat(file);
      if (!st.isFile()) continue;
      people.push({ name: n.slice(0, -3), path: file, open: openPoints(await fsp.readFile(file, 'utf8')), mtime: st.mtimeMs });
    } catch {}
  }
  people.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { ok: true, people };
});

// A new person: People/<Name>.md from the template. An existing note (any case) is
// returned as it is.
handle('create-person', async (baseFolder, name) => {
  if (typeof baseFolder !== 'string' || typeof name !== 'string') return { ok: false, error: 'No folder open.' };
  const dir = vaultPath(baseFolder, PEOPLE_DIR);
  const note = await noteFor(dir, name);
  if (!note) return { ok: false, error: 'That name cannot be a file name.' };
  assertInsideVault(baseFolder, note);
  if (!fs.existsSync(note)) {
    await fsp.mkdir(dir, { recursive: true });
    noteOwnWrite(note);
    await fsp.writeFile(note, template(name.trim()), 'utf8');
  }
  return { ok: true, path: note };
});
