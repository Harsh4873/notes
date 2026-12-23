import {
  DEFAULT_NOTES_SETTINGS,
  STARTER_FOLDERS,
  parseFolderRecord,
  parseNoteRecord,
  parseNotesSettings,
} from './notesCore';
import type { FolderRecord, NoteRecord, NotesSettings } from './types';

// Notes for people without an account. They are kept in this browser and never sent anywhere.

const DATABASE = 'harsh-bet-notes';
const STORES = ['notes', 'folders', 'settings'] as const;
const SETTINGS_KEY = 'current';

export interface LocalData {
  notes: NoteRecord[];
  folders: FolderRecord[];
  settings: NotesSettings;
}

export interface LocalStore {
  /** False when the browser refuses storage, so notes last only until the tab closes. */
  keepsNotes: boolean;
  load: () => Promise<LocalData>;
  /** Reads the saved note, lets `change` decide the new version, and saves it in one step. */
  changeNote: (id: string, change: (current: NoteRecord | null) => NoteRecord) => Promise<NoteRecord>;
  putFolder: (folder: FolderRecord) => Promise<void>;
  putSettings: (settings: NotesSettings) => Promise<void>;
  addAll: (notes: readonly NoteRecord[], folders: readonly FolderRecord[]) => Promise<void>;
  removeNotes: (ids: readonly string[]) => Promise<void>;
  removeFolder: (id: string, movedNotes: readonly NoteRecord[]) => Promise<void>;
}

function starterFolders(): FolderRecord[] {
  const now = new Date().toISOString();
  return STARTER_FOLDERS.map((folder) => ({ ...folder, createdAt: now, updatedAt: now }));
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('This browser could not save the note.'));
    transaction.onerror = () => undefined;
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      STORES.forEach((name) => {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close other Notes tabs, then reload.'));
  });
}

function browserStore(database: IDBDatabase): LocalStore {
  return {
    keepsNotes: true,
    async load() {
      const transaction = database.transaction(STORES, 'readonly');
      const [notes, folders, settings] = await Promise.all([
        result(transaction.objectStore('notes').getAll() as IDBRequest<unknown[]>),
        result(transaction.objectStore('folders').getAll() as IDBRequest<unknown[]>),
        result(transaction.objectStore('settings').get(SETTINGS_KEY) as IDBRequest<unknown>),
      ]);
      const savedFolders = folders.flatMap((folder) => parseFolderRecord(folder) ?? []);
      if (settings === undefined) {
        // First visit only, so folders someone deletes later stay deleted.
        const starters = starterFolders().filter((folder) => !savedFolders.some((saved) => saved.id === folder.id));
        const seeding = database.transaction(['folders', 'settings'], 'readwrite');
        starters.forEach((folder) => seeding.objectStore('folders').put(folder, folder.id));
        seeding.objectStore('settings').put(DEFAULT_NOTES_SETTINGS, SETTINGS_KEY);
        await finished(seeding);
        savedFolders.push(...starters);
      }
      return {
        notes: notes.flatMap((note) => parseNoteRecord(note) ?? []),
        folders: savedFolders,
        settings: parseNotesSettings(settings) ?? DEFAULT_NOTES_SETTINGS,
      };
    },
    async changeNote(id, change) {
      const transaction = database.transaction('notes', 'readwrite');
      const done = finished(transaction);
      const store = transaction.objectStore('notes');
      try {
        const next = change(parseNoteRecord(await result(store.get(id) as IDBRequest<unknown>)));
        store.put(next, id);
        await done;
        return next;
      } catch (error) {
        done.catch(() => undefined);
        try { transaction.abort(); } catch { /* It already ended. */ }
        throw error;
      }
    },
    async putFolder(folder) {
      const transaction = database.transaction('folders', 'readwrite');
      transaction.objectStore('folders').put(folder, folder.id);
      await finished(transaction);
    },
    async putSettings(settings) {
      const transaction = database.transaction('settings', 'readwrite');
      transaction.objectStore('settings').put(settings, SETTINGS_KEY);
      await finished(transaction);
    },
    async addAll(notes, folders) {
      const transaction = database.transaction(['notes', 'folders'], 'readwrite');
      notes.forEach((note) => transaction.objectStore('notes').put(note, note.id));
      folders.forEach((folder) => transaction.objectStore('folders').put(folder, folder.id));
      await finished(transaction);
    },
    async removeNotes(ids) {
      const transaction = database.transaction('notes', 'readwrite');
      ids.forEach((id) => transaction.objectStore('notes').delete(id));
      await finished(transaction);
    },
    async removeFolder(id, movedNotes) {
      const transaction = database.transaction(['notes', 'folders'], 'readwrite');
      movedNotes.forEach((note) => transaction.objectStore('notes').put(note, note.id));
      transaction.objectStore('folders').delete(id);
      await finished(transaction);
    },
  };
}

/** Used when the browser blocks storage. Everything works until the tab closes. */
export function memoryStore(): LocalStore {
  const notes = new Map<string, NoteRecord>();
  const folders = new Map(starterFolders().map((folder) => [folder.id, folder]));
  let settings = DEFAULT_NOTES_SETTINGS;
  return {
    keepsNotes: false,
    load: async () => ({ notes: [...notes.values()], folders: [...folders.values()], settings }),
    async changeNote(id, change) {
      const next = change(notes.get(id) ?? null);
      notes.set(id, next);
      return next;
    },
    async putFolder(folder) { folders.set(folder.id, folder); },
    async putSettings(next) { settings = next; },
    async addAll(nextNotes, nextFolders) {
      nextNotes.forEach((note) => notes.set(note.id, note));
      nextFolders.forEach((folder) => folders.set(folder.id, folder));
    },
    async removeNotes(ids) { ids.forEach((id) => notes.delete(id)); },
    async removeFolder(id, movedNotes) {
      movedNotes.forEach((note) => notes.set(note.id, note));
      folders.delete(id);
    },
  };
}

export async function openLocalStore(): Promise<LocalStore> {
  try {
    return browserStore(await openDatabase());
  } catch {
    return memoryStore();
  }
}

export function makeBackup(notes: readonly NoteRecord[], folders: readonly FolderRecord[]): string {
  return JSON.stringify({ app: 'notes', version: 1, savedAt: new Date().toISOString(), folders, notes }, null, 2);
}

/** Returns what is safe to add. Throws when the file is not a Notes backup. */
export function readBackup(text: string): { notes: NoteRecord[]; folders: FolderRecord[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('That file is not a Notes backup.');
  }
  const file = value as { app?: unknown; notes?: unknown; folders?: unknown } | null;
  if (!file || file.app !== 'notes' || !Array.isArray(file.notes) || !Array.isArray(file.folders)) {
    throw new Error('That file is not a Notes backup.');
  }
  return {
    notes: file.notes.flatMap((note) => parseNoteRecord(note) ?? []),
    folders: file.folders.flatMap((folder) => parseFolderRecord(folder) ?? []),
  };
}

/** A backup never replaces a note that was edited after the backup was made. */
export function newerThanSaved<T extends { id: string; updatedAt: string }>(incoming: readonly T[], saved: readonly T[]): T[] {
  const savedAt = new Map(saved.map((item) => [item.id, Date.parse(item.updatedAt)]));
  return incoming.filter((item) => Date.parse(item.updatedAt) > (savedAt.get(item.id) ?? -Infinity));
}
