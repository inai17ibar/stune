import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  PLAYBACK_CACHE_DIR_NAME,
  getPlaybackCacheDir,
  assertPlaybackCacheDir,
  clearPlaybackCache,
  preparePlaybackCacheDir,
  removePlaybackCacheSync,
} from '../playbackCache';

let tmpRoot: string;
let cacheDir: string;

beforeEach(async () => {
  tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stune-playback-test-'));
  cacheDir = getPlaybackCacheDir(tmpRoot);
});

afterEach(async () => {
  await fs.promises.rm(tmpRoot, { recursive: true, force: true }).catch(() => { /* ignore */ });
  vi.restoreAllMocks();
});

async function writeCacheFile(name: string, content = 'audio'): Promise<string> {
  await fs.promises.mkdir(cacheDir, { recursive: true });
  const fp = path.join(cacheDir, name);
  await fs.promises.writeFile(fp, content);
  return fp;
}

const exists = (p: string) => fs.promises.access(p).then(() => true).catch(() => false);

describe('getPlaybackCacheDir', () => {
  it('points at stune-playback under the temp root', () => {
    expect(getPlaybackCacheDir('/tmp')).toBe(path.join('/tmp', 'stune-playback'));
  });

  it('defaults to the OS temp dir', () => {
    expect(getPlaybackCacheDir()).toBe(path.join(os.tmpdir(), PLAYBACK_CACHE_DIR_NAME));
  });
});

describe('assertPlaybackCacheDir', () => {
  it('accepts the playback cache directory', () => {
    expect(() => assertPlaybackCacheDir(cacheDir)).not.toThrow();
  });

  it('rejects relative paths', () => {
    expect(() => assertPlaybackCacheDir('stune-playback')).toThrow();
  });

  it('rejects empty / non-string input', () => {
    expect(() => assertPlaybackCacheDir('')).toThrow();
    expect(() => assertPlaybackCacheDir(undefined)).toThrow();
  });

  it('refuses directories that are not named stune-playback', () => {
    expect(() => assertPlaybackCacheDir('/')).toThrow();
    expect(() => assertPlaybackCacheDir(os.homedir())).toThrow();
    expect(() => assertPlaybackCacheDir('/tmp')).toThrow();
    expect(() => assertPlaybackCacheDir('/Users/me/Music')).toThrow();
  });
});

describe('clearPlaybackCache', () => {
  it('removes previously downloaded temp files', async () => {
    const a = await writeCacheFile('song.flac');
    const b = await writeCacheFile('other.dsf');

    const removed = await clearPlaybackCache(cacheDir);

    expect(removed).toBe(2);
    expect(await exists(a)).toBe(false);
    expect(await exists(b)).toBe(false);
    // ディレクトリ自体は残す
    expect(await exists(cacheDir)).toBe(true);
  });

  it('removes nested directories too', async () => {
    await fs.promises.mkdir(path.join(cacheDir, 'sub'), { recursive: true });
    await fs.promises.writeFile(path.join(cacheDir, 'sub', 'nested.mp3'), 'x');

    const removed = await clearPlaybackCache(cacheDir);

    expect(removed).toBe(1);
    expect(await exists(path.join(cacheDir, 'sub'))).toBe(false);
  });

  it('is a no-op when the directory does not exist', async () => {
    await expect(clearPlaybackCache(cacheDir)).resolves.toBe(0);
  });

  it('refuses to clear a directory outside the playback cache', async () => {
    await expect(clearPlaybackCache(tmpRoot)).rejects.toThrow();
    expect(await exists(tmpRoot)).toBe(true);
  });
});

describe('preparePlaybackCacheDir', () => {
  it('creates the directory when missing', async () => {
    const dir = await preparePlaybackCacheDir(cacheDir);

    expect(dir).toBe(cacheDir);
    expect(await exists(cacheDir)).toBe(true);
  });

  it('deletes the previous download before the next one', async () => {
    const stale = await writeCacheFile('previous.flac');

    await preparePlaybackCacheDir(cacheDir);

    expect(await exists(stale)).toBe(false);
    expect(await fs.promises.readdir(cacheDir)).toEqual([]);
  });

  it('leaves the directory usable for a new download', async () => {
    await writeCacheFile('previous.flac');
    await preparePlaybackCacheDir(cacheDir);

    const next = path.join(cacheDir, 'next.flac');
    await fs.promises.writeFile(next, 'new');

    expect(await exists(next)).toBe(true);
    expect(await fs.promises.readdir(cacheDir)).toEqual(['next.flac']);
  });
});

describe('removePlaybackCacheSync', () => {
  it('removes the whole directory', async () => {
    await writeCacheFile('song.flac');

    removePlaybackCacheSync(cacheDir);

    expect(await exists(cacheDir)).toBe(false);
  });

  it('does not throw when the directory is absent', () => {
    expect(() => removePlaybackCacheSync(cacheDir)).not.toThrow();
  });

  it('refuses paths outside the playback cache', async () => {
    expect(() => removePlaybackCacheSync(tmpRoot)).toThrow();
    expect(await exists(tmpRoot)).toBe(true);
  });
});

// ===== main.ts / renderer の結線 (#24) =====

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf-8');

describe('playback cache wiring', () => {
  it('main.ts builds the temp dir through playbackCache instead of ad-hoc mkdir', () => {
    const main = read('electron/main.ts');
    expect(main).toMatch(/preparePlaybackCacheDir\(/);
    // 直書きの os.tmpdir()/stune-playback は残っていないこと
    expect(main).not.toMatch(/'stune-playback'/);
  });

  it('main.ts removes the playback cache on will-quit', () => {
    const main = read('electron/main.ts');
    expect(main).toMatch(/app\.on\(\s*'will-quit'/);
    expect(main).toMatch(/removePlaybackCacheSync\(/);
  });

  it('exposes a cleanup channel for stopping playback', () => {
    const main = read('electron/main.ts');
    const preload = read('electron/preload.ts');
    const globalDts = read('src/global.d.ts');
    expect(main).toMatch(/handleTrusted\(\s*'mtp-clear-playback-cache'/);
    expect(preload).toMatch(/mtp-clear-playback-cache/);
    expect(globalDts).toMatch(/mtpClearPlaybackCache/);
  });

  it('DeviceView cleans up the temp file when playback stops', () => {
    const view = read('src/components/DeviceView.tsx');
    const stopFn = view.slice(view.indexOf('const stopMtpPlayback'), view.indexOf('const handleMtpPlay'));
    expect(stopFn).toMatch(/mtpClearPlaybackCache/);
  });
});
