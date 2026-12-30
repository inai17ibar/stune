// Repro (2/2): the stale device-track selection is transferred back onto the
// device, because copy-tracks-structured falls back to Unknown Artist/Album for
// paths that are not in the library DB.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  frame: { url: 'http://localhost:5173/' },
  contents: null as any,
  db: { version: 1, libraryPaths: [] as string[], masterFolder: '', lastScanned: '', tracks: {} as Record<string, any> },
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, whenReady: () => Promise.resolve(), on: vi.fn(), getPath: () => os.tmpdir() },
  BrowserWindow: class {
    webContents = state.contents = { mainFrame: state.frame, on: vi.fn(), setWindowOpenHandler: vi.fn(), send: vi.fn() };
    on = vi.fn(); loadURL = vi.fn(); loadFile = vi.fn();
  },
  ipcMain: { handle: (name: string, fn: any) => state.handlers.set(name, fn) },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  shell: { openExternal: vi.fn() }, dialog: {}, session: {}, net: {},
}));
vi.mock('../services/device', () => ({ watchDevices: vi.fn(), getConnectedWalkman: async () => [], refreshDevices: vi.fn() }));
vi.mock('../services/libraryDb', () => ({
  loadLibraryDb: async () => state.db, saveLibraryDb: vi.fn(), dbToLibrary: (db: any) => db,
  scanFolderIntoDb: vi.fn(), removeFolderFromDb: vi.fn(), updateTrackCustomMeta: vi.fn(), getLibraryDbLoadError: () => null,
}));
beforeAll(async () => { await import('../main'); });
const event = () => ({ sender: state.contents, senderFrame: state.frame });

describe('transferring a path that is not a library track', () => {
  it('does not copy a device file back onto the device as Unknown Artist/Unknown Album', async () => {
    const mount = await fs.mkdtemp(path.join(os.tmpdir(), 'stune-walkman-'));
    try {
      const src = path.join(mount, 'MUSIC', 'Artist', 'Album');
      await fs.mkdir(src, { recursive: true });
      const song = path.join(src, '01 a.flac');
      await fs.writeFile(song, 'audio');
      // selectedTracks still holds the device path; the library DB knows nothing about it
      const result = await state.handlers.get('copy-tracks-structured')!(event(), {
        sourcePaths: [song], deviceMountPath: mount,
      });
      const junk = path.join(mount, 'MUSIC', 'Unknown Artist', 'Unknown Album', '01 a.flac');
      expect(result.copiedCount).toBe(0);
      await expect(fs.stat(junk)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await fs.rm(mount, { recursive: true, force: true }); }
  });
});
