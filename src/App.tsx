import { ArrowCounterClockwise } from '@phosphor-icons/react/ArrowCounterClockwise';
import { ArrowLeft } from '@phosphor-icons/react/ArrowLeft';
import { CaretDown } from '@phosphor-icons/react/CaretDown';
import { Check } from '@phosphor-icons/react/Check';
import { CloudArrowUp } from '@phosphor-icons/react/CloudArrowUp';
import { CloudCheck } from '@phosphor-icons/react/CloudCheck';
import { CloudSlash } from '@phosphor-icons/react/CloudSlash';
import { Copy } from '@phosphor-icons/react/Copy';
import { PencilSimple } from '@phosphor-icons/react/PencilSimple';
import { DotsThree } from '@phosphor-icons/react/DotsThree';
import { DownloadSimple } from '@phosphor-icons/react/DownloadSimple';
import { Folder } from '@phosphor-icons/react/Folder';
import { FunnelSimple } from '@phosphor-icons/react/FunnelSimple';
import { Lightning } from '@phosphor-icons/react/Lightning';
import { ListBullets } from '@phosphor-icons/react/ListBullets';
import { MagnifyingGlass } from '@phosphor-icons/react/MagnifyingGlass';
import { Monitor } from '@phosphor-icons/react/Monitor';
import { Moon } from '@phosphor-icons/react/Moon';
import { NotePencil } from '@phosphor-icons/react/NotePencil';
import { Notepad } from '@phosphor-icons/react/Notepad';
import { Plus } from '@phosphor-icons/react/Plus';
import { PushPin } from '@phosphor-icons/react/PushPin';
import { Question } from '@phosphor-icons/react/Question';
import { SidebarSimple } from '@phosphor-icons/react/SidebarSimple';
import { SignIn } from '@phosphor-icons/react/SignIn';
import { SignOut } from '@phosphor-icons/react/SignOut';
import { Sun } from '@phosphor-icons/react/Sun';
import { Tag } from '@phosphor-icons/react/Tag';
import { Trash } from '@phosphor-icons/react/Trash';
import { Tray } from '@phosphor-icons/react/Tray';
import { UploadSimple } from '@phosphor-icons/react/UploadSimple';
import { WarningCircle } from '@phosphor-icons/react/WarningCircle';
import { X } from '@phosphor-icons/react/X';
import type { User } from 'firebase/auth';
import {
  type ChangeEvent,
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { richContentToClipboardText, richContentToContentText } from './editorContent';
import { MAX_LABEL_LENGTH, MAX_NOTE_TITLE_LENGTH, truncateToUtf8Bytes } from './notesCore';
import { ErrorBoundary } from './ErrorBoundary';
import type { EditorChange } from './RichTextEditor';
import { makeBackup } from './localNotes';
import type { FolderRecord, NoteRecord, NotesSettings, NotesStorageApi, ThemePreference } from './types';
import { useLocalNotes } from './useLocalNotes';
import { useNotesSync } from './useNotesSync';

const RichTextEditor = lazy(async () => {
  const module = await import('./RichTextEditor');
  return { default: module.RichTextEditor };
});

type ViewKey = 'inbox' | 'all' | 'pinned' | 'trash' | `folder:${string}` | `label:${string}`;
type MobilePane = 'notes' | 'editor';
type NoteSort = 'recent' | 'oldest' | 'title';
type FormatFilter = 'all' | 'rich' | 'plain';

interface PendingSave {
  expectedRevision: number;
  patch: Partial<NoteRecord>;
}

interface SaveConflict {
  currentRevision?: number;
  message: string;
  noteId: string;
}

interface ToastState {
  actionLabel?: string;
  message: string;
  onAction?: () => void;
}

const DEFAULT_SETTINGS: NotesSettings = {
  theme: 'system',
  smartFormatting: true,
  updatedAt: '',
};

const FOLDER_COLORS = ['clay', 'moss', 'gold', 'blue', 'plum', 'stone'];
const WORKSPACE_LAYOUT_KEY = 'notes.workspace.layout';
const KEEP_HERE_KEY = 'notes.keep-in-browser';
const HELP_HREF = `${import.meta.env.BASE_URL}documentation/`;

function readKeepHere(): boolean {
  try {
    return window.localStorage.getItem(KEEP_HERE_KEY) === 'yes';
  } catch {
    return false;
  }
}

function writeKeepHere() {
  try {
    window.localStorage.setItem(KEEP_HERE_KEY, 'yes');
  } catch {
    // Without storage the start page simply shows again next time.
  }
}

/** True when this browser has signed in before, so it is worth waiting for the account's notes. */
function hasSavedSession(): boolean {
  try {
    return Object.keys(window.localStorage).some((key) => key.startsWith('firebase:authUser:'));
  } catch {
    return false;
  }
}

function readPanelsHidden(): boolean {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_LAYOUT_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as {
      panelsHidden?: boolean;
      listCollapsed?: boolean;
      sidebarCollapsed?: boolean;
    };
    if (typeof parsed.panelsHidden === 'boolean') return parsed.panelsHidden;
    return parsed.listCollapsed === true && parsed.sidebarCollapsed === true;
  } catch {
    return false;
  }
}

function writePanelsHidden(panelsHidden: boolean) {
  try {
    window.localStorage.setItem(WORKSPACE_LAYOUT_KEY, JSON.stringify({ panelsHidden }));
  } catch {
    // Private mode or a full quota should not block writing.
  }
}

function displayDate(value: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return 'Just now';

  const date = new Date(timestamp);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  const sameDate = (left: Date, right: Date) => (
    left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
  );

  if (sameDate(date, today)) {
    return `Today, ${new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(date)}`;
  }

  if (sameDate(date, yesterday)) {
    return `Yesterday, ${new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(date)}`;
  }

  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  }).format(date);
}

/** The first line is usually the note's name, so the preview starts after it. */
function cleanPreview(value: string, title: string) {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return 'Empty note';
  const name = title.replace(/…$/, '').trim();
  const rest = name && text.startsWith(name) ? text.slice(name.length).trim() : text;
  return rest || 'No other text';
}

const readableTextCache = new Map<string, string>();

function noteReadableText(note: Pick<NoteRecord, 'format' | 'content' | 'contentText'>): string {
  if (note.format !== 'rich' || !/"type"\s*:\s*"image"/.test(note.content)) {
    return note.contentText;
  }
  const cached = readableTextCache.get(note.content);
  if (cached !== undefined) return cached;
  const text = richContentToContentText(note.content);
  if (readableTextCache.size > 40) readableTextCache.clear();
  readableTextCache.set(note.content, text);
  return text;
}

function noteTitleFromText(value: string) {
  const firstMeaningfulLine = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^```/.test(line) && !/^(?:---+|___+|\*\*\*+)$/.test(line))
    .map((line) => line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^[-*+]\s+\[[ xX]\]\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .trim())
    .find(Boolean);
  if (!firstMeaningfulLine) return 'Untitled note';
  return firstMeaningfulLine.length > 72
    ? `${firstMeaningfulLine.slice(0, 69).trim()}…`
    : firstMeaningfulLine;
}

function shortcutHint(keys: string) {
  const apple = typeof navigator !== 'undefined'
    && /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`);
  if (apple) return keys;
  return keys.replaceAll('⌘⇧', 'Ctrl+Shift+').replaceAll('⌘', 'Ctrl+');
}

function labelColor(label: string) {
  const palette = ['clay', 'moss', 'sand', 'blue', 'plum', 'stone'];
  const hash = Array.from(label).reduce((total, character) => total + character.charCodeAt(0), 0);
  return palette[hash % palette.length];
}

function initials(user: User | null) {
  const source = user?.displayName?.trim() || user?.email?.split('@')[0] || '?';
  const parts = source.split(/\s+/).filter(Boolean);
  return parts.length > 1
    ? `${parts[0][0]}${parts.at(-1)?.[0]}`.toUpperCase()
    : source.slice(0, 2).toUpperCase();
}

function viewTitle(view: ViewKey, folders: FolderRecord[]) {
  if (view === 'inbox') return 'Inbox';
  if (view === 'all') return 'All notes';
  if (view === 'pinned') return 'Pinned';
  if (view === 'trash') return 'Trash';
  if (view.startsWith('folder:')) {
    return folders.find((folder) => folder.id === view.slice(7))?.name || 'Folder';
  }
  return view.slice(6);
}

function saveLabel(status: string, place: 'browser' | 'tab' | 'account', lastSyncedAt?: string) {
  if (status === 'syncing') return 'Saving…';
  if (status === 'error') return 'Not saved';
  if (place === 'browser') return 'Saved in this browser';
  if (place === 'tab') return 'Kept until you close this tab';
  if (status === 'offline') return 'Offline';
  if (!lastSyncedAt) return 'Synced';
  const elapsed = Date.now() - Date.parse(lastSyncedAt);
  if (!Number.isFinite(elapsed) || elapsed < 60_000) return 'Synced just now';
  const minutes = Math.max(1, Math.round(elapsed / 60_000));
  return minutes < 60 ? `Synced ${minutes}m ago` : 'Synced';
}

function errorCode(error: unknown) {
  return typeof error === 'object' && error && 'code' in error
    ? String(error.code).toLowerCase()
    : '';
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message
    ? error.message
    : 'This edit could not be saved.';
}

function isConflictError(error: unknown) {
  return errorCode(error).includes('conflict');
}

function isTransientSaveError(error: unknown) {
  if (!navigator.onLine) return true;
  const code = errorCode(error);
  return [
    'aborted',
    'deadline-exceeded',
    'internal',
    'network-request-failed',
    'resource-exhausted',
    'unavailable',
  ].some((candidate) => code.includes(candidate));
}

// The software keyboard shrinks the visual viewport but not the layout
// viewport, so a fixed editor stays under the keys. Return how many pixels
// are covered (0 when the keyboard is closed) so the writing surface can sit
// above it.
function useKeyboardCovered() {
  const [covered, setCovered] = useState(0);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const hidden = window.innerHeight - viewport.height - viewport.offsetTop;
      const next = hidden > 90 ? Math.round(hidden) : 0;
      setCovered(current => (current === next ? current : next));
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);

  return covered;
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function patchMatches(note: NoteRecord, patch: Partial<NoteRecord>) {
  return Object.entries(patch).every(([key, value]) => {
    const cloudValue = note[key as keyof NoteRecord];
    if (Array.isArray(value) && Array.isArray(cloudValue)) {
      return value.length === cloudValue.length
        && value.every((item, index) => item === cloudValue[index]);
    }
    return cloudValue === value;
  });
}

function SyncIcon({ status, inAccount }: { status: string; inAccount: boolean }) {
  if (status === 'error') return <WarningCircle aria-hidden="true" />;
  if (!inAccount) return <Check aria-hidden="true" />;
  if (status === 'syncing') return <CloudArrowUp aria-hidden="true" />;
  if (status === 'offline') return <CloudSlash aria-hidden="true" />;
  return <CloudCheck aria-hidden="true" />;
}

function ThemeIcon({ theme }: { theme: ThemePreference }) {
  if (theme === 'dark') return <Moon aria-hidden="true" />;
  if (theme === 'light') return <Sun aria-hidden="true" />;
  return <Monitor aria-hidden="true" />;
}

interface NavButtonProps {
  active: boolean;
  count?: number;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}

function NavButton({ active, count, icon, label, onClick }: NavButtonProps) {
  return (
    <button
      className={`nav-button ${active ? 'is-active' : ''}`}
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      <span className="nav-button-icon">{icon}</span>
      <span className="nav-button-label">{label}</span>
      {typeof count === 'number' && <span className="nav-button-count">{count}</span>}
    </button>
  );
}

const SWIPE_START_DISTANCE = 8;
const SWIPE_COMMIT_DISTANCE = 72;
const SWIPE_MAX_DISTANCE = 104;

interface SwipeGesture {
  axis: 'pending' | 'horizontal' | 'vertical';
  pointerId: number;
  startX: number;
  startY: number;
}

interface SwipeableNoteRowProps {
  canSwipeToTrash: boolean;
  folderName: string;
  note: NoteRecord;
  onCopy: () => void;
  onRename: () => void;
  onNavigate: (direction: -1 | 1) => void;
  onRestore: () => Promise<void>;
  onSelect: () => void;
  onTrash: () => Promise<void>;
  selected: boolean;
}

function SwipeableNoteRow({
  canSwipeToTrash,
  folderName,
  note,
  onCopy,
  onRename,
  onNavigate,
  onRestore,
  onSelect,
  onTrash,
  selected,
}: SwipeableNoteRowProps) {
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [gestureActive, setGestureActive] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const gestureRef = useRef<SwipeGesture | undefined>(undefined);
  const swipeOffsetRef = useRef(0);
  const suppressNextClickRef = useRef(false);

  const updateSwipeOffset = (nextOffset: number) => {
    swipeOffsetRef.current = nextOffset;
    setSwipeOffset(nextOffset);
  };

  const suppressSyntheticClick = () => {
    suppressNextClickRef.current = true;
    window.setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 0);
  };

  const moveToTrash = async () => {
    if (!canSwipeToTrash || actionPending) return;
    setActionPending(true);
    try {
      await onTrash();
    } finally {
      updateSwipeOffset(0);
      setActionPending(false);
    }
  };

  const restore = async () => {
    if (actionPending) return;
    setActionPending(true);
    try {
      await onRestore();
    } finally {
      setActionPending(false);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!canSwipeToTrash
      || actionPending
      || event.pointerType === 'mouse'
      || event.button !== 0) return;
    gestureRef.current = {
      axis: 'pending',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    swipeOffsetRef.current = 0;
    suppressNextClickRef.current = false;
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;

    const deltaX = event.clientX - gesture.startX;
    const deltaY = event.clientY - gesture.startY;
    const horizontalDistance = Math.abs(deltaX);
    const verticalDistance = Math.abs(deltaY);

    if (gesture.axis === 'pending') {
      if (Math.max(horizontalDistance, verticalDistance) < SWIPE_START_DISTANCE) return;
      if (deltaX >= 0 || verticalDistance >= horizontalDistance) {
        gesture.axis = 'vertical';
        return;
      }
      if (-deltaX <= verticalDistance * 1.25) return;
      gesture.axis = 'horizontal';
      setGestureActive(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // The pointer may already have been cancelled by the browser's scroll gesture.
      }
    }

    if (gesture.axis !== 'horizontal') return;
    event.preventDefault();
    updateSwipeOffset(Math.max(-SWIPE_MAX_DISTANCE, Math.min(0, deltaX)));
  };

  const finishPointerGesture = (
    event: ReactPointerEvent<HTMLDivElement>,
    cancelled = false,
  ) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = undefined;

    if (typeof event.currentTarget.hasPointerCapture === 'function'
      && event.currentTarget.hasPointerCapture(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Pointer capture can disappear between pointerup and lostpointercapture.
      }
    }

    const wasHorizontal = gesture.axis === 'horizontal';
    const shouldTrash = !cancelled
      && wasHorizontal
      && swipeOffsetRef.current <= -SWIPE_COMMIT_DISTANCE;
    setGestureActive(false);

    if (wasHorizontal) suppressSyntheticClick();
    if (shouldTrash) {
      updateSwipeOffset(-SWIPE_MAX_DISTANCE);
      void moveToTrash();
    } else {
      updateSwipeOffset(0);
    }
  };

  const readable = noteReadableText(note);
  const title = note.title || noteTitleFromText(readable);
  const busy = actionPending;

  return (
    <article
      role="listitem"
      className={`note-row ${selected ? 'is-selected' : ''} ${gestureActive ? 'is-gesture-active' : ''}`}
      aria-busy={busy || undefined}
      data-note-id={note.id}
    >
      {canSwipeToTrash && (
        <div className="note-row-swipe-action" aria-hidden="true">
          <Trash />
          <span>Trash</span>
        </div>
      )}
      <div
        className="note-row-foreground"
        style={{ transform: `translate3d(${swipeOffset}px, 0, 0)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishPointerGesture}
        onPointerCancel={(event) => finishPointerGesture(event, true)}
        onLostPointerCapture={(event) => finishPointerGesture(event, true)}
      >
        <button
          className="note-row-select"
          type="button"
          onClick={(event) => {
            if (suppressNextClickRef.current) {
              event.preventDefault();
              event.stopPropagation();
              suppressNextClickRef.current = false;
              return;
            }
            onSelect();
          }}
          onDoubleClick={() => { if (!note.deleted) onRename(); }}
          aria-current={selected ? 'true' : undefined}
          onKeyDown={(event) => {
            if (event.key === 'F2' && !note.deleted) {
              event.preventDefault();
              onRename();
              return;
            }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            onNavigate(event.key === 'ArrowDown' ? 1 : -1);
          }}
        >
          <span className="note-row-top">
            <strong>{title}</strong>
            {note.pinned && <PushPin weight="fill" aria-label="Pinned" />}
          </span>
          <span className="note-preview">{cleanPreview(readable, title)}</span>
          <span className="note-row-footer">
            <time>{displayDate(note.updatedAt)}</time>
            {folderName !== 'Inbox' && <span className="note-row-folder">{folderName}</span>}
            {note.labels.length > 0 && (
              <span className="note-row-labels" aria-label={`Labels: ${note.labels.join(', ')}`}>
                {note.labels.slice(0, 2).map((label) => (
                  <span key={label} className={`tone-${labelColor(label)}`}>{label}</span>
                ))}
                {note.labels.length > 2 && <span>+{note.labels.length - 2}</span>}
              </span>
            )}
          </span>
        </button>

        <div className="note-row-actions">
          {note.deleted === true ? (
            <>
              <button
                className="note-row-action"
                type="button"
                title="Restore note"
                aria-label={`Restore ${title}`}
                disabled={busy}
                onClick={() => void restore()}
              ><ArrowCounterClockwise aria-hidden="true" /></button>
              <button
                className="note-row-action"
                type="button"
                title="Copy note"
                aria-label={`Copy ${title}`}
                disabled={busy}
                onClick={onCopy}
              ><Copy aria-hidden="true" /></button>
            </>
          ) : (
            <>
              <button
                className="note-row-action"
                type="button"
                title="Rename note (F2)"
                aria-label={`Rename ${title}`}
                disabled={busy}
                onClick={onRename}
              ><PencilSimple aria-hidden="true" /></button>
              <button
                className="note-row-action is-danger"
                type="button"
                title="Move to Trash"
                aria-label={`Move ${title} to Trash`}
                disabled={busy}
                onClick={() => void moveToTrash()}
              ><Trash aria-hidden="true" /></button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

interface ModalShellProps {
  children: ReactNode;
  label: string;
  onClose: () => void;
}

function ModalShell({ children, label, onClose }: ModalShellProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const layer = layerRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    // The layer sits next to the app, so everything else on the page can be switched off and on again
    // without touching the panels that turn themselves off when they are hidden.
    const background = Array.from(document.body.children)
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== layer && !element.inert);
    background.forEach((element) => { element.inert = true; });

    // Callers often pass a fresh onClose each render. Re-running this effect
    // would steal focus from the field on every keystroke.
    const focusTimer = window.setTimeout(() => {
      const preferred = layer?.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
      const first = layer?.querySelector<HTMLElement>('button, input, textarea, select, [tabindex]:not([tabindex="-1"])');
      (preferred ?? first)?.focus();
    }, 0);

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
      if (event.key !== 'Tab' || !layer) return;
      const focusable = Array.from(layer.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
      )).filter((element) => !element.hidden && element.getClientRects().length > 0);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable.at(-1) ?? first;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      background.forEach((element) => { element.inert = false; });
      previousFocus?.focus();
    };
  }, []);

  return createPortal(
    <div ref={layerRef} className="modal-layer" role="presentation" onMouseDown={(event) => {
      if (event.currentTarget === event.target) onClose();
    }}>
      <section className="modal-sheet" role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </section>
    </div>,
    document.body,
  );
}

function StartScreen({
  error,
  onSignIn,
  onStart,
}: {
  error?: string;
  onSignIn: () => Promise<void>;
  onStart: () => void;
}) {
  const [working, setWorking] = useState(false);

  const signIn = async () => {
    setWorking(true);
    try {
      await onSignIn();
    } finally {
      setWorking(false);
    }
  };

  return (
    <main className="start-page">
      <section className="start-panel" aria-labelledby="start-title">
        <img src={`${import.meta.env.BASE_URL}icon-maskable-512.png`} alt="" width="64" height="64" />
        <h1 id="start-title">Notes</h1>
        <p>Write notes, lists and tables, sort them into folders, and search all of them.</p>
        <button className="primary-button start-button" type="button" onClick={onStart}>Start writing</button>
        <p className="start-small">No account needed. Notes are saved in this browser, and you can download a copy any time.</p>
        <div className="start-owner">
          <p className="start-small">Syncing between devices is only set up for the site owner.</p>
          <button type="button" onClick={() => void signIn()} disabled={working}>{working ? 'Opening Google…' : 'Owner sign-in'}</button>
          <a href={HELP_HREF}>Help</a>
        </div>
        {error && <p className="start-error" role="alert">{error}</p>}
      </section>
    </main>
  );
}

export function App() {
  const account = useNotesSync();
  const [keepHere, setKeepHere] = useState(readKeepHere);
  const accountUser = account.authStatus === 'signed-in' ? account.user : null;
  const inAccount = accountUser !== null;
  const local = useLocalNotes(keepHere && !inAccount);
  const sync: NotesStorageApi = inAccount ? account : local;
  const workspaceKey = accountUser?.uid ?? (keepHere ? 'this-browser' : undefined);
  const [firstNoteWanted, setFirstNoteWanted] = useState(false);
  const settings = sync.settings ?? DEFAULT_SETTINGS;
  const isMobileLayout = useMediaQuery('(max-width: 820px)');
  const keyboardCover = useKeyboardCovered();
  const [view, setView] = useState<ViewKey>('inbox');
  const [activeNoteId, setActiveNoteId] = useState<string>();
  const [search, setSearch] = useState('');
  const [noteSort, setNoteSort] = useState<NoteSort>('recent');
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [listOptionsOpen, setListOptionsOpen] = useState(false);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [quickText, setQuickText] = useState('');
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState(FOLDER_COLORS[0]);
  const [editFolderId, setEditFolderId] = useState<string>();
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [labelDraft, setLabelDraft] = useState('');
  const [profileOpen, setProfileOpen] = useState(false);
  const [noteDetailsOpen, setNoteDetailsOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<MobilePane>('notes');
  const [panelsHidden, setPanelsHidden] = useState(readPanelsHidden);
  const [renameNoteId, setRenameNoteId] = useState<string>();
  const [renameDraft, setRenameDraft] = useState('');
  const desktopPanelsHidden = panelsHidden && !isMobileLayout;
  const [toast, setToast] = useState<ToastState>();
  const [conflictReviewOpen, setConflictReviewOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, Partial<NoteRecord>>>({});
  const [saveRevision, setSaveRevision] = useState(0);
  const [localSaveError, setLocalSaveError] = useState<string>();
  const [saveConflicts, setSaveConflicts] = useState<Record<string, SaveConflict>>({});
  const saveConflict = Object.values(saveConflicts)[0];
  const searchRef = useRef<HTMLInputElement>(null);
  const quickRef = useRef<HTMLTextAreaElement>(null);
  const editorPanelRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const profileWrapRef = useRef<HTMLDivElement>(null);
  const folderPickerRef = useRef<HTMLDivElement>(null);
  const labelPickerRef = useRef<HTMLDivElement>(null);
  const listOptionsRef = useRef<HTMLDivElement>(null);
  const noteDetailsRef = useRef<HTMLDivElement>(null);
  const saveTimers = useRef(new Map<string, number>());
  const pendingPatches = useRef(new Map<string, PendingSave>());
  const inFlightNotes = useRef(new Map<string, PendingSave>());
  const inFlightPromises = useRef(new Map<string, Promise<void>>());
  const saveErrors = useRef(new Map<string, string>());
  const acknowledgedRevisions = useRef(new Map<string, number>());
  const retryCounts = useRef(new Map<string, number>());
  const cloudNotesRef = useRef<NoteRecord[]>([]);
  const workspaceUidRef = useRef<string | undefined>(undefined);
  const workspaceGenerationRef = useRef(0);
  const newNoteFocusIdRef = useRef<string | undefined>(undefined);
  const newNoteFocusTimerRef = useRef<number | undefined>(undefined);
  const autoTitleNoteIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (workspaceUidRef.current === workspaceKey) return;

    // App-owned drafts and capture text are deliberately in memory only. Clear
    // them at every authentication boundary so one account can never inherit
    // another account's unfinished writing or filters in the same tab.
    saveTimers.current.forEach((timer) => window.clearTimeout(timer));
    saveTimers.current.clear();
    pendingPatches.current.clear();
    inFlightNotes.current.clear();
    inFlightPromises.current.clear();
    saveErrors.current.clear();
    acknowledgedRevisions.current.clear();
    retryCounts.current.clear();
    workspaceGenerationRef.current += 1;
    setNoteDrafts({});
    setSaveConflicts({});
    setLocalSaveError(undefined);
    setSearch('');
    setQuickText('');
    setQuickCaptureOpen(false);
    setNewFolderOpen(false);
    setNewFolderName('');
    setNewFolderColor(FOLDER_COLORS[0]);
    setEditFolderId(undefined);
    setEmptyTrashOpen(false);
    setFolderMenuOpen(false);
    setLabelsOpen(false);
    setLabelDraft('');
    setProfileOpen(false);
    setNoteDetailsOpen(false);
    setListOptionsOpen(false);
    setConflictReviewOpen(false);
    setCreating(false);
    setToast(undefined);
    setActiveNoteId(undefined);
    setView('inbox');
    setNoteSort('recent');
    setFormatFilter('all');
    setMobileNavOpen(false);
    setMobilePane('notes');
    setRenameNoteId(undefined);
    setRenameDraft('');
    if (newNoteFocusTimerRef.current) window.clearTimeout(newNoteFocusTimerRef.current);
    newNoteFocusTimerRef.current = undefined;
    newNoteFocusIdRef.current = undefined;
    autoTitleNoteIdRef.current = undefined;
    workspaceUidRef.current = workspaceKey;
  }, [workspaceKey]);

  const cloudNotes = sync.notes ?? [];
  cloudNotesRef.current = cloudNotes;
  const allNotes = useMemo(() => cloudNotes.map((note) => ({
    ...note,
    ...noteDrafts[note.id],
  })), [cloudNotes, noteDrafts]);
  const conflictNote = saveConflict
    ? allNotes.find((note) => note.id === saveConflict.noteId)
    : undefined;
  // Every view except Trash works from live notes only, so a trashed note can
  // never resurface in Inbox, a folder, a label, search, or a count.
  const notes = useMemo(() => allNotes.filter((note) => note.deleted !== true), [allNotes]);
  const trashedNotes = useMemo(() => allNotes.filter((note) => note.deleted === true), [allNotes]);
  const folders = sync.folders ?? [];
  const activeNote = allNotes.find((note) => note.id === activeNoteId);
  const activeNoteTrashed = activeNote?.deleted === true;

  const labels = useMemo(() => {
    const counts = new Map<string, number>();
    notes.forEach((note) => note.labels.forEach((label) => {
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }));
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [notes]);

  const visibleNotes = useMemo(() => {
    const searchTerms = search
      .trim()
      .toLocaleLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const inTrashView = view === 'trash';
    return (inTrashView ? trashedNotes : notes)
      .filter((note) => {
        if (formatFilter !== 'all' && note.format !== formatFilter) return false;
        if (searchTerms.length > 0) {
          const folderName = folders.find((folder) => folder.id === note.folderId)?.name ?? '';
          const searchableText = [note.title, noteReadableText(note), folderName, ...note.labels]
            .join('\n')
            .toLocaleLowerCase();
          return searchTerms.every((term) => searchableText.includes(term));
        }
        if (inTrashView) return true;
        if (view === 'inbox') return note.folderId === 'inbox';
        if (view === 'pinned') return note.pinned;
        if (view.startsWith('folder:')) return note.folderId === view.slice(7);
        if (view.startsWith('label:')) return note.labels.includes(view.slice(6));
        return true;
      })
      .sort((left, right) => {
        if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
        if (noteSort === 'oldest') return Date.parse(left.updatedAt) - Date.parse(right.updatedAt);
        if (noteSort === 'title') return (left.title || noteTitleFromText(noteReadableText(left))).localeCompare(
          right.title || noteTitleFromText(noteReadableText(right)), undefined, { sensitivity: 'base', numeric: true },
        );
        return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
      });
  }, [folders, formatFilter, noteSort, notes, search, trashedNotes, view]);

  const visiblePinnedNotes = useMemo(
    () => visibleNotes.filter((note) => note.pinned && note.deleted !== true),
    [visibleNotes],
  );
  const visibleRegularNotes = useMemo(
    () => visibleNotes.filter((note) => !note.pinned || note.deleted === true),
    [visibleNotes],
  );
  const showPinnedSection = view !== 'trash' && visiblePinnedNotes.length > 0;

  const counts = useMemo(() => ({
    inbox: notes.filter((note) => note.folderId === 'inbox').length,
    pinned: notes.filter((note) => note.pinned).length,
    trash: trashedNotes.length,
  }), [notes, trashedNotes]);

  useEffect(() => {
    if (!sync.notesReady || isMobileLayout) return;
    // Firestore creation resolves before its snapshot necessarily reaches this
    // render. Keep the just-created id selected during that short listener gap.
    if (activeNoteId && newNoteFocusIdRef.current === activeNoteId) return;
    const activeIsVisible = activeNoteId
      ? visibleNotes.some((note) => note.id === activeNoteId)
      : false;
    if (activeIsVisible) return;
    setActiveNoteId(visibleNotes[0]?.id);
  }, [activeNoteId, isMobileLayout, sync.notesReady, visibleNotes]);

  useEffect(() => {
    if (!activeNote || newNoteFocusIdRef.current !== activeNote.id) return;
    if (newNoteFocusTimerRef.current) window.clearTimeout(newNoteFocusTimerRef.current);
    newNoteFocusTimerRef.current = undefined;
    newNoteFocusIdRef.current = undefined;
    let cancelled = false;
    let attempts = 0;
    let timer: number | undefined;
    const focusWhenReady = () => {
      if (cancelled) return;
      const surface = editorPanelRef.current
        ?.querySelector<HTMLElement>('.rich-text-editor__prose, .rich-text-editor__surface--plain textarea');
      if (surface) {
        surface.focus();
        return;
      }
      attempts += 1;
      if (attempts < 50) timer = window.setTimeout(focusWhenReady, 40);
    };
    timer = window.setTimeout(focusWhenReady, 0);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [activeNote?.id]);

  useEffect(() => {
    if (!saveConflict) setConflictReviewOpen(false);
  }, [saveConflict]);

  useEffect(() => {
    if (!firstNoteWanted || !sync.notesReady) return;
    setFirstNoteWanted(false);
    if (allNotes.length === 0) void createNewNote();
  });

  const showToast = useCallback((message: string, action?: Omit<ToastState, 'message'>) => {
    const next: ToastState = { message, ...action };
    setToast(next);
    // An undoable toast lingers so the action is actually reachable on a phone.
    const lifetime = action?.onAction ? 6000 : 2200;
    window.setTimeout(
      () => setToast((current) => (current === next ? undefined : current)),
      lifetime,
    );
  }, []);

  const clearPendingCreatedNote = useCallback(() => {
    if (newNoteFocusTimerRef.current) window.clearTimeout(newNoteFocusTimerRef.current);
    newNoteFocusTimerRef.current = undefined;
    newNoteFocusIdRef.current = undefined;
  }, []);

  const waitForCreatedNote = useCallback((noteId: string) => {
    clearPendingCreatedNote();
    newNoteFocusIdRef.current = noteId;
    const generation = workspaceGenerationRef.current;
    newNoteFocusTimerRef.current = window.setTimeout(() => {
      if (
        workspaceGenerationRef.current !== generation
        || newNoteFocusIdRef.current !== noteId
      ) return;
      clearPendingCreatedNote();
      setActiveNoteId((current) => (current === noteId ? undefined : current));
      setMobilePane('notes');
      showToast('That note hasn’t saved yet. Check your connection and try again.');
    }, 10_000);
  }, [clearPendingCreatedNote, showToast]);

  const touchSaveState = useCallback(() => {
    setSaveRevision((revision) => revision + 1);
  }, []);

  const setNoteSaveError = useCallback((noteId: string, message?: string) => {
    if (message) saveErrors.current.set(noteId, message);
    else saveErrors.current.delete(noteId);
    setLocalSaveError(saveErrors.current.values().next().value);
  }, []);

  const flushNoteRef = useRef<(noteId: string) => Promise<void>>(async () => undefined);

  const scheduleFlush = useCallback((noteId: string, delay: number) => {
    const currentTimer = saveTimers.current.get(noteId);
    if (currentTimer) window.clearTimeout(currentTimer);
    const generation = workspaceGenerationRef.current;
    saveTimers.current.set(noteId, window.setTimeout(() => {
      if (workspaceGenerationRef.current !== generation) return;
      saveTimers.current.delete(noteId);
      touchSaveState();
      void flushNoteRef.current(noteId);
    }, delay));
    touchSaveState();
  }, [touchSaveState]);

  const flushNote = useCallback(async (noteId: string) => {
    const timer = saveTimers.current.get(noteId);
    if (timer) window.clearTimeout(timer);
    saveTimers.current.delete(noteId);
    touchSaveState();

    const existingWrite = inFlightPromises.current.get(noteId);
    if (existingWrite) {
      await existingWrite;
      return;
    }

    const pending = pendingPatches.current.get(noteId);
    if (!pending || Object.keys(pending.patch).length === 0) return;
    pendingPatches.current.delete(noteId);
    inFlightNotes.current.set(noteId, pending);
    touchSaveState();
    const generation = workspaceGenerationRef.current;

    const operation = (async () => {
      let shouldContinue = true;
      let retryDelay = 250;
      try {
        await sync.updateNote(noteId, pending.patch, pending.expectedRevision);
        if (workspaceGenerationRef.current !== generation) return;
        retryCounts.current.delete(noteId);
        acknowledgedRevisions.current.set(
          noteId,
          Math.max(
            acknowledgedRevisions.current.get(noteId) ?? 0,
            pending.expectedRevision + 1,
          ),
        );
        setNoteSaveError(noteId);
        setSaveConflicts((current) => {
          if (!current[noteId]) return current;
          const next = { ...current };
          delete next[noteId];
          return next;
        });

        const newer = pendingPatches.current.get(noteId);
        if (newer && newer.expectedRevision <= pending.expectedRevision) {
          pendingPatches.current.set(noteId, {
            ...newer,
            expectedRevision: pending.expectedRevision + 1,
          });
        }
      } catch (saveError) {
        if (workspaceGenerationRef.current !== generation) return;
        const newer = pendingPatches.current.get(noteId);
        pendingPatches.current.set(noteId, {
          expectedRevision: pending.expectedRevision,
          patch: {
            ...pending.patch,
            ...newer?.patch,
          },
        });
        setNoteDrafts((current) => ({
          ...current,
          [noteId]: {
            ...pending.patch,
            ...current[noteId],
            ...newer?.patch,
          },
        }));

        if (isConflictError(saveError)) {
          const message = 'This note was also edited somewhere else. Choose which version to keep.';
          const currentRevision = typeof saveError === 'object'
            && saveError
            && 'currentRevision' in saveError
            && typeof saveError.currentRevision === 'number'
            ? saveError.currentRevision
            : undefined;
          setSaveConflicts((current) => ({
            ...current,
            [noteId]: { noteId, message, currentRevision },
          }));
          setNoteSaveError(noteId, message);
          shouldContinue = false;
        } else if (isTransientSaveError(saveError)) {
          const attempts = (retryCounts.current.get(noteId) ?? 0) + 1;
          retryCounts.current.set(noteId, attempts);
          retryDelay = Math.min(15_000, 900 * (2 ** Math.min(attempts - 1, 4)));
          shouldContinue = navigator.onLine;
        } else {
          setNoteSaveError(noteId, errorMessage(saveError));
          shouldContinue = false;
        }
      } finally {
        if (workspaceGenerationRef.current !== generation) return;
        inFlightNotes.current.delete(noteId);
        inFlightPromises.current.delete(noteId);
        touchSaveState();
        if (pendingPatches.current.has(noteId) && !saveTimers.current.has(noteId) && shouldContinue) {
          scheduleFlush(noteId, retryDelay);
        }
      }
    })();

    inFlightPromises.current.set(noteId, operation);
    await operation;
  }, [scheduleFlush, setNoteSaveError, sync.updateNote, touchSaveState]);

  flushNoteRef.current = flushNote;

  const flushNoteForAction = useCallback(async (noteId: string) => {
    // A write that was already in flight can leave a newer patch queued while
    // flushNote waits for it. Drain that follow-up patch before changing the
    // note's Trash state so the action can never discard a recent edit.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await flushNote(noteId);
      if (saveErrors.current.has(noteId)) {
        throw new Error('This note still has an unsaved edit.');
      }
      if (
        !pendingPatches.current.has(noteId)
        && !saveTimers.current.has(noteId)
        && !inFlightNotes.current.has(noteId)
        && !inFlightPromises.current.has(noteId)
      ) return;
    }
    throw new Error('This note is still saving.');
  }, [flushNote]);

  const flushAllNotes = useCallback(async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const noteIds = new Set([
        ...pendingPatches.current.keys(),
        ...saveTimers.current.keys(),
        ...inFlightPromises.current.keys(),
      ]);
      if (noteIds.size === 0) return;
      await Promise.all(Array.from(noteIds, (noteId) => flushNote(noteId)));
      if (pendingPatches.current.size === 0 && inFlightPromises.current.size === 0) return;
    }
  }, [flushNote]);

  const queueNotePatch = useCallback((noteId: string, patch: Partial<NoteRecord>) => {
    setNoteDrafts((current) => ({
      ...current,
      [noteId]: {
        ...current[noteId],
        ...patch,
      },
    }));
    const existing = pendingPatches.current.get(noteId);
    const inFlight = inFlightNotes.current.get(noteId);
    const cloudRevision = Math.max(
      cloudNotesRef.current.find((note) => note.id === noteId)?.revision ?? 0,
      acknowledgedRevisions.current.get(noteId) ?? 0,
    );
    pendingPatches.current.set(noteId, {
      expectedRevision: existing?.expectedRevision
        ?? (inFlight ? inFlight.expectedRevision + 1 : cloudRevision),
      patch: {
        ...existing?.patch,
        ...patch,
      },
    });
    retryCounts.current.delete(noteId);
    setNoteSaveError(noteId);
    setSaveConflicts((current) => {
      if (!current[noteId]) return current;
      const next = { ...current };
      delete next[noteId];
      return next;
    });
    scheduleFlush(noteId, 350);
  }, [scheduleFlush, setNoteSaveError]);

  useEffect(() => {
    setNoteDrafts((current) => {
      let changed = false;
      const next = { ...current };
      Object.entries(current).forEach(([noteId, patch]) => {
        const cloudNote = cloudNotes.find((note) => note.id === noteId);
        const acknowledgedRevision = acknowledgedRevisions.current.get(noteId);
        if (
          cloudNote
          && !pendingPatches.current.has(noteId)
          && !saveTimers.current.has(noteId)
          && !inFlightNotes.current.has(noteId)
          && (
            acknowledgedRevision !== undefined
              ? cloudNote.revision >= acknowledgedRevision
              : patchMatches(cloudNote, patch)
          )
        ) {
          delete next[noteId];
          acknowledgedRevisions.current.delete(noteId);
          changed = true;
        }
      });
      return changed ? next : current;
    });
  }, [cloudNotes, saveRevision]);

  useEffect(() => {
    const activeTitle = activeNote
      ? (activeNote.title || noteTitleFromText(noteReadableText(activeNote)))
      : '';
    document.title = activeTitle ? `${activeTitle} - Notes` : 'Notes';
  }, [activeNote]);

  useEffect(() => {
    writePanelsHidden(panelsHidden);
  }, [panelsHidden]);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    const updateThemeColor = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && colorScheme.matches);
      document.querySelector('meta[name="theme-color"]')
        ?.setAttribute('content', dark ? '#141415' : '#f4f4f5');
    };
    updateThemeColor();
    if (settings.theme === 'system') colorScheme.addEventListener('change', updateThemeColor);
    return () => colorScheme.removeEventListener('change', updateThemeColor);
  }, [settings.theme]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]')) return;
      const command = event.metaKey || event.ctrlKey;
      if (!isMobileLayout && command && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setPanelsHidden((hidden) => !hidden);
      }
      if (command && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        window.setTimeout(() => searchRef.current?.focus(), 0);
      }
      if (command && event.shiftKey && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        setQuickCaptureOpen(true);
      }
      if (command && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        void createNewNote();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  useEffect(() => {
    if (quickCaptureOpen) window.setTimeout(() => quickRef.current?.focus(), 40);
  }, [quickCaptureOpen]);

  useEffect(() => {
    const anyOpen = profileOpen
      || folderMenuOpen
      || labelsOpen
      || listOptionsOpen
      || noteDetailsOpen;
    if (!anyOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (profileOpen && !profileWrapRef.current?.contains(target)) setProfileOpen(false);
      if (folderMenuOpen && !folderPickerRef.current?.contains(target)) setFolderMenuOpen(false);
      if (labelsOpen && !labelPickerRef.current?.contains(target)) setLabelsOpen(false);
      if (listOptionsOpen && !listOptionsRef.current?.contains(target)) setListOptionsOpen(false);
      if (noteDetailsOpen && !noteDetailsRef.current?.contains(target)) setNoteDetailsOpen(false);
    };
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setProfileOpen(false);
        setFolderMenuOpen(false);
      setLabelsOpen(false);
      setListOptionsOpen(false);
      setNoteDetailsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onEscape);
    };
  }, [folderMenuOpen, labelsOpen, listOptionsOpen, noteDetailsOpen, profileOpen]);

  useEffect(() => {
    if (!isMobileLayout || !mobileNavOpen) return;
    const drawer = sidebarRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : mobileMenuButtonRef.current;
    window.setTimeout(() => {
      drawer?.querySelector<HTMLElement>('.mobile-close-button')?.focus();
    }, 0);

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileNavOpen(false);
        return;
      }
      if (event.key !== 'Tab' || !drawer) return;
      const focusable = Array.from(drawer.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
      )).filter((element) => !element.hidden && element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable.at(-1) ?? first;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocus?.focus();
    };
  }, [isMobileLayout, mobileNavOpen]);

  useEffect(() => {
    const flushBeforeLeaving = () => { void flushAllNotes(); };
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') void flushAllNotes();
    };
    window.addEventListener('pagehide', flushBeforeLeaving);
    window.addEventListener('online', flushBeforeLeaving);
    document.addEventListener('visibilitychange', flushWhenHidden);
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      if (
        pendingPatches.current.size === 0
        && saveTimers.current.size === 0
        && inFlightNotes.current.size === 0
      ) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => {
      window.removeEventListener('pagehide', flushBeforeLeaving);
      window.removeEventListener('online', flushBeforeLeaving);
      document.removeEventListener('visibilitychange', flushWhenHidden);
      window.removeEventListener('beforeunload', warnBeforeLeaving);
      void flushAllNotes();
      saveTimers.current.forEach((pendingTimer) => window.clearTimeout(pendingTimer));
    };
  }, [flushAllNotes]);

  // A new note nobody typed in goes away when you leave it.
  const dropIfEmpty = (noteId: string | undefined) => {
    const note = allNotes.find((candidate) => candidate.id === noteId);
    if (!note || !sync.deleteNotes || note.deleted || note.pinned || note.title || note.labels.length > 0
      || note.content.trim() || note.richBackup || pendingPatches.current.has(note.id)) return;
    void sync.deleteNotes([note.id]).catch(() => undefined);
  };

  const chooseView = (nextView: ViewKey) => {
    clearPendingCreatedNote();
    autoTitleNoteIdRef.current = undefined;
    if (activeNoteId) void flushNote(activeNoteId);
    dropIfEmpty(activeNoteId);
    setView(nextView);
    setMobileNavOpen(false);
    setMobilePane('notes');
    if (isMobileLayout) setActiveNoteId(undefined);
    setNoteDetailsOpen(false);
  };

  const selectNote = (noteId: string) => {
    if (noteId !== activeNoteId) {
      clearPendingCreatedNote();
      autoTitleNoteIdRef.current = undefined;
    }
    if (activeNoteId && activeNoteId !== noteId) {
      void flushNote(activeNoteId);
      dropIfEmpty(activeNoteId);
    }
    setActiveNoteId(noteId);
    setMobilePane('editor');
    setNoteDetailsOpen(false);
  };

  const navigateNoteList = (noteId: string, direction: -1 | 1) => {
    const currentIndex = visibleNotes.findIndex((note) => note.id === noteId);
    const nextNote = visibleNotes[currentIndex + direction];
    if (!nextNote) return;
    selectNote(nextNote.id);
    window.setTimeout(() => {
      Array.from(document.querySelectorAll<HTMLElement>('.note-row'))
        .find((row) => row.dataset.noteId === nextNote.id)
        ?.querySelector<HTMLElement>('.note-row-select')
        ?.focus();
    }, 0);
  };

  const beginRename = (note: NoteRecord) => {
    setRenameNoteId(note.id);
    setRenameDraft(note.title || noteTitleFromText(noteReadableText(note)));
    setNoteDetailsOpen(false);
  };

  const closeRename = useCallback(() => setRenameNoteId(undefined), []);

  const submitRename = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = truncateToUtf8Bytes(renameDraft.trim().replace(/\s+/g, ' '), MAX_NOTE_TITLE_LENGTH);
    if (!renameNoteId || !name) return;
    const note = allNotes.find((candidate) => candidate.id === renameNoteId);
    if (!note || note.deleted) { closeRename(); return; }
    if (autoTitleNoteIdRef.current === renameNoteId) autoTitleNoteIdRef.current = undefined;
    queueNotePatch(renameNoteId, { title: name });
    void flushNote(renameNoteId);
    closeRename();
  };

  // Notes in this browser save without a connection. The account needs one to add a note.
  const needsConnection = () => inAccount && (sync.syncStatus === 'offline' || !navigator.onLine);

  const duplicateNote = async (note: NoteRecord) => {
    if (creatingRef.current) return;
    if (needsConnection()) {
      showToast('You’re offline. Reconnect to copy a note.');
      return;
    }
    const generation = workspaceGenerationRef.current;
    creatingRef.current = true;
    setCreating(true);
    setNoteDetailsOpen(false);
    try {
      const id = await sync.createNote({
        title: truncateToUtf8Bytes(
          `${note.title || noteTitleFromText(noteReadableText(note))} (copy)`,
          MAX_NOTE_TITLE_LENGTH,
        ),
        content: note.content,
        contentText: noteReadableText(note),
        richBackup: note.richBackup,
        format: note.format,
        folderId: note.folderId,
        labels: [...note.labels],
        pinned: note.pinned,
      });
      if (workspaceGenerationRef.current !== generation) return;
      autoTitleNoteIdRef.current = undefined;
      setSearch('');
      setView(note.folderId === 'inbox' ? 'inbox' : `folder:${note.folderId}`);
      setFormatFilter('all');
      setNoteSort('recent');
      waitForCreatedNote(id);
      setActiveNoteId(id);
      setMobilePane('editor');
      showToast('Note duplicated');
    } catch {
      if (workspaceGenerationRef.current === generation) showToast('Could not duplicate the note');
    } finally {
      creatingRef.current = false;
      if (workspaceGenerationRef.current === generation) setCreating(false);
    }
  };

  async function createNewNote() {
    if (creatingRef.current) return;
    if (needsConnection()) {
      showToast('You’re offline. Reconnect to add a note.');
      return;
    }
    clearPendingCreatedNote();
    autoTitleNoteIdRef.current = undefined;
    const generation = workspaceGenerationRef.current;
    creatingRef.current = true;
    setCreating(true);
    try {
      const folderId = view.startsWith('folder:') ? view.slice(7) : 'inbox';
      const inheritedLabels = view.startsWith('label:') ? [view.slice(6)] : [];
      const format = formatFilter === 'rich' ? 'rich' : 'plain';
      // Trash can never list a live note, so a new note leaves that view with it.
      if (view === 'trash') setView('inbox');
      if (search) setSearch('');
      setNoteSort('recent');
      const id = await sync.createNote({
        title: '',
        content: '',
        contentText: '',
        format,
        folderId,
        labels: inheritedLabels,
        pinned: view === 'pinned',
      });
      if (workspaceGenerationRef.current !== generation) return;
      waitForCreatedNote(id);
      autoTitleNoteIdRef.current = id;
      setActiveNoteId(id);
      setMobilePane('editor');
    } catch {
      if (workspaceGenerationRef.current === generation) showToast('Could not create the note');
    } finally {
      creatingRef.current = false;
      if (workspaceGenerationRef.current === generation) setCreating(false);
    }
  }

  const submitQuickCapture = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = quickText.trim();
    if (!text || creatingRef.current) return;
    if (needsConnection()) {
      showToast('You’re offline. Reconnect to add a note.');
      return;
    }
    clearPendingCreatedNote();
    autoTitleNoteIdRef.current = undefined;
    const generation = workspaceGenerationRef.current;
    creatingRef.current = true;
    setCreating(true);
    try {
      const id = await sync.createNote({
        title: noteTitleFromText(text),
        content: text,
        contentText: text,
        format: 'plain',
        folderId: 'inbox',
        labels: [],
        pinned: false,
      });
      if (workspaceGenerationRef.current !== generation) return;
      setQuickText('');
      setQuickCaptureOpen(false);
      setSearch('');
      setView('inbox');
      setNoteSort('recent');
      setFormatFilter('all');
      waitForCreatedNote(id);
      setActiveNoteId(id);
      setMobilePane('editor');
      showToast('Saved to Inbox');
    } catch {
      if (workspaceGenerationRef.current === generation) showToast('Could not save that note');
    } finally {
      creatingRef.current = false;
      if (workspaceGenerationRef.current === generation) setCreating(false);
    }
  };

  const submitFolder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    const generation = workspaceGenerationRef.current;
    try {
      if (editFolderId) {
        await sync.updateFolder(editFolderId, { name, color: newFolderColor });
        if (workspaceGenerationRef.current === generation) closeFolderForm();
        return;
      }
      const id = await sync.createFolder(name, newFolderColor);
      if (workspaceGenerationRef.current !== generation) return;
      closeFolderForm();
      chooseView(`folder:${id}`);
    } catch {
      if (workspaceGenerationRef.current === generation) showToast('Could not save that folder');
    }
  };

  const copyNote = async (note: NoteRecord) => {
    const generation = workspaceGenerationRef.current;
    const body = note.format === 'rich' || (!note.content.trim() && note.richBackup.trim())
      ? richContentToClipboardText(note.format === 'rich' ? note.content : note.richBackup)
      : note.content;
    if (!body.trim()) {
      if (workspaceGenerationRef.current === generation) showToast('Nothing to copy');
      return;
    }
    try {
      await navigator.clipboard.writeText(body);
      if (workspaceGenerationRef.current === generation) showToast('Copied to clipboard');
    } catch {
      if (workspaceGenerationRef.current === generation) showToast('This browser blocked copying');
    }
  };

  // Trash and restore are discrete actions, so they need the freshest revision
  // the client knows about rather than whatever the row was rendered from.
  const freshestRevision = useCallback((noteId: string, fallback: number) => Math.max(
    cloudNotesRef.current.find((note) => note.id === noteId)?.revision ?? fallback,
    acknowledgedRevisions.current.get(noteId) ?? 0,
  ), []);

  const forgetDraft = useCallback((noteId: string) => {
    const timer = saveTimers.current.get(noteId);
    if (timer) window.clearTimeout(timer);
    saveTimers.current.delete(noteId);
    pendingPatches.current.delete(noteId);
    acknowledgedRevisions.current.delete(noteId);
    setNoteDrafts((current) => {
      if (!current[noteId]) return current;
      const next = { ...current };
      delete next[noteId];
      return next;
    });
  }, []);

  const setTrashed = useCallback(async (note: NoteRecord, trashed: boolean) => {
    const generation = workspaceGenerationRef.current;
    try {
      await flushNoteForAction(note.id);
      if (workspaceGenerationRef.current !== generation) return false;
      const revision = await sync.setNoteTrashed(
        note.id,
        trashed,
        freshestRevision(note.id, note.revision),
      );
      if (workspaceGenerationRef.current !== generation) return false;
      forgetDraft(note.id);
      // The transaction can finish before its listener snapshot is rendered.
      // Keep the committed revision so an immediate Undo never looks stale.
      acknowledgedRevisions.current.set(note.id, revision);
      return true;
    } catch (trashError) {
      showToast(saveErrors.current.has(note.id)
        ? 'This note has an unsaved edit. Save it first.'
        : isConflictError(trashError)
          ? 'This note was just edited somewhere else. Open it and try again.'
          : trashed ? 'Could not move that note to Trash' : 'Could not restore that note');
      return false;
    }
  }, [flushNoteForAction, forgetDraft, freshestRevision, showToast, sync.setNoteTrashed]);

  const trashNote = useCallback(async (note: NoteRecord) => {
    const title = note.title || 'Untitled note';
    if (!await setTrashed(note, true)) return;
    setActiveNoteId((current) => (current === note.id ? undefined : current));
    setNoteDetailsOpen(false);
    if (isMobileLayout) setMobilePane('notes');
    showToast(`“${title}” moved to Trash`, {
      actionLabel: 'Undo',
      onAction: () => { void setTrashed(note, false); },
    });
  }, [isMobileLayout, setTrashed, showToast]);

  const restoreNote = useCallback(async (note: NoteRecord) => {
    if (!await setTrashed(note, false)) return;
    if (activeNoteId === note.id) {
      setActiveNoteId(undefined);
      if (isMobileLayout) setMobilePane('notes');
    }
    setNoteDetailsOpen(false);
    showToast(`“${note.title || 'Untitled note'}” restored`);
  }, [activeNoteId, isMobileLayout, setTrashed, showToast]);

  const saveEditorChange = (change: EditorChange) => {
    if (!activeNote) return;
    const patch: Partial<NoteRecord> = {
      content: change.content,
      contentText: change.contentText,
      format: change.format,
    };
    if (autoTitleNoteIdRef.current === activeNote.id || !activeNote.title) {
      autoTitleNoteIdRef.current = activeNote.id;
      const derivedTitle = change.contentText.trim()
        ? noteTitleFromText(change.contentText)
        : '';
      if (derivedTitle !== activeNote.title) {
        patch.title = derivedTitle;
      }
    }
    queueNotePatch(activeNote.id, patch);
  };

  const saveEditorFormat = (change: EditorChange) => {
    if (!activeNote) return;
    const patch: Partial<NoteRecord> = {
      content: change.content,
      contentText: change.contentText,
      format: change.format,
    };
    if (change.richBackup !== undefined) patch.richBackup = change.richBackup;
    queueNotePatch(activeNote.id, patch);
  };

  const addLabel = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeNote) return;
    const normalized = truncateToUtf8Bytes(labelDraft.trim().replace(/\s+/g, ' '), MAX_LABEL_LENGTH);
    if (!normalized) return;
    const nextLabels = Array.from(new Set([...activeNote.labels, normalized])).slice(0, 12);
    queueNotePatch(activeNote.id, { labels: nextLabels });
    setLabelDraft('');
    setLabelsOpen(false);
  };

  const removeLabel = (label: string) => {
    if (!activeNote) return;
    queueNotePatch(activeNote.id, {
      labels: activeNote.labels.filter((candidate) => candidate !== label),
    });
  };

  const setThemePreference = (next: ThemePreference) => {
    const generation = workspaceGenerationRef.current;
    void sync.updateSettings({ theme: next }).catch(() => {
      if (workspaceGenerationRef.current === generation) showToast('Could not save the theme');
    });
  };

  const retrySaving = async () => {
    const generation = workspaceGenerationRef.current;
    saveErrors.current.clear();
    setLocalSaveError(undefined);
    setSaveConflicts({});
    sync.retrySync();
    await flushAllNotes();
    if (workspaceGenerationRef.current !== generation) return;
  };

  const keepLocalConflict = async () => {
    if (!saveConflict) return;
    const generation = workspaceGenerationRef.current;
    const pending = pendingPatches.current.get(saveConflict.noteId);
    const cloudRevision = saveConflict.currentRevision
      ?? cloudNotesRef.current.find((note) => note.id === saveConflict.noteId)?.revision;
    if (!pending || cloudRevision === undefined) return;
    pendingPatches.current.set(saveConflict.noteId, {
      ...pending,
      expectedRevision: cloudRevision,
    });
    setNoteSaveError(saveConflict.noteId);
    setSaveConflicts((current) => {
      const next = { ...current };
      delete next[saveConflict.noteId];
      return next;
    });
    touchSaveState();
    await flushNote(saveConflict.noteId);
    if (workspaceGenerationRef.current === generation) setConflictReviewOpen(false);
  };

  const reloadCloudConflict = () => {
    if (!saveConflict) return;
    const noteId = saveConflict.noteId;
    const timer = saveTimers.current.get(noteId);
    if (timer) window.clearTimeout(timer);
    saveTimers.current.delete(noteId);
    pendingPatches.current.delete(noteId);
    acknowledgedRevisions.current.delete(noteId);
    setNoteDrafts((current) => {
      const next = { ...current };
      delete next[noteId];
      return next;
    });
    setNoteSaveError(noteId);
    setSaveConflicts((current) => {
      const next = { ...current };
      delete next[noteId];
      return next;
    });
    // Dropping the local edit is the owner resolving the rejected save, so the
    // sync hook stops reporting it and re-reads the cloud copy it just kept.
    sync.retrySync();
    touchSaveState();
    setConflictReviewOpen(false);
    showToast('Loaded the other version');
  };

  const downloadBackup = () => {
    const file = new Blob([makeBackup(allNotes, folders)], { type: 'application/json' });
    const link = document.createElement('a');
    const today = new Date();
    link.href = URL.createObjectURL(file);
    link.download = `notes-backup-${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    setProfileOpen(false);
    showToast(`Downloaded ${allNotes.length} ${allNotes.length === 1 ? 'note' : 'notes'}`);
  };

  const restoreBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const added = await local.restore(await file.text());
      setProfileOpen(false);
      setView('all');
      showToast(added ? `Restored ${added} ${added === 1 ? 'note' : 'notes'}` : 'Everything in that backup is already here');
    } catch (restoreError) {
      showToast(errorMessage(restoreError));
    }
  };

  const emptyTrash = async () => {
    if (!sync.deleteNotes) return;
    try {
      await sync.deleteNotes(trashedNotes.map((note) => note.id));
      setActiveNoteId(undefined);
      setEmptyTrashOpen(false);
      showToast('Trash emptied');
    } catch {
      showToast('Could not empty the Trash');
    }
  };

  const beginFolderEdit = (folder: FolderRecord) => {
    setNewFolderName(folder.name);
    setNewFolderColor(folder.color);
    setEditFolderId(folder.id);
  };

  const closeFolderForm = () => {
    setNewFolderOpen(false);
    setEditFolderId(undefined);
    setNewFolderName('');
    setNewFolderColor(FOLDER_COLORS[0]);
  };

  const removeFolder = async () => {
    if (!sync.deleteFolder || !editFolderId) return;
    try {
      await sync.deleteFolder(editFolderId);
      closeFolderForm();
      chooseView('inbox');
      showToast('Folder deleted. Its notes are in Inbox.');
    } catch {
      showToast('Could not delete that folder');
    }
  };

  const signOut = async () => {
    const generation = workspaceGenerationRef.current;
    try {
      await flushAllNotes();
      if (workspaceGenerationRef.current !== generation) return;
      if (pendingPatches.current.size || saveTimers.current.size || inFlightNotes.current.size) {
        setLocalSaveError('Some edits haven’t saved yet. Wait for “Synced”, then sign out.');
        return;
      }
      await account.signOut();
    } catch {
      showToast('Could not sign out yet');
    }
  };

  void saveRevision;
  const hasLocalSaves = pendingPatches.current.size > 0
    || saveTimers.current.size > 0
    || inFlightNotes.current.size > 0;
  const effectiveSyncStatus = sync.syncStatus === 'offline'
    ? 'offline'
    : localSaveError
      ? 'error'
      : hasLocalSaves
        ? 'syncing'
        : sync.syncStatus;
  const visibleSyncError = saveConflict?.message ?? localSaveError ?? sync.error;
  const offline = effectiveSyncStatus === 'offline';
  const renderNoteRow = (note: NoteRecord) => (
    <SwipeableNoteRow
      key={note.id}
      note={note}
      folderName={folders.find((folder) => folder.id === note.folderId)?.name
        || (note.folderId === 'inbox' ? 'Inbox' : 'Unfiled')}
      selected={note.id === activeNoteId}
      canSwipeToTrash={view !== 'trash' && note.deleted !== true}
      onSelect={() => selectNote(note.id)}
      onNavigate={(direction) => navigateNoteList(note.id, direction)}
      onCopy={() => void copyNote(note)}
      onRename={() => beginRename(note)}
      onTrash={() => trashNote(note)}
      onRestore={() => restoreNote(note)}
    />
  );

  if (!inAccount && account.authStatus === 'loading' && hasSavedSession()) {
    return <main className="start-page" aria-busy="true"><p className="start-small" role="status">Opening your notes…</p></main>;
  }
  if (!inAccount && !keepHere) {
    return (
      <StartScreen
        error={account.authError}
        onSignIn={account.signIn}
        onStart={() => {
          writeKeepHere();
          setKeepHere(true);
          setFirstNoteWanted(true);
        }}
      />
    );
  }

  const savedPlace = inAccount ? 'account' : local.keepsNotes ? 'browser' : 'tab';
  const savedLabel = saveLabel(effectiveSyncStatus, savedPlace, sync.lastSyncedAt);
  const activeFolder = view.startsWith('folder:')
    ? folders.find((folder) => folder.id === view.slice(7))
    : undefined;

  const mobileChromeHidden = isMobileLayout && (mobileNavOpen || mobilePane === 'editor');

  return (
    <main
      className={`app-shell mobile-pane-${mobilePane} ${mobileNavOpen ? 'mobile-nav-open' : ''} ${desktopPanelsHidden ? 'sidebar-collapsed list-collapsed panels-hidden' : ''} ${keyboardCover > 0 && !mobileNavOpen ? 'keyboard-open' : ''}`}
      style={keyboardCover > 0 ? ({ '--keyboard-cover': `${keyboardCover}px` } as CSSProperties) : undefined}
    >
      <aside
        ref={sidebarRef}
        className="sidebar"
        id="notes-sidebar"
        aria-label="Notes navigation"
        aria-hidden={(isMobileLayout && !mobileNavOpen) || desktopPanelsHidden ? 'true' : undefined}
        inert={(isMobileLayout && !mobileNavOpen) || desktopPanelsHidden}
      >
        <div className="sidebar-brand-row">
          <button className="mobile-close-button" type="button" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation">
            <X aria-hidden="true" />
          </button>
          <span className="wordmark">Notes</span>
          <button className="compose-button" type="button" onClick={() => void createNewNote()} aria-label="Create a new note" title="New note">
            <NotePencil aria-hidden="true" />
          </button>
        </div>

        <nav className="sidebar-scroll">
          <div className="nav-group main-nav">
            <NavButton active={view === 'inbox'} count={counts.inbox} icon={<Tray aria-hidden="true" />} label="Inbox" onClick={() => chooseView('inbox')} />
            <NavButton active={view === 'all'} count={notes.length} icon={<Notepad aria-hidden="true" />} label="All notes" onClick={() => chooseView('all')} />
            <NavButton active={view === 'pinned'} count={counts.pinned} icon={<PushPin aria-hidden="true" />} label="Pinned" onClick={() => chooseView('pinned')} />
            <NavButton active={view === 'trash'} count={counts.trash} icon={<Trash aria-hidden="true" />} label="Trash" onClick={() => chooseView('trash')} />
          </div>

          <div className="nav-divider" />
          <div className="nav-section-heading">
            <span>Folders</span>
            <button type="button" onClick={() => setNewFolderOpen(true)} aria-label="New folder" title="New folder"><Plus aria-hidden="true" /></button>
          </div>
          <div className="nav-group folder-nav">
            {folders.map((folder) => (
              <NavButton
                key={folder.id}
                active={view === `folder:${folder.id}`}
                count={notes.filter((note) => note.folderId === folder.id).length}
                icon={<Folder className={`tone-${folder.color}`} aria-hidden="true" />}
                label={folder.name}
                onClick={() => chooseView(`folder:${folder.id}`)}
              />
            ))}
            {folders.length === 0 && <p className="nav-empty">No folders yet.</p>}
          </div>

          <div className="nav-divider" />
          <div className="nav-section-heading"><span>Labels</span></div>
          <div className="nav-group label-nav">
            {labels.map((label) => (
              <button
                key={label.name}
                type="button"
                className={`label-nav-row ${view === `label:${label.name}` ? 'is-active' : ''}`}
                aria-current={view === `label:${label.name}` ? 'page' : undefined}
                onClick={() => chooseView(`label:${label.name}`)}
              >
                <span className={`label-dot tone-${labelColor(label.name)}`} />
                <span>{label.name}</span>
                <small>{label.count}</small>
              </button>
            ))}
            {labels.length === 0 && <p className="nav-empty">Add a label from any open note.</p>}
          </div>
        </nav>

        <button className="quick-capture-button" type="button" title={shortcutHint('Quick note (⌘⇧C)')} onClick={() => { setMobileNavOpen(false); setQuickCaptureOpen(true); }}>
          <span className="quick-capture-icon"><Lightning weight="fill" aria-hidden="true" /></span>
          <span><strong>Quick note</strong><small>Saves to Inbox</small></span>
        </button>
      </aside>

      <header className="topbar" aria-hidden={mobileChromeHidden ? 'true' : undefined} inert={mobileChromeHidden}>
        <button
          ref={mobileMenuButtonRef}
          className={`panels-toggle mobile-menu-button workspace-menu-button ${desktopPanelsHidden ? '' : 'is-active'}`}
          type="button"
          onClick={() => {
            if (isMobileLayout) setMobileNavOpen(true);
            else setPanelsHidden((hidden) => !hidden);
          }}
          aria-label={isMobileLayout ? 'Open navigation' : desktopPanelsHidden ? 'Show panels' : 'Hide panels'}
          title={isMobileLayout ? 'Open navigation' : shortcutHint(desktopPanelsHidden ? 'Show panels (⌘⇧F)' : 'Hide panels (⌘⇧F)')}
          aria-expanded={isMobileLayout ? mobileNavOpen : !desktopPanelsHidden}
          aria-controls="notes-sidebar note-list-panel"
        >
          <SidebarSimple aria-hidden="true" />
          <span className="panels-toggle-label">{desktopPanelsHidden ? 'Show panels' : 'Hide panels'}</span>
        </button>
        <label className="search-field">
          <MagnifyingGlass aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={search}
            onFocus={() => setMobilePane('notes')}
            onChange={(event) => {
              clearPendingCreatedNote();
              autoTitleNoteIdRef.current = undefined;
              setSearch(event.target.value);
              setMobilePane('notes');
            }}
            placeholder="Search notes…"
            aria-label="Search notes"
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              if (search) setSearch('');
              else event.currentTarget.blur();
            }}
          />
          {search ? (
            <button type="button" onClick={() => setSearch('')} aria-label="Clear search"><X aria-hidden="true" /></button>
          ) : <kbd>{shortcutHint('⌘K')}</kbd>}
        </label>

        <button className="topbar-capture-button" type="button" aria-label="New note" onClick={() => void createNewNote()}>
          <NotePencil aria-hidden="true" />
          <span>New note</span>
        </button>

        {visibleSyncError ? (
          <button
            className={`sync-pill sync-${effectiveSyncStatus}`}
            type="button"
            title={visibleSyncError}
            aria-label={`${visibleSyncError} Try again.`}
            onClick={() => void retrySaving()}
          >
            <SyncIcon status={effectiveSyncStatus} inAccount={inAccount} />
            <span>{savedLabel}</span>
          </button>
        ) : (
          <span
            className={`sync-pill sync-${effectiveSyncStatus}`}
            role="status"
            title={savedLabel}
          >
            <SyncIcon status={effectiveSyncStatus} inAccount={inAccount} />
            <span>{savedLabel}</span>
          </span>
        )}
        <div className="profile-wrap" ref={profileWrapRef}>
          <button
            className={accountUser ? 'profile-button' : 'icon-button'}
            type="button"
            onClick={() => setProfileOpen((open) => !open)}
            aria-haspopup="dialog"
            aria-controls="profile-menu"
            aria-expanded={profileOpen}
            aria-label={accountUser ? `Account, ${accountUser.displayName?.trim() || accountUser.email || 'signed in'}` : 'Menu'}
          >
            {accountUser ? <><span>{initials(accountUser)}</span><CaretDown aria-hidden="true" /></> : <DotsThree weight="bold" aria-hidden="true" />}
          </button>
          {profileOpen && (
            <div className="profile-menu popover" id="profile-menu" role="dialog" aria-label={accountUser ? 'Account' : 'Menu'}>
              {accountUser ? (
                <div className="profile-summary">
                  <span className="profile-avatar-large">{initials(accountUser)}</span>
                  <span><strong>{accountUser.displayName || accountUser.email?.split('@')[0] || 'Your account'}</strong><small>{accountUser.email}</small></span>
                </div>
              ) : (
                <p className="profile-note">
                  {local.keepsNotes
                    ? 'These notes are only in this browser. Clearing its data deletes them, so keep a backup of anything you need.'
                    : 'This browser is blocking storage, so these notes go away when you close the tab. Download a backup to keep them.'}
                </p>
              )}
              <fieldset className="theme-choice">
                <legend>Theme</legend>
                {(['system', 'light', 'dark'] as ThemePreference[]).map((theme) => (
                  <button key={theme} type="button" aria-pressed={settings.theme === theme} onClick={() => setThemePreference(theme)}>
                    <ThemeIcon theme={theme} />{theme[0].toUpperCase()}{theme.slice(1)}
                  </button>
                ))}
              </fieldset>
              <div className="popover-divider" />
              <button type="button" disabled={allNotes.length === 0} onClick={downloadBackup}><DownloadSimple aria-hidden="true" />Download a backup</button>
              {!inAccount && (
                <label className="profile-file">
                  <UploadSimple aria-hidden="true" />Restore a backup
                  <input type="file" accept="application/json,.json" onChange={(event) => void restoreBackup(event)} />
                </label>
              )}
              <a href={HELP_HREF}><Question aria-hidden="true" />Help</a>
              {inAccount ? (
                <button type="button" onClick={() => void signOut()}><SignOut aria-hidden="true" />Sign out</button>
              ) : (
                <button type="button" onClick={() => { setProfileOpen(false); void account.signIn(); }}><SignIn aria-hidden="true" />Owner sign-in</button>
              )}
            </div>
          )}
        </div>
      </header>

      {!visibleSyncError && !inAccount && account.authError && (
        <p className="sign-in-notice" role="status">{account.authError}</p>
      )}

      {visibleSyncError && (
        <div className="sync-error-banner" role="alert">
          <WarningCircle aria-hidden="true" />
          <span>{visibleSyncError}</span>
          <div className="sync-error-actions">
            {saveConflict ? (
              <button type="button" onClick={() => setConflictReviewOpen(true)}>Choose</button>
            ) : (
              <button type="button" onClick={() => void retrySaving()}>Try again</button>
            )}
          </div>
        </div>
      )}

      <section
        className="note-list-panel"
        id="note-list-panel"
        aria-label={`${search ? 'Search results' : viewTitle(view, folders)} notes`}
        aria-hidden={(isMobileLayout && (mobileNavOpen || mobilePane === 'editor')) || desktopPanelsHidden ? 'true' : undefined}
        inert={(isMobileLayout && (mobileNavOpen || mobilePane === 'editor')) || desktopPanelsHidden}
      >
        <header className="note-list-header">
          <div>
            <button className="mobile-list-back" type="button" onClick={() => setMobileNavOpen(true)} aria-label="Open navigation"><SidebarSimple aria-hidden="true" /></button>
            <h2>{search ? (view === 'trash' ? 'Results in Trash' : 'Search results') : viewTitle(view, folders)}</h2>
            <span>{sync.notesReady ? visibleNotes.length : '…'}</span>
            {activeFolder && !search && (
              <button className="folder-edit-button" type="button" onClick={() => beginFolderEdit(activeFolder)} aria-label={`Edit ${activeFolder.name} folder`} title="Edit folder"><PencilSimple aria-hidden="true" /></button>
            )}
          </div>
          {view === 'trash' && sync.deleteNotes && trashedNotes.length > 0 && (
            <button className="empty-trash-button" type="button" onClick={() => setEmptyTrashOpen(true)}>Empty Trash</button>
          )}
          <div className="list-options-wrap" ref={listOptionsRef}>
            <button
              className="sort-button"
              type="button"
              aria-haspopup="dialog"
              aria-controls="list-options"
              aria-expanded={listOptionsOpen}
              onClick={() => setListOptionsOpen((open) => !open)}
              title="Sort and filter notes"
            >
              {noteSort === 'recent' ? 'Newest' : noteSort === 'oldest' ? 'Oldest' : 'Name'} <CaretDown aria-hidden="true" />
            </button>
            <button
              className="filter-icon"
              type="button"
              title="Sort and filter notes"
              aria-label="Sort and filter notes"
              aria-haspopup="dialog"
              aria-controls="list-options"
              aria-expanded={listOptionsOpen}
              onClick={() => setListOptionsOpen((open) => !open)}
            ><FunnelSimple aria-hidden="true" /></button>
            {listOptionsOpen && (
              <div className="list-options popover" id="list-options" role="dialog" aria-label="Sort and filter notes">
                <fieldset>
                  <legend>Sort</legend>
                  {([
                    ['recent', 'Newest first'],
                    ['oldest', 'Oldest first'],
                    ['title', 'Name, A to Z'],
                  ] as const).map(([value, label]) => (
                    <button key={value} type="button" onClick={() => setNoteSort(value)} aria-pressed={noteSort === value}>
                      <span>{label}</span>{noteSort === value && <Check aria-hidden="true" />}
                    </button>
                  ))}
                </fieldset>
                <fieldset>
                  <legend>Format</legend>
                  {([
                    ['all', 'All notes'],
                    ['rich', 'Rich text'],
                    ['plain', 'Plain text'],
                  ] as const).map(([value, label]) => (
                    <button key={value} type="button" onClick={() => setFormatFilter(value)} aria-pressed={formatFilter === value}>
                      <span>{label}</span>{formatFilter === value && <Check aria-hidden="true" />}
                    </button>
                  ))}
                </fieldset>
                {(noteSort !== 'recent' || formatFilter !== 'all') && (
                  <button className="list-options-reset" type="button" onClick={() => {
                    setNoteSort('recent');
                    setFormatFilter('all');
                  }}>Reset</button>
                )}
              </div>
            )}
          </div>
        </header>

        <div className="note-list">
          {!sync.notesReady ? (
            <div className="note-list-loading" role="status" aria-label="Loading notes">
              <span>Loading notes…</span>
              {[0, 1, 2, 3].map((item) => <i key={item} aria-hidden="true" />)}
            </div>
          ) : (
            <>
              {showPinnedSection && (
                <section className="note-list-section" aria-labelledby="pinned-notes-heading">
                  <h3 id="pinned-notes-heading"><PushPin weight="fill" aria-hidden="true" />Pinned</h3>
                  <div role="list">
                    {visiblePinnedNotes.map(renderNoteRow)}
                  </div>
                </section>
              )}
              {visibleRegularNotes.length > 0 && (
                <section
                  className="note-list-section"
                  aria-labelledby={showPinnedSection ? 'regular-notes-heading' : undefined}
                >
                  {showPinnedSection && <h3 id="regular-notes-heading">Notes</h3>}
                  <div role="list">
                    {visibleRegularNotes.map(renderNoteRow)}
                  </div>
                </section>
              )}
            </>
          )}

          {sync.notesReady && visibleNotes.length === 0 && (
            view === 'trash' && !search ? (
              <div className="empty-list">
                <span><Trash aria-hidden="true" /></span>
                <h3>Trash is empty</h3>
                <p>Notes you delete stay here in case you want them back.</p>
              </div>
            ) : (
              <div className="empty-list">
                <span><ListBullets aria-hidden="true" /></span>
                <h3>{search ? `Nothing matches “${search.trim()}”` : view === 'pinned' ? 'No pinned notes' : 'No notes here yet'}</h3>
                <p>{search ? (view === 'trash' ? 'Only Trash was searched.' : 'Search looks at names, text, folders and labels.') : view === 'pinned' ? 'Pin a note to keep it at the top of every list.' : 'New notes show up here.'}</p>
                {!search && view !== 'pinned' && <button type="button" onClick={() => void createNewNote()}>Write a note</button>}
                {search && view === 'trash' && <button type="button" onClick={() => setView('all')}>Search all notes</button>}
              </div>
            )
          )}
        </div>

        {view !== 'trash' && (
          <button className="mobile-new-note" type="button" onClick={() => void createNewNote()}><Plus aria-hidden="true" /> New note</button>
        )}
      </section>

      <section
        ref={editorPanelRef}
        className={`editor-panel ${activeNote?.labels.length ? 'has-labels' : ''} ${activeNoteTrashed ? 'has-trash-banner' : ''}`}
        aria-label="Note editor"
        aria-hidden={isMobileLayout && (mobileNavOpen || mobilePane === 'notes') ? 'true' : undefined}
        inert={isMobileLayout && (mobileNavOpen || mobilePane === 'notes')}
      >
        {activeNote ? (
          <>
            <header className="editor-meta-bar">
              <div className="editor-meta-left">
                <button className="editor-back-button" type="button" onClick={() => {
                  void flushNote(activeNote.id);
                  dropIfEmpty(activeNote.id);
                  setMobilePane('notes');
                }} aria-label="Back to note list"><ArrowLeft aria-hidden="true" /></button>
                <button className="editor-note-name" type="button" onClick={() => beginRename(activeNote)} disabled={activeNoteTrashed} title="Rename note">
                  <span>{activeNote.title || noteTitleFromText(noteReadableText(activeNote))}</span>
                  {!activeNoteTrashed && <PencilSimple aria-hidden="true" />}
                </button>
                <div className="folder-picker-wrap" ref={folderPickerRef}>
                  <button className="meta-link" type="button" onClick={() => setFolderMenuOpen((open) => !open)} aria-haspopup="dialog" aria-controls="folder-menu" aria-expanded={folderMenuOpen}>
                    {folders.find((folder) => folder.id === activeNote.folderId)?.name || 'Inbox'} <CaretDown aria-hidden="true" />
                  </button>
                  {folderMenuOpen && (
                    <div className="folder-menu popover" id="folder-menu" role="dialog" aria-label="Move note to folder">
                      <button type="button" onClick={() => {
                        queueNotePatch(activeNote.id, { folderId: 'inbox' });
                        setFolderMenuOpen(false);
                      }}><Tray aria-hidden="true" />Inbox{activeNote.folderId === 'inbox' && <Check />}</button>
                      {folders.map((folder) => (
                        <button key={folder.id} type="button" onClick={() => {
                          queueNotePatch(activeNote.id, { folderId: folder.id });
                          setFolderMenuOpen(false);
                        }}><Folder className={`tone-${folder.color}`} aria-hidden="true" />{folder.name}{activeNote.folderId === folder.id && <Check />}</button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="editor-actions">
                <button className="copy-note-button" type="button" aria-label="Copy note" title="Copy note" onClick={() => void copyNote(activeNote)}><Copy aria-hidden="true" /><span>Copy note</span></button>
                <button className={`icon-button ${activeNote.pinned ? 'is-active' : ''}`} type="button" onClick={() => queueNotePatch(activeNote.id, { pinned: !activeNote.pinned })} aria-label={activeNote.pinned ? 'Unpin note' : 'Pin note'} title={activeNote.pinned ? 'Unpin note' : 'Pin note'}>
                  <PushPin weight={activeNote.pinned ? 'fill' : 'regular'} aria-hidden="true" />
                </button>
                <div className="label-picker-wrap" ref={labelPickerRef}>
                  <button
                    className={`icon-button ${activeNote.labels.length ? 'has-content' : ''}`}
                    type="button"
                    onClick={() => setLabelsOpen((open) => !open)}
                    aria-label="Add or manage labels"
                    title="Labels"
                    aria-haspopup="dialog"
                    aria-controls="label-picker"
                    aria-expanded={labelsOpen}
                  ><Tag aria-hidden="true" /></button>
                  {labelsOpen && (
                    <form className="label-popover popover" id="label-picker" role="dialog" aria-label="Add a label" onSubmit={addLabel}>
                      <label htmlFor="label-name">Add a label</label>
                      <input id="label-name" value={labelDraft} onChange={(event) => setLabelDraft(event.target.value)} maxLength={48} placeholder="e.g. Planning" autoFocus />
                      {labels
                        .filter((label) => !activeNote.labels.includes(label.name))
                        .filter((label) => !labelDraft.trim() || label.name.toLowerCase().includes(labelDraft.trim().toLowerCase()))
                        .slice(0, 10)
                        .map((label) => (
                        <button key={label.name} type="button" onClick={() => {
                          queueNotePatch(activeNote.id, { labels: [...activeNote.labels, label.name].slice(0, 12) });
                          setLabelsOpen(false);
                        }}><span className={`label-dot tone-${labelColor(label.name)}`} />{label.name}</button>
                        ))}
                      <button className="label-create" type="submit" disabled={!labelDraft.trim()}><Plus aria-hidden="true" />Create label</button>
                    </form>
                  )}
                </div>
                <div className="note-details-wrap" ref={noteDetailsRef}>
                  <button
                    className="icon-button"
                    type="button"
                    aria-label="Note details"
                    title="Note details"
                    aria-haspopup="dialog"
                    aria-expanded={noteDetailsOpen}
                    aria-controls="note-details"
                    onClick={() => setNoteDetailsOpen((open) => !open)}
                  ><DotsThree weight="bold" aria-hidden="true" /></button>
                  {noteDetailsOpen && (
                    <div className="note-details popover" id="note-details" role="dialog" aria-label="Note details">
                      <p><span>Format</span><strong>{activeNote.format === 'rich' ? 'Rich text' : 'Plain text'}</strong></p>
                      <p><span>Created</span><strong>{displayDate(activeNote.createdAt)}</strong></p>
                      <p><span>Updated</span><strong>{displayDate(activeNote.updatedAt)}</strong></p>
                      <p><span>Characters</span><strong>{noteReadableText(activeNote).length.toLocaleString()}</strong></p>
                      <div className="popover-divider" />
                      <button className="note-details-action" type="button" onClick={() => { void copyNote(activeNote); setNoteDetailsOpen(false); }}><Copy aria-hidden="true" />Copy text</button>
                      {!activeNoteTrashed && (
                        <label className="note-folder-field">Move to folder
                          <select value={activeNote.folderId} onChange={(event) => { queueNotePatch(activeNote.id, { folderId: event.target.value }); setNoteDetailsOpen(false); }}>
                            <option value="inbox">Inbox</option>
                            {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                          </select>
                        </label>
                      )}
                      {!activeNoteTrashed && (
                        <>
                          <button className="note-details-action" type="button" onClick={() => beginRename(activeNote)}><PencilSimple aria-hidden="true" />Rename note</button>
                          <button className="note-details-action" type="button" disabled={creating || offline} onClick={() => void duplicateNote(activeNote)}><Copy aria-hidden="true" />Duplicate note</button>
                        </>
                      )}
                      {activeNoteTrashed ? (
                        <button className="note-details-action" type="button" onClick={() => void restoreNote(activeNote)}>
                          <ArrowCounterClockwise aria-hidden="true" />Restore note
                        </button>
                      ) : (
                        <button className="note-details-action is-danger" type="button" onClick={() => void trashNote(activeNote)}>
                          <Trash aria-hidden="true" />Move to Trash
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </header>

            {activeNoteTrashed && (
              <div className="trash-banner" role="status">
                <Trash aria-hidden="true" />
                <span>This note is in Trash.</span>
                <button type="button" onClick={() => void restoreNote(activeNote)}>
                  <ArrowCounterClockwise aria-hidden="true" />Restore
                </button>
              </div>
            )}

            {activeNote.labels.length > 0 && (
              <div className="editor-label-row" aria-label="Note labels">
                {activeNote.labels.map((label) => (
                  <span key={label} className={`editor-label tone-${labelColor(label)}`}>
                    <span>{label}</span>
                    <button type="button" onClick={() => removeLabel(label)} aria-label={`Remove ${label} label`}><X aria-hidden="true" /></button>
                  </span>
                ))}
              </div>
            )}

            <div className="editor-scroll">
              <ErrorBoundary
                key={activeNote.id}
                fallback={(reset) => (
                  <div className="empty-editor editor-error" role="alert">
                    <span className="empty-editor-icon"><WarningCircle aria-hidden="true" /></span>
                    <h2>This note didn’t open</h2>
                    <p>The saved copy hasn’t changed. Try opening it again.</p>
                    <div>
                      <button className="primary-button" type="button" onClick={reset}>
                        <ArrowCounterClockwise aria-hidden="true" />Try again
                      </button>
                    </div>
                  </div>
                )}
              >
                <Suspense fallback={<div className="editor-loading" role="status">Opening the note…</div>}>
                  <RichTextEditor
                    key={activeNote.id}
                    noteId={activeNote.id}
                    format={activeNote.format}
                    content={activeNote.content}
                    richBackup={activeNote.richBackup}
                    footerSlot={(
                      <footer className="editor-footer">
                        <span>{noteReadableText(activeNote).trim() ? `${noteReadableText(activeNote).trim().split(/\s+/).length} words` : '0 words'}</span>
                        <span className={`inline-sync sync-${effectiveSyncStatus}`}><SyncIcon status={effectiveSyncStatus} inAccount={inAccount} />{savedLabel}</span>
                      </footer>
                    )}
                    smartFormatting={settings.smartFormatting}
                    onSmartFormattingChange={(enabled) => {
                      void sync.updateSettings({ smartFormatting: enabled }).catch(() => {
                        showToast('Could not save smart formatting yet');
                      });
                    }}
                    onChange={saveEditorChange}
                    onFormatChange={saveEditorFormat}
                    onBlur={() => void flushNote(activeNote.id)}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>
          </>
        ) : (
          <div className="empty-editor">
            <span className="empty-editor-icon"><NotePencil aria-hidden="true" /></span>
            <h2>{allNotes.length === 0 ? 'No notes yet' : 'No note open'}</h2>
            <div>
              <button className="primary-button" type="button" onClick={() => void createNewNote()}><NotePencil aria-hidden="true" />New note</button>
            </div>
          </div>
        )}
      </section>

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation" aria-hidden={mobileChromeHidden ? 'true' : undefined} inert={mobileChromeHidden}>
        <button className={mobilePane === 'notes' ? 'is-active' : ''} aria-current={mobilePane === 'notes' ? 'page' : undefined} type="button" onClick={() => setMobilePane('notes')}><Notepad aria-hidden="true" /><span>Notes</span></button>
        <button type="button" onClick={() => setMobileNavOpen(true)}><Folder aria-hidden="true" /><span>Folders</span></button>
        <button className="mobile-capture" type="button" onClick={() => void createNewNote()}><Plus aria-hidden="true" /><span>New note</span></button>
      </nav>

      {mobileNavOpen && <button className="mobile-nav-scrim" type="button" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation" />}

      {renameNoteId && (
        <ModalShell label="Rename note" onClose={closeRename}>
          <form className="folder-modal rename-modal" onSubmit={submitRename}>
            <header>
              <span className="modal-icon"><PencilSimple aria-hidden="true" /></span>
              <div><h2>Rename note</h2></div>
              <button className="modal-close" type="button" onClick={closeRename} aria-label="Close"><X aria-hidden="true" /></button>
            </header>
            <label htmlFor="note-name">Note name</label>
            <input data-autofocus id="note-name" value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} onFocus={(event) => event.target.select()} maxLength={240} autoFocus />
            <footer>
              <button className="secondary-button" type="button" onClick={closeRename}>Cancel</button>
              <button className="primary-button" type="submit" disabled={!renameDraft.trim()}>Save name</button>
            </footer>
          </form>
        </ModalShell>
      )}

      {quickCaptureOpen && (
        <ModalShell label="Quick note" onClose={() => setQuickCaptureOpen(false)}>
          <form className="quick-capture-modal" onSubmit={submitQuickCapture}>
            <header>
              <span className="modal-icon"><Lightning weight="fill" aria-hidden="true" /></span>
              <div><h2>Quick note</h2></div>
              <button className="modal-close" type="button" onClick={() => setQuickCaptureOpen(false)} aria-label="Close"><X aria-hidden="true" /></button>
            </header>
            <textarea
              ref={quickRef}
              value={quickText}
              onChange={(event) => setQuickText(event.target.value)}
              placeholder="Paste or type. The first line becomes the name."
              aria-label="Quick note"
              rows={10}
              data-autofocus
            />
            <footer>
              <span><span className={`status-dot sync-${effectiveSyncStatus}`} />{offline ? 'You’re offline' : 'Saves to Inbox'}</span>
              <button className="primary-button" type="submit" disabled={!quickText.trim() || creating || offline}>{creating ? 'Saving…' : 'Save note'}</button>
            </footer>
          </form>
        </ModalShell>
      )}

      {(newFolderOpen || editFolderId) && (
        <ModalShell label={editFolderId ? 'Edit folder' : 'New folder'} onClose={closeFolderForm}>
          <form className="folder-modal" onSubmit={submitFolder}>
            <header><span className="modal-icon"><Folder aria-hidden="true" /></span><div><h2>{editFolderId ? 'Edit folder' : 'New folder'}</h2></div><button className="modal-close" type="button" onClick={closeFolderForm} aria-label="Close"><X /></button></header>
            <label htmlFor="folder-name">Folder name</label>
            <input id="folder-name" value={newFolderName} onChange={(event) => setNewFolderName(event.target.value)} maxLength={80} placeholder="e.g. Travel" autoFocus />
            <fieldset className="folder-color-preview">
              <legend>Folder color</legend>
              {FOLDER_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className={`folder-color-choice tone-${color} ${newFolderColor === color ? 'is-active' : ''}`}
                  aria-label={`${color} folder color`}
                  aria-pressed={newFolderColor === color}
                  onClick={() => setNewFolderColor(color)}
                >{newFolderColor === color && <Check aria-hidden="true" />}</button>
              ))}
            </fieldset>
            <footer>
              {editFolderId && sync.deleteFolder && <button className="danger-button" type="button" onClick={() => void removeFolder()}>Delete</button>}
              <button className="secondary-button" type="button" onClick={closeFolderForm}>Cancel</button>
              <button className="primary-button" type="submit" disabled={!newFolderName.trim()}>{editFolderId ? 'Save' : 'Create folder'}</button>
            </footer>
          </form>
        </ModalShell>
      )}

      {emptyTrashOpen && (
        <ModalShell label="Empty Trash" onClose={() => setEmptyTrashOpen(false)}>
          <section className="folder-modal">
            <header><span className="modal-icon is-warning"><Trash aria-hidden="true" /></span><div><h2>Delete {trashedNotes.length} {trashedNotes.length === 1 ? 'note' : 'notes'} for good?</h2></div></header>
            <p>You can’t get them back after this.</p>
            <footer>
              <button className="secondary-button" type="button" onClick={() => setEmptyTrashOpen(false)}>Cancel</button>
              <button className="danger-button is-solid" type="button" onClick={() => void emptyTrash()}>Delete for good</button>
            </footer>
          </section>
        </ModalShell>
      )}

      {conflictReviewOpen && saveConflict && (
        <ModalShell label="Choose a version" onClose={() => setConflictReviewOpen(false)}>
          <section className="conflict-modal" aria-describedby="conflict-description">
            <header>
              <span className="modal-icon is-warning"><WarningCircle aria-hidden="true" /></span>
              <div><h2>Which version should Notes keep?</h2></div>
              <button
                className="modal-close"
                type="button"
                onClick={() => setConflictReviewOpen(false)}
                aria-label="Close"
              ><X aria-hidden="true" /></button>
            </header>
            <p id="conflict-description">
              <strong>“{conflictNote?.title || 'Untitled note'}”</strong> was edited {inAccount ? 'on another device' : 'in another tab'} while you were writing here.
            </p>
            <div className="conflict-choice-list">
              <button className="conflict-choice is-recommended" type="button" onClick={() => void keepLocalConflict()}>
                <strong>Keep what’s on this screen</strong>
                <span>It replaces the other version.</span>
              </button>
              <button className="conflict-choice" type="button" onClick={reloadCloudConflict}>
                <strong>Use the other version</strong>
                <span>Your unsaved edits on this screen are dropped.</span>
              </button>
            </div>
            <footer>
              <button className="secondary-button" type="button" onClick={() => setConflictReviewOpen(false)} autoFocus>Decide later</button>
            </footer>
          </section>
        </ModalShell>
      )}

      {toast && (
        <div className="toast" role="status">
          <Check aria-hidden="true" />
          <span>{toast.message}</span>
          {toast.onAction && toast.actionLabel && (
            <button className="toast-action" type="button" onClick={() => {
              toast.onAction?.();
              setToast(undefined);
            }}>{toast.actionLabel}</button>
          )}
        </div>
      )}
    </main>
  );
}
