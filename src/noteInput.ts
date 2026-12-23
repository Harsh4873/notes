import {
  INBOX_FOLDER_ID,
  MAX_FOLDER_NAME_LENGTH,
  MAX_FOLDER_ORDER,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_NOTE_CONTENT_TEXT_LENGTH,
  MAX_NOTE_REVISION,
  MAX_NOTE_RICH_BACKUP_LENGTH,
  MAX_NOTE_TEXT_BYTES,
  MAX_NOTE_TITLE_LENGTH,
  isFolderColor,
  isFolderId,
  isFolderOrder,
  isNoteRevision,
  isRecordId,
  noteTextByteSize,
  normalizeLabels,
  truncateToUtf8Bytes,
  utf8ByteLength,
} from './notesCore';
import { NoteConflictError } from './types';
import type {
  CreateNoteInput,
  FolderRecord,
  NoteRecord,
  UpdateFolderPatch,
  UpdateNotePatch,
  UpdateSettingsPatch,
} from './types';

// Checks shared by both places a note can live: this browser and the owner's account.

const NEW_FOLDER_COLORS = ['clay', 'moss', 'gold', 'blue', 'plum', 'stone'];

function assertText(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string') throw new Error(`${field} must be text.`);
}

export function assertRecordId(value: unknown, label: string): asserts value is string {
  if (!isRecordId(value)) throw new Error(`${label} has an invalid id.`);
}

export function assertRevision(value: unknown): asserts value is number {
  if (!isNoteRevision(value)) {
    throw new Error(`Note revision must be a whole number from 0 to ${MAX_NOTE_REVISION}.`);
  }
}

function assertBody(value: unknown, field: string, limit: number): asserts value is string {
  assertText(value, field);
  if (utf8ByteLength(value) > limit) throw new Error('This note is too large to save. Split it, or remove a picture.');
}

function assertFits(content: string, contentText: string, richBackup: string) {
  if (noteTextByteSize(content, contentText, richBackup) > MAX_NOTE_TEXT_BYTES) {
    throw new Error('This note is too large to save. Split it, or remove a picture.');
  }
}

export type NoteFields = Omit<NoteRecord, 'id' | 'revision' | 'createdAt' | 'updatedAt' | 'deleted' | 'deletedAt'>;

export function checkNotePatch(patch: UpdateNotePatch): Partial<NoteFields> {
  const data: Partial<NoteFields> = {};
  if (patch.title !== undefined) {
    assertText(patch.title, 'Note title');
    data.title = truncateToUtf8Bytes(patch.title, MAX_NOTE_TITLE_LENGTH);
  }
  if (patch.content !== undefined) {
    assertBody(patch.content, 'Note content', MAX_NOTE_CONTENT_LENGTH);
    data.content = patch.content;
  }
  if (patch.contentText !== undefined) {
    assertBody(patch.contentText, 'Searchable note text', MAX_NOTE_CONTENT_TEXT_LENGTH);
    data.contentText = patch.contentText;
  }
  if (patch.richBackup !== undefined) {
    assertBody(patch.richBackup, 'Rich text backup', MAX_NOTE_RICH_BACKUP_LENGTH);
    data.richBackup = patch.richBackup;
  }
  if (patch.format !== undefined) {
    if (patch.format !== 'rich' && patch.format !== 'plain') throw new Error('Choose rich or plain text format.');
    data.format = patch.format;
  }
  if (patch.folderId !== undefined) {
    if (!isFolderId(patch.folderId)) throw new Error('Choose a valid folder.');
    data.folderId = patch.folderId;
  }
  if (patch.labels !== undefined) {
    if (!Array.isArray(patch.labels) || !patch.labels.every((label) => typeof label === 'string')) {
      throw new Error('Labels must be text.');
    }
    data.labels = normalizeLabels(patch.labels);
  }
  if (patch.pinned !== undefined) {
    if (typeof patch.pinned !== 'boolean') throw new Error('Pinned must be true or false.');
    data.pinned = patch.pinned;
  }
  return data;
}

export function checkNewNote(input: CreateNoteInput = {}): NoteFields {
  const data = checkNotePatch(input);
  const format = data.format ?? 'plain';
  const content = data.content ?? '';
  const fields: NoteFields = {
    title: data.title ?? '',
    content,
    contentText: data.contentText ?? (format === 'plain' ? content : ''),
    richBackup: data.richBackup ?? '',
    format,
    folderId: data.folderId ?? INBOX_FOLDER_ID,
    labels: data.labels ?? [],
    pinned: data.pinned ?? false,
  };
  assertFits(fields.content, fields.contentText, fields.richBackup);
  return fields;
}

/** Stops a save that would overwrite a newer copy of the note, or one that no longer fits. */
export function checkNoteCanChange(current: NoteRecord, expectedRevision: number, data: Partial<NoteFields> = {}) {
  if (current.revision !== expectedRevision) {
    throw new NoteConflictError(current.id, expectedRevision, current.revision);
  }
  if (current.revision >= MAX_NOTE_REVISION) throw new Error('This note has reached its safe revision limit.');
  assertFits(
    data.content ?? current.content,
    data.contentText ?? current.contentText,
    data.richBackup ?? current.richBackup,
  );
}

function cleanFolderName(name: unknown): string {
  assertText(name, 'Folder name');
  const clean = truncateToUtf8Bytes(name.trim(), MAX_FOLDER_NAME_LENGTH).trim();
  if (!clean) throw new Error('Give the folder a name.');
  return clean;
}

export function checkNewFolder(name: string, color: string | undefined, folders: readonly FolderRecord[]) {
  const cleanName = cleanFolderName(name);
  if (color !== undefined && !isFolderColor(color)) throw new Error('Choose a valid folder color.');
  const highestOrder = folders.reduce((highest, folder) => Math.max(highest, folder.order), -1);
  return {
    name: cleanName,
    color: color ?? NEW_FOLDER_COLORS[folders.length % NEW_FOLDER_COLORS.length],
    order: Math.min(MAX_FOLDER_ORDER, highestOrder + 1),
  };
}

export function checkFolderPatch(patch: UpdateFolderPatch): UpdateFolderPatch {
  const data: UpdateFolderPatch = {};
  if (patch.name !== undefined) data.name = cleanFolderName(patch.name);
  if (patch.color !== undefined) {
    if (!isFolderColor(patch.color)) throw new Error('Choose a valid folder color.');
    data.color = patch.color;
  }
  if (patch.order !== undefined) {
    if (!isFolderOrder(patch.order)) throw new Error('Folder order must be a whole number from 0 to 10000.');
    data.order = patch.order;
  }
  return data;
}

export function checkSettingsPatch(patch: UpdateSettingsPatch): UpdateSettingsPatch {
  const data: UpdateSettingsPatch = {};
  if (patch.theme !== undefined) {
    if (patch.theme !== 'system' && patch.theme !== 'light' && patch.theme !== 'dark') {
      throw new Error('Choose system, light, or dark theme.');
    }
    data.theme = patch.theme;
  }
  if (patch.smartFormatting !== undefined) {
    if (typeof patch.smartFormatting !== 'boolean') throw new Error('Smart formatting must be true or false.');
    data.smartFormatting = patch.smartFormatting;
  }
  return data;
}
