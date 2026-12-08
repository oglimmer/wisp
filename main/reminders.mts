import path from 'path';
import fs from 'fs';
import { handle } from './ipc.mjs';
import { noteOwnWrite } from './watch.mjs';
import { assertInsideVault } from './guards.mjs';
import { REMINDER_INBOX } from './tree.mjs';

const fsp = fs.promises;

// The reminder list lives in the vault root so it travels with the notes, but it
// is app state rather than a note — hidden from the tree (and from smart insert).
const REMINDERS_FILE = '.wisp-reminders.json';

// ---- Reminders ----

// The stored list, whichever shape the file has: a bare array (early versions) or
// `{ reminders: [...] }`.
function listOf(parsed: unknown): unknown[] {
  const list = Array.isArray(parsed) ? parsed : parsed && (parsed as { reminders?: unknown }).reminders;
  return Array.isArray(list) ? list : [];
}

function text(v: unknown) {
  return typeof v === 'string' ? v : '';
}

// ---- The inbox ----
//
// Other apps hand reminders over by dropping a file into `.wisp-inbox/` rather than
// writing `.wisp-reminders.json`: the renderer holds the list in memory and rewrites
// the whole file on every change, so an outside write to it would be lost at the
// next edit. A drop is `{ reminders: [{ id, title, due, list, note, file }] }`,
// written under a dot name and renamed to `*.json` when complete. Sound Recorder
// sends confirmed meeting follow-ups this way.
//
// Merged here, on every read — the vault opening, and every `vault-changed` (the
// watcher passes inbox events through) — so a drop shows up within a second while
// the app runs, and at the next start when it doesn't. The list is written first and
// the drop deleted after, so a crash in between repeats the merge rather than losing
// it, and the `id` check makes the repeat a no-op.
async function mergeInbox(baseFolder: string, file: string) {
  let dir: string;
  let names: string[];
  try {
    // The inbox's files get deleted, so it must not be a symlink out of the vault.
    dir = assertInsideVault(baseFolder, path.join(baseFolder, REMINDER_INBOX));
    names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort();
  } catch {
    return;
  }
  if (!names.length) return;

  const current = fs.existsSync(file) ? listOf(JSON.parse(await fsp.readFile(file, 'utf8'))) : [];
  const ids = new Set(current.map((r) => text(r && (r as { id?: unknown }).id)));
  const merged: string[] = [];
  let added = 0;
  for (const name of names) {
    let drop: unknown;
    try {
      drop = JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'));
    } catch {
      // Unreadable or not JSON: left in place, and not counted as merged.
      continue;
    }
    for (const raw of listOf(drop)) {
      const r = (raw || {}) as Record<string, unknown>;
      const title = text(r.title).trim();
      const due = text(r.due);
      // The renderer drops a reminder without a title or a date on load anyway.
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(due)) continue;
      const id = text(r.id) || Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      if (ids.has(id)) continue;
      ids.add(id);
      current.push({ id, title, due, list: text(r.list).trim() || 'todo', note: text(r.note), file: text(r.file) });
      added++;
    }
    merged.push(name);
  }
  if (added) {
    noteOwnWrite(file);
    await fsp.writeFile(file, JSON.stringify({ reminders: current }, null, 2), 'utf8');
  }
  for (const name of merged) await fsp.rm(path.join(dir, name), { force: true });
}

// The whole list is read and written as one JSON document — same philosophy as the
// tree (rebuild, don't mutate). It's small, and keeping it a single plain file means
// the vault stays self-describing with no index to fall out of sync.
handle('read-reminders', async (baseFolder) => {
  if (!baseFolder || !fs.existsSync(baseFolder)) return { ok: true, reminders: [] };
  const file = path.join(baseFolder, REMINDERS_FILE);
  await mergeInbox(baseFolder, file);
  if (!fs.existsSync(file)) return { ok: true, reminders: [] };
  return { ok: true, reminders: listOf(JSON.parse(await fsp.readFile(file, 'utf8'))) };
});

handle('write-reminders', async (baseFolder, reminders) => {
  if (!baseFolder || !fs.existsSync(baseFolder)) return { ok: false, error: 'No folder open.' };
  const file = path.join(baseFolder, REMINDERS_FILE);
  const body = JSON.stringify({ reminders: Array.isArray(reminders) ? reminders : [] }, null, 2);
  noteOwnWrite(file);
  await fsp.writeFile(file, body, 'utf8');
  return { ok: true };
});
