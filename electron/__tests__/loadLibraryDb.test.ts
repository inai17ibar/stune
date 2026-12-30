// 曲が0件のライブラリ DB でも、登録フォルダ・マスターフォルダが renderer に渡ること (#27)。
// null を返すと App.tsx が setLibrary せず、Sidebar から登録フォルダ・Rescan が消える。
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as os from 'os';

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  frame: { url: 'http://localhost:5173/' },
  contents: null as any,
  db: {
    version: 1,
    libraryPaths: [] as string[],
    masterFolder: '',
    lastScanned: '2026-01-01T00:00:00.000Z',
    tracks: {} as Record<string, any>,
  },
  loadError: null as any,
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, whenReady: () => Promise.resolve(), on: vi.fn(), getPath: () => os.tmpdir() },
  BrowserWindow: class {
    webContents = state.contents = {
      mainFrame: state.frame,
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      send: vi.fn(),
    };
    on = vi.fn();
    loadURL = vi.fn();
    loadFile = vi.fn();
  },
  ipcMain: { handle: (name: string, fn: any) => state.handlers.set(name, fn) },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: {},
  session: {},
  net: {},
}));
vi.mock('../services/device', () => ({
  watchDevices: vi.fn(),
  getConnectedWalkman: async () => [],
  refreshDevices: vi.fn(),
}));
vi.mock('../services/libraryDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/libraryDb')>();
  return {
    ...actual,
    loadLibraryDb: async () => state.db,
    saveLibraryDb: vi.fn(),
    scanFolderIntoDb: vi.fn(),
    removeFolderFromDb: vi.fn(),
    updateTrackCustomMeta: vi.fn(),
    getLibraryDbLoadError: () => state.loadError,
  };
});

beforeAll(async () => {
  await import('../main');
});

const event = () => ({ sender: state.contents, senderFrame: state.frame });
const loadLibraryDb = () => state.handlers.get('load-library-db')!(event());

beforeEach(() => {
  state.db.libraryPaths = [];
  state.db.masterFolder = '';
  state.db.tracks = {};
  state.loadError = null;
});

describe('load-library-db', () => {
  it('returns the library (not null) when the DB has folders but no tracks', async () => {
    state.db.libraryPaths = ['/Volumes/External/Music'];
    state.db.masterFolder = '/Users/me/Music/sTunes';

    const library = await loadLibraryDb();

    expect(library).not.toBeNull();
    expect(library.libraryPaths).toEqual(['/Volumes/External/Music']);
    expect(library.masterFolder).toBe('/Users/me/Music/sTunes');
    expect(library.tracks).toEqual([]);
    expect(library.albums).toEqual([]);
  });

  it('returns the library even when nothing is registered at all', async () => {
    state.db.masterFolder = '/Users/me/Music/sTunes';

    const library = await loadLibraryDb();

    expect(library).not.toBeNull();
    expect(library.libraryPaths).toEqual([]);
    expect(library.masterFolder).toBe('/Users/me/Music/sTunes');
    expect(library.tracks).toEqual([]);
  });

  it('keeps reporting a DB load error alongside the library', async () => {
    state.loadError = { message: '読み込めませんでした', quarantinedTo: null, saveBlocked: true, reason: 'parse' };
    state.db.libraryPaths = ['/Volumes/External/Music'];

    const library = await loadLibraryDb();

    expect(library.dbLoadError.message).toBe('読み込めませんでした');
    expect(library.libraryPaths).toEqual(['/Volumes/External/Music']);
  });

  it('still returns tracks when the DB has them', async () => {
    state.db.libraryPaths = ['/music'];
    state.db.tracks['/music/a.mp3'] = {
      filePath: '/music/a.mp3',
      fileName: 'a.mp3',
      album: 'A',
      artist: 'X',
      albumArtist: 'X',
      fileSize: 10,
      coverArt: null,
    };

    const library = await loadLibraryDb();

    expect(library.tracks).toHaveLength(1);
    expect(library.albums).toHaveLength(1);
  });
});
