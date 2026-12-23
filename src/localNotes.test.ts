import { describe, expect, it } from 'vitest';
import { makeBackup, memoryStore, newerThanSaved, readBackup } from './localNotes';
import type { NoteRecord } from './types';

const note = (id: string, updatedAt: string): NoteRecord => ({
  id,
  title: id,
  content: 'text',
  contentText: 'text',
  richBackup: '',
  format: 'plain',
  folderId: 'inbox',
  labels: ['home'],
  pinned: false,
  revision: 2,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt,
});

describe('notes in this browser', () => {
  it('reads back exactly what a backup saved', async () => {
    const { folders } = await memoryStore().load();
    const notes = [note('one', '2026-12-02T10:00:00.000Z')];
    expect(readBackup(makeBackup(notes, folders))).toEqual({ notes, folders });
  });

  it('refuses a file that is not a Notes backup', () => {
    expect(() => readBackup('hello')).toThrow('not a Notes backup');
    expect(() => readBackup('{"notes":[]}')).toThrow('not a Notes backup');
  });

  it('keeps a note that was edited after the backup was made', () => {
    const saved = [note('one', '2026-12-05T10:00:00.000Z')];
    const backup = [note('one', '2026-12-02T10:00:00.000Z'), note('two', '2026-12-02T10:00:00.000Z')];
    expect(newerThanSaved(backup, saved).map((item) => item.id)).toEqual(['two']);
  });

  it('moves notes out of a folder before removing it', async () => {
    const store = memoryStore();
    await store.changeNote('one', () => ({ ...note('one', '2026-12-02T10:00:00.000Z'), folderId: 'ideas' }));
    await store.removeFolder('ideas', [note('one', '2026-12-03T10:00:00.000Z')]);
    const data = await store.load();
    expect(data.folders.some((folder) => folder.id === 'ideas')).toBe(false);
    expect(data.notes[0].folderId).toBe('inbox');
  });
});
