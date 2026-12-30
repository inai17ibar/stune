// Repro: MTP ブラウザのフォルダカードにある 🗑 ボタン（DeviceView.tsx:840-850）が
// 必ず失敗する。renderer はフォルダの fullPath をそのまま delete-device-tracks に
// 渡すが、main の validateMtpDeletion が音声拡張子を必須にしているため例外になる。
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as os from 'os';

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  frame: { url: 'http://localhost:5173/' },
  contents: null as any,
  deleteCalls: [] as Array<{ storageId: string; paths: string[] }>,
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
  watchDevices: vi.fn(),
  getConnectedWalkman: async () => [{ name: 'WALKMAN (内蔵)', mountPath: 'mtp://65537', isMtp: true }],
  refreshDevices: vi.fn(),
}));
vi.mock('../services/libraryDb', () => ({
  loadLibraryDb: async () => ({ version: 1, libraryPaths: [], masterFolder: '', lastScanned: '', tracks: {} }),
  saveLibraryDb: vi.fn(), dbToLibrary: (db: any) => db, scanFolderIntoDb: vi.fn(),
  removeFolderFromDb: vi.fn(), updateTrackCustomMeta: vi.fn(), getLibraryDbLoadError: () => null,
}));
vi.mock('../services/mtp', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/mtp')>(),
  mtpDeleteFiles: async (storageId: string, paths: string[]) => {
    state.deleteCalls.push({ storageId, paths });
    return { success: true, deletedCount: paths.length };
  },
  scanMtpDevice: async () => ({ name: 'WALKMAN', mountPath: 'mtp://65537', tracks: [], albums: [] }),
}));

beforeAll(async () => { await import('../main'); });
const event = () => ({ sender: state.contents, senderFrame: state.frame });

describe('MTP browser folder delete button', () => {
  it('deletes the folder the user confirmed in the MTP browser', async () => {
    const handler = state.handlers.get('delete-device-tracks')!;
    // DeviceView: handleMtpDeleteSelected_paths([f.fullPath]) for a folder card
    const result = await handler(event(), {
      mountPath: 'mtp://65537',
      filePaths: ['/MUSIC/Artist/Album'],
    });
    expect(result.errors).toEqual([]);
    expect(result.success).toBe(true);
    expect(state.deleteCalls).toEqual([{ storageId: '65537', paths: ['/MUSIC/Artist/Album'] }]);
  });
});
