// Repro: scanDevice() falls back to the volume root when the device has no
// MUSIC/Music/music folder (library.ts:88-104), so DeviceView lists those
// tracks with checkboxes and a delete button — but delete-device-tracks only
// allows MUSIC/Music/music roots (main.ts:373-381), so every delete fails.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  frame: { url: 'http://localhost:5173/' },
  contents: null as any,
  devices: [] as any[],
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
vi.mock('../services/device', () => ({
  watchDevices: vi.fn(), getConnectedWalkman: async () => state.devices, refreshDevices: vi.fn(),
}));
vi.mock('../services/libraryDb', () => ({
  loadLibraryDb: async () => ({ version: 1, libraryPaths: [], masterFolder: '', lastScanned: '', tracks: {} }),
  saveLibraryDb: vi.fn(), dbToLibrary: (db: any) => db, scanFolderIntoDb: vi.fn(),
  removeFolderFromDb: vi.fn(), updateTrackCustomMeta: vi.fn(), getLibraryDbLoadError: () => null,
}));
beforeAll(async () => { await import('../main'); });
const event = () => ({ sender: state.contents, senderFrame: state.frame });

describe('deleting tracks on a device without a MUSIC folder', () => {
  it('deletes a track that scanDevice listed from the volume root', async () => {
    // e.g. a volume named "SONY" / "WALKMAN_SD" whose music sits at the root
    const mount = await fs.mkdtemp(path.join(os.tmpdir(), 'stune-SONY-'));
    try {
      state.devices = [{ name: 'SONY', mountPath: mount }];
      const album = path.join(mount, 'Artist', 'Album');
      await fs.mkdir(album, { recursive: true });
      const song = path.join(album, '01 a.flac');
      await fs.writeFile(song, 'audio');

      // scanDevice() lists this file (musicPath === mount), DeviceView offers 🗑
      const { scanDevice } = await import('../services/library');
      expect((await scanDevice(mount)).tracks.map((t: any) => t.filePath)).toEqual([song]);

      const result = await state.handlers.get('delete-device-tracks')!(event(), {
        mountPath: mount, filePaths: [song],
      });
      expect(result.errors).toEqual([]);
      expect(result.deletedCount).toBe(1);
      await expect(fs.stat(song)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      state.devices = [];
      await fs.rm(mount, { recursive: true, force: true });
    }
  });
});
