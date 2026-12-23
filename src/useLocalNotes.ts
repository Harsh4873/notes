import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newerThanSaved, openLocalStore, readBackup, type LocalStore } from './localNotes';
import { DEFAULT_NOTES_SETTINGS, INBOX_FOLDER_ID, sortFolders, sortNotes } from './notesCore';
import {
  assertRecordId,
  assertRevision,
  checkFolderPatch,
  checkNewFolder,
  checkNewNote,
  checkNoteCanChange,
  checkNotePatch,
  checkSettingsPatch,
} from './noteInput';
import type {
  CreateNoteInput,
  FolderRecord,
  NoteRecord,
  NotesSettings,
  NotesStorageApi,
  NotesSyncStatus,
  UpdateFolderPatch,
  UpdateNotePatch,
  UpdateSettingsPatch,
} from './types';

export interface LocalNotesApi extends NotesStorageApi {
  keepsNotes: boolean;
  /** Adds the notes in a backup file and returns how many were added or updated. */
  restore: (text: string) => Promise<number>;
}

function newId() {
  return crypto.randomUUID().replaceAll('-', '');
}

function saveMessage(error: unknown) {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return 'This browser has run out of space. Download a backup, then remove large pictures.';
  }
  return error instanceof Error && error.message ? error.message : 'This browser could not save the note.';
}

/** Notes kept in this browser. Does nothing until `active` is true. */
export function useLocalNotes(active: boolean): LocalNotesApi {
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [settings, setSettings] = useState<NotesSettings>(DEFAULT_NOTES_SETTINGS);
  const [notesReady, setNotesReady] = useState(false);
  const [keepsNotes, setKeepsNotes] = useState(true);
  const [syncStatus, setSyncStatus] = useState<NotesSyncStatus>('idle');
  const [error, setError] = useState<string>();
  const storeRef = useRef<Promise<LocalStore> | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const foldersRef = useRef<FolderRecord[]>([]);
  const notesRef = useRef<NoteRecord[]>([]);

  const store = useCallback(() => {
    storeRef.current ??= openLocalStore();
    return storeRef.current;
  }, []);

  const showNotes = useCallback((next: readonly NoteRecord[]) => {
    notesRef.current = sortNotes(next);
    setNotes(notesRef.current);
  }, []);

  const showFolders = useCallback((next: readonly FolderRecord[]) => {
    foldersRef.current = sortFolders(next);
    setFolders(foldersRef.current);
  }, []);

  const showNote = useCallback((note: NoteRecord) => {
    showNotes([...notesRef.current.filter((item) => item.id !== note.id), note]);
  }, [showNotes]);

  const showFolder = useCallback((folder: FolderRecord) => {
    showFolders([...foldersRef.current.filter((item) => item.id !== folder.id), folder]);
  }, [showFolders]);

  const reload = useCallback(async () => {
    const opened = await store();
    const data = await opened.load();
    showNotes(data.notes);
    showFolders(data.folders);
    setSettings(data.settings);
    setKeepsNotes(opened.keepsNotes);
    setNotesReady(true);
  }, [showFolders, showNotes, store]);

  useEffect(() => {
    if (!active) return undefined;
    let closed = false;
    const load = () => {
      void reload().then(
        () => { if (!closed) setSyncStatus('synced'); },
        (loadError) => { if (!closed) { setError(saveMessage(loadError)); setSyncStatus('error'); } },
      );
    };
    load();
    // Two Notes tabs share the same notes, so a save in one shows up in the other.
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('harsh-bet-notes');
    channelRef.current = channel;
    if (channel) channel.onmessage = load;
    return () => {
      closed = true;
      channel?.close();
      channelRef.current = null;
    };
  }, [active, reload]);

  const save = useCallback(async <T,>(write: (opened: LocalStore) => Promise<T>): Promise<T> => {
    setSyncStatus('syncing');
    try {
      const value = await write(await store());
      setError(undefined);
      setSyncStatus('synced');
      channelRef.current?.postMessage('changed');
      return value;
    } catch (saveError) {
      setError(saveMessage(saveError));
      setSyncStatus('error');
      throw saveError;
    }
  }, [store]);

  const createNote = useCallback(async (input: CreateNoteInput = {}) => {
    const fields = checkNewNote(input);
    const id = newId();
    const now = new Date().toISOString();
    showNote(await save((opened) => opened.changeNote(id, () => ({ id, ...fields, revision: 0, createdAt: now, updatedAt: now }))));
    return id;
  }, [save, showNote]);

  const updateNote = useCallback(async (id: string, patch: UpdateNotePatch, expectedRevision: number) => {
    assertRecordId(id, 'Note');
    assertRevision(expectedRevision);
    const data = checkNotePatch(patch);
    if (Object.keys(data).length === 0) return;
    showNote(await save((opened) => opened.changeNote(id, (current) => {
      if (!current) throw new Error('This note is no longer in this browser.');
      checkNoteCanChange(current, expectedRevision, data);
      return { ...current, ...data, revision: current.revision + 1, updatedAt: new Date().toISOString() };
    })));
  }, [save, showNote]);

  const setNoteTrashed = useCallback(async (id: string, trashed: boolean, expectedRevision: number) => {
    assertRecordId(id, 'Note');
    assertRevision(expectedRevision);
    const saved = await save((opened) => opened.changeNote(id, (current) => {
      if (!current) throw new Error('This note is no longer in this browser.');
      checkNoteCanChange(current, expectedRevision);
      if ((current.deleted === true) === trashed) return current;
      const now = new Date().toISOString();
      const { deleted: _deleted, deletedAt: _deletedAt, ...live } = current;
      return {
        ...live,
        ...(trashed ? { deleted: true as const, deletedAt: now } : {}),
        revision: current.revision + 1,
        updatedAt: now,
      };
    }));
    showNote(saved);
    return saved.revision;
  }, [save, showNote]);

  const createFolder = useCallback(async (name: string, color?: string) => {
    const fields = checkNewFolder(name, color, foldersRef.current);
    const id = newId();
    const now = new Date().toISOString();
    const folder = { id, ...fields, createdAt: now, updatedAt: now };
    await save((opened) => opened.putFolder(folder));
    showFolder(folder);
    return id;
  }, [save, showFolder]);

  const updateFolder = useCallback(async (id: string, patch: UpdateFolderPatch) => {
    assertRecordId(id, 'Folder');
    const data = checkFolderPatch(patch);
    const current = foldersRef.current.find((folder) => folder.id === id);
    if (!current || Object.keys(data).length === 0) return;
    const folder = { ...current, ...data, updatedAt: new Date().toISOString() };
    await save((opened) => opened.putFolder(folder));
    showFolder(folder);
  }, [save, showFolder]);

  const deleteNotes = useCallback(async (ids: readonly string[]) => {
    await save((opened) => opened.removeNotes(ids));
    showNotes(notesRef.current.filter((note) => !ids.includes(note.id)));
  }, [save, showNotes]);

  const deleteFolder = useCallback(async (id: string) => {
    const now = new Date().toISOString();
    const moved = notesRef.current
      .filter((note) => note.folderId === id)
      .map((note) => ({ ...note, folderId: INBOX_FOLDER_ID, revision: note.revision + 1, updatedAt: now }));
    await save((opened) => opened.removeFolder(id, moved));
    showNotes([...notesRef.current.filter((note) => note.folderId !== id), ...moved]);
    showFolders(foldersRef.current.filter((folder) => folder.id !== id));
  }, [save, showFolders, showNotes]);

  const updateSettings = useCallback(async (patch: UpdateSettingsPatch) => {
    const data = checkSettingsPatch(patch);
    if (Object.keys(data).length === 0) return;
    const next = { ...settings, ...data, updatedAt: new Date().toISOString() };
    await save((opened) => opened.putSettings(next));
    setSettings(next);
  }, [save, settings]);

  const restore = useCallback(async (text: string) => {
    const backup = readBackup(text);
    const newNotes = newerThanSaved(backup.notes, notesRef.current);
    await save((opened) => opened.addAll(newNotes, newerThanSaved(backup.folders, foldersRef.current)));
    await reload();
    return newNotes.length;
  }, [reload, save]);

  const retrySync = useCallback(() => {
    setError(undefined);
    void reload().then(() => setSyncStatus('synced'), (loadError) => {
      setError(saveMessage(loadError));
      setSyncStatus('error');
    });
  }, [reload]);

  return useMemo(() => ({
    notes,
    notesReady,
    folders,
    settings,
    syncStatus,
    error,
    keepsNotes,
    createNote,
    updateNote,
    setNoteTrashed,
    retrySync,
    createFolder,
    updateFolder,
    deleteNotes,
    deleteFolder,
    updateSettings,
    restore,
  }), [notes, notesReady, folders, settings, syncStatus, error, keepsNotes, createNote, updateNote, setNoteTrashed,
    retrySync, createFolder, updateFolder, deleteNotes, deleteFolder, updateSettings, restore]);
}
