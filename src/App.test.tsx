import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { NoteRecord, NotesSyncApi } from './types';
import { useNotesSync } from './useNotesSync';

vi.mock('./useNotesSync', () => ({ useNotesSync: vi.fn() }));

const mockedUseNotesSync = vi.mocked(useNotesSync);

function makeNote(overrides: Partial<NoteRecord> = {}): NoteRecord {
  return {
    id: 'note-1',
    title: 'Swipe me',
    content: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep this thought.' }] }] }),
    contentText: 'Keep this thought.',
    richBackup: '',
    format: 'rich',
    folderId: 'inbox',
    labels: [],
    pinned: false,
    revision: 0,
    createdAt: '2026-07-22T12:00:00.000Z',
    updatedAt: '2026-07-22T12:00:00.000Z',
    ...overrides,
  };
}

function useMockSync(notes: NoteRecord[], notesReady = true) {
  const api = {
    authStatus: 'signed-in',
    user: {
      uid: 'owner-one',
      displayName: 'Test User',
      email: 'user.one@example.com',
      emailVerified: true,
    } as User,
    notes,
    notesReady,
    folders: [],
    settings: {
      theme: 'system',
      smartFormatting: true,
      updatedAt: '2026-07-22T12:00:00.000Z',
    },
    syncStatus: 'synced',
    lastSyncedAt: '2026-07-22T12:00:00.000Z',
    error: undefined,
    authError: undefined,
    signIn: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    createNote: vi.fn(async () => 'new-note'),
    updateNote: vi.fn(async () => undefined),
    setNoteTrashed: vi.fn(async (
      _id: string,
      _trashed: boolean,
      expectedRevision: number,
    ) => expectedRevision + 1),
    retrySync: vi.fn(),
    createFolder: vi.fn(async (_name: string, _color?: string) => 'new-folder'),
    updateFolder: vi.fn(async () => undefined),
    updateSettings: vi.fn(async () => undefined),
  } satisfies NotesSyncApi;

  mockedUseNotesSync.mockReturnValue(api);
  return api;
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  clientX: number,
  clientY: number,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    button: 0,
    cancelable: true,
    clientX,
    clientY,
  });
  Object.defineProperties(event, {
    pointerId: { value: 7 },
    pointerType: { value: 'touch' },
  });
  fireEvent(target, event);
}

beforeEach(() => {
  window.localStorage.clear();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    })),
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('Trash interactions', () => {
  it('moves a live note to Trash only after a committed left swipe', async () => {
    const api = useMockSync([makeNote()]);
    render(<App />);

    const foreground = screen.getByRole('listitem').querySelector('.note-row-foreground');
    expect(foreground).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Move Swipe me to Trash' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete Swipe me permanently/ })).not.toBeInTheDocument();

    dispatchPointer(foreground!, 'pointerdown', 104, 40);
    dispatchPointer(foreground!, 'pointermove', 70, 42);
    dispatchPointer(foreground!, 'pointerup', 70, 42);
    expect(api.setNoteTrashed).not.toHaveBeenCalled();

    dispatchPointer(foreground!, 'pointerdown', 104, 40);
    dispatchPointer(foreground!, 'pointermove', 12, 42);
    dispatchPointer(foreground!, 'pointerup', 12, 42);

    await waitFor(() => {
      expect(api.setNoteTrashed).toHaveBeenCalledWith('note-1', true, 0);
    });
  });

  it('keeps trashed notes recoverable without exposing permanent deletion', async () => {
    const trashedNote = makeNote({
      id: 'trashed-note',
      title: 'Trashed thought',
      revision: 3,
      deleted: true,
      deletedAt: '2026-07-22T13:00:00.000Z',
    });
    const api = useMockSync([trashedNote]);
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: /^Trash/ }));
    const restoreButton = await screen.findByRole('button', { name: 'Restore Trashed thought' });
    expect(screen.queryByRole('button', { name: /permanently/i })).not.toBeInTheDocument();
    fireEvent.click(restoreButton);

    await waitFor(() => {
      expect(api.setNoteTrashed).toHaveBeenCalledWith('trashed-note', false, 3);
    });
  });
});

describe('Editor', () => {
  it('selects the first desktop note and opens the editor without blanking the app', async () => {
    useMockSync([makeNote()]);
    const { container } = render(<App />);

    // A torn-down Tiptap editor (React StrictMode / Suspense reveal) used to
    // throw during mount and, with no error boundary, unmount the whole app to
    // a blank screen. The editor must mount instead.
    await waitFor(() => {
      expect(container.querySelector('.rich-text-editor')).not.toBeNull();
    });
    expect(screen.queryByLabelText('Note title')).not.toBeInTheDocument();
    expect(container.querySelector('.rich-text-editor__prose')).toHaveTextContent('Keep this thought.');
  });

  it('creates inside the current label as plain text and focuses the writing surface', async () => {
    const planningNote = makeNote({ labels: ['Planning'] });
    const api = useMockSync([planningNote]);
    const { container, rerender } = render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Planning 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a new note' }));

    await waitFor(() => {
      expect(api.createNote).toHaveBeenCalledWith(expect.objectContaining({
        title: '',
        folderId: 'inbox',
        labels: ['Planning'],
        pinned: false,
        format: 'plain',
      }));
    });

    api.notes = [...api.notes, makeNote({
      id: 'new-note',
      title: '',
      content: '',
      contentText: '',
      format: 'plain',
      labels: ['Planning'],
    })];
    rerender(<App />);

    const writingSurface = await waitFor(() => {
      const surface = container.querySelector<HTMLElement>('.rich-text-editor__surface--plain textarea');
      expect(surface).not.toBeNull();
      return surface!;
    });
    await waitFor(() => expect(writingSurface).toHaveFocus());
  });
});

describe('Workspace usability', () => {
  it('distinguishes notes loading from a truly empty workspace', () => {
    useMockSync([], false);
    render(<App />);

    expect(screen.getByRole('status', { name: 'Loading notes' })).toBeInTheDocument();
    expect(screen.queryByText('No notes here yet')).not.toBeInTheDocument();
  });

  it('matches every search term across title and note body', async () => {
    useMockSync([
      makeNote({
        id: 'match',
        title: 'Trip checklist',
        content: 'Pack the charger',
        contentText: 'Pack the charger',
        format: 'plain',
      }),
      makeNote({
        id: 'miss',
        title: 'Trip ideas',
        content: 'Book a museum',
        contentText: 'Book a museum',
        format: 'plain',
      }),
    ]);
    const { container } = render(<App />);

    await waitFor(() => expect(container.querySelectorAll('.note-row')).toHaveLength(2));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search notes' }), {
      target: { value: 'trip charger' },
    });

    await waitFor(() => {
      const titles = Array.from(container.querySelectorAll('.note-row-top strong'))
        .map((title) => title.textContent);
      expect(titles).toEqual(['Trip checklist']);
    });
  });

  it('keeps dialog focus stable while typing', async () => {
    useMockSync([makeNote()]);
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: /Quick note/ }));
    const capture = screen.getByRole('textbox', { name: 'Quick note' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    fireEvent.change(capture, { target: { value: 'Remember milk' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(focus).not.toHaveBeenCalled();
    expect(capture).toHaveValue('Remember milk');
    focus.mockRestore();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    const folderName = screen.getByLabelText('Folder name');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const focusAgain = vi.spyOn(HTMLElement.prototype, 'focus');
    fireEvent.change(folderName, { target: { value: 'Travel' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(focusAgain).not.toHaveBeenCalled();
    expect(folderName).toHaveValue('Travel');
    focusAgain.mockRestore();
  });

  it('creates folders with the selected color', async () => {
    const api = useMockSync([]);
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'Ideas' } });
    fireEvent.click(screen.getByRole('button', { name: 'moss folder color' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));

    await waitFor(() => {
      expect(api.createFolder).toHaveBeenCalledWith('Ideas', 'moss');
    });
  });

  it('hides the folders and the note list together', async () => {
    useMockSync([makeNote()]);
    const { container } = render(<App />);

    const shell = container.querySelector('.app-shell');
    expect(shell).not.toHaveClass('list-collapsed', 'sidebar-collapsed');
    fireEvent.click(screen.getByRole('button', { name: 'Hide panels' }));
    expect(shell).toHaveClass('list-collapsed', 'sidebar-collapsed', 'panels-hidden');
    expect(screen.getByRole('button', { name: 'Show panels' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show panels' }));
    expect(shell).not.toHaveClass('list-collapsed', 'sidebar-collapsed', 'panels-hidden');
  });
});


describe('Note names and writing tools', () => {
  it('renames from the sidebar without changing the body and preserves the name while writing', async () => {
    const api = useMockSync([makeNote({ format: 'plain', content: 'Keep this thought.' })]);
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename Swipe me' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note name' }), { target: { value: 'My notebook' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(api.updateNote).toHaveBeenCalledWith('note-1', { title: 'My notebook' }, 0));
    const body = await screen.findByRole('textbox', { name: 'Plain text note' });
    expect(body).toHaveValue('Keep this thought.');
    fireEvent.change(body, { target: { value: 'Updated writing' } });
    fireEvent.blur(body);
    await waitFor(() => expect(api.updateNote).toHaveBeenLastCalledWith('note-1', {
      content: 'Updated writing', contentText: 'Updated writing', format: 'plain',
    }, 1));
  });

  it('opens rename with F2 and cancels without saving', async () => {
    const api = useMockSync([makeNote()]);
    const { container } = render(<App />);
    fireEvent.keyDown(container.querySelector('.note-row-select')!, { key: 'F2' });
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Note name' })).toHaveFocus());
    fireEvent.change(screen.getByRole('textbox', { name: 'Note name' }), { target: { value: 'Discard this name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Rename note' })).not.toBeInTheDocument();
    expect(api.updateNote).not.toHaveBeenCalled();
  });

  it('duplicates the latest body, formatting backup, folder, and labels', async () => {
    const original = makeNote({ format: 'plain', content: 'Original body', richBackup: '<p><strong>Original body</strong></p>', labels: ['Planning'], pinned: true });
    const api = useMockSync([original]);
    render(<App />);
    const body = await screen.findByRole('textbox', { name: 'Plain text note' });
    fireEvent.change(body, { target: { value: 'Newest draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Note details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate note' }));
    await waitFor(() => expect(api.createNote).toHaveBeenCalledWith({
      title: 'Swipe me (copy)', content: 'Newest draft', contentText: 'Newest draft',
      richBackup: original.richBackup, format: 'plain', folderId: 'inbox', labels: ['Planning'], pinned: true,
    }));
    expect(api.setNoteTrashed).not.toHaveBeenCalled();
  });

  it('creates one note when New note is pressed twice before the first save finishes', async () => {
    let resolveCreate: (id: string) => void = () => undefined;
    const api = useMockSync([]);
    api.createNote.mockImplementation(() => new Promise<string>((resolve) => {
      resolveCreate = resolve;
    }));
    render(<App />);
    const create = screen.getByRole('button', { name: 'Create a new note' });
    fireEvent.click(create);
    fireEvent.click(create);
    expect(api.createNote).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveCreate('created-note');
    });
  });

  it('copies an image note by its picture name', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    useMockSync([makeNote({
      title: 'Sketch',
      content: JSON.stringify({
        type: 'doc',
        content: [{ type: 'image', attrs: { src: 'data:image/png;base64,AAAA', alt: 'Field sketch' } }],
      }),
      contentText: '',
    })]);
    render(<App />);
    expect(screen.getByText('Field sketch')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search notes' }), {
      target: { value: 'harbor' },
    });
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search notes' }), {
      target: { value: 'field sketch' },
    });
    expect(screen.getByRole('listitem')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy note' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Field sketch'));
  });

  it('keeps retry usable while the phone editor is open', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('max-width: 820px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    const api = useMockSync([makeNote()]);
    const sync = api as NotesSyncApi;
    sync.error = 'Could not save this note.';
    sync.syncStatus = 'error';
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /^Swipe me/ }));
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.closest('.sync-error-banner')).not.toHaveAttribute('aria-hidden');
    expect(retry.closest('.sync-error-banner')?.hasAttribute('inert')).toBe(false);
    fireEvent.click(retry);
    expect(sync.retrySync).toHaveBeenCalled();
  });

  it('copies only the body, leaving the sidebar name out', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    useMockSync([makeNote()]);
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy note' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Keep this thought.'));
  });

  it('toggles both left panels from the keyboard and keeps the writing tools', async () => {
    useMockSync([makeNote()]);
    const { container } = render(<App />);
    fireEvent.keyDown(window, { key: 'f', metaKey: true, shiftKey: true });
    expect(container.querySelector('main')).toHaveClass('sidebar-collapsed', 'list-collapsed', 'panels-hidden');
    expect(await screen.findByRole('combobox', { name: 'Paragraph style' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Plain text' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'f', metaKey: true, shiftKey: true });
    expect(container.querySelector('main')).not.toHaveClass('sidebar-collapsed', 'list-collapsed', 'panels-hidden');
  });

  it('gives someone without an account a notebook in this browser', async () => {
    const api = useMockSync([]);
    mockedUseNotesSync.mockReturnValue({ ...api, authStatus: 'signed-out', user: null });
    const { container } = render(<App />);

    expect(screen.getByRole('button', { name: 'Owner sign-in' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start writing' }));

    const writing = await screen.findByRole('textbox', { name: 'Plain text note' });
    fireEvent.change(writing, { target: { value: 'Grocery list\nMilk' } });
    await waitFor(() => expect(container.querySelector('.note-row strong')).toHaveTextContent('Grocery list'));
    expect(container.querySelector('.note-preview')).toHaveTextContent('Milk');
    expect(api.createNote).not.toHaveBeenCalled();

    // Deleting for good is only offered for notes kept in this browser.
    await waitFor(() => expect(container.querySelector('.inline-sync')).not.toHaveTextContent('Saving'));
    fireEvent.click(screen.getByRole('button', { name: 'Move Grocery list to Trash' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Trash 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Empty Trash' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }));
    expect(await screen.findByText('Trash is empty')).toBeInTheDocument();
  });

  it('keeps a saved note editable after a quick note is added on a phone', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('820'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      })),
    });
    const api = useMockSync([]);
    mockedUseNotesSync.mockReturnValue({ ...api, authStatus: 'signed-out', user: null });
    window.localStorage.setItem('notes.keep-in-browser', 'yes');
    const { container } = render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Folders' }));
    fireEvent.click(screen.getByRole('button', { name: /^Quick note/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Quick note' }), { target: { value: 'Dentist at 9:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));

    await screen.findByRole('textbox', { name: 'Plain text note' });
    expect(screen.queryByRole('dialog', { name: 'Quick note' })).not.toBeInTheDocument();
    expect(container.querySelector<HTMLElement>('.editor-panel')?.inert).toBeFalsy();
    expect(container.querySelector<HTMLElement>('.sidebar')?.getAttribute('aria-hidden')).toBe('true');
  });
});
