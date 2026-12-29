import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

const shared = vi.hoisted(() => {
  const COVER_BYTES = 200 * 1024;
  return {
    COVER_BYTES,
    readTrackMetadata: vi.fn(async (filePath: string) => ({
      filePath,
      fileName: filePath.split('/').pop()!,
      title: filePath.split('/').pop()!.replace(/\.[^.]+$/, ''),
      artist: 'Artist',
      album: 'Album',
      albumArtist: 'Artist',
      year: 2024,
      trackNumber: 1,
      discNumber: 1,
      genre: 'Rock',
      duration: 240,
      bitrate: 987000,
      sampleRate: 44100,
      format: 'FLAC',
      fileSize: 41234567,
      coverArt:
        'data:image/jpeg;base64,' + Buffer.alloc(COVER_BYTES, 0xab).toString('base64'),
    })),
  };
});

vi.mock('../metadata', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metadata')>()),
  readTrackMetadata: shared.readTrackMetadata,
}));

import { scanDevice, removeTracksFromDeviceSnapshot, clearDeviceScanCache } from '../library';

const dirs: string[] = [];

afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
  shared.readTrackMetadata.mockClear();
  clearDeviceScanCache();
});

async function makeDevice(trackCount: number): Promise<string> {
  const mount = await fs.mkdtemp(path.join(os.tmpdir(), 'stune-devscale-'));
  dirs.push(mount);
  const album = path.join(mount, 'MUSIC', 'Artist', 'Album');
  await fs.mkdir(album, { recursive: true });
  for (let i = 0; i < trackCount; i++) {
    await fs.writeFile(path.join(album, `${String(i + 1).padStart(2, '0')} song.flac`), 'audio');
  }
  return mount;
}

describe('scanDevice payload (audit: scale)', () => {
  it('re-reads metadata for every file on every scan (no mtime cache)', async () => {
    const mount = await makeDevice(40);

    await scanDevice(mount);
    const firstScan = shared.readTrackMetadata.mock.calls.length;
    await scanDevice(mount);
    const secondScan = shared.readTrackMetadata.mock.calls.length - firstScan;

    console.log(`[scanDevice] metadata parses: 1st scan=${firstScan} 2nd scan=${secondScan}`);

    expect(firstScan).toBe(40);
    // Nothing changed on disk, so a second scan should parse nothing
    // (scanFolderIntoDb skips unchanged mtimes; scanDevice has no such cache).
    expect(secondScan).toBe(0);
  });

  it('re-parses only the files whose contents changed', async () => {
    const mount = await makeDevice(10);
    const changed = path.join(mount, 'MUSIC', 'Artist', 'Album', '03 song.flac');

    await scanDevice(mount);
    shared.readTrackMetadata.mockClear();

    // Different size (and mtime) => this one file must be parsed again.
    await fs.writeFile(changed, 'audio-but-longer');
    await scanDevice(mount);

    expect(shared.readTrackMetadata.mock.calls.map((c) => c[0])).toEqual([changed]);
  });

  it('reports scan progress so the UI can show N / M', async () => {
    const mount = await makeDevice(10);
    const events: Array<{ current: number; total: number }> = [];

    await scanDevice(mount, { onProgress: (current, total) => events.push({ current, total }) });

    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.total === 10)).toBe(true);
    expect(events[events.length - 1]).toEqual({ current: 10, total: 10 });
    // Monotonically non-decreasing
    for (let i = 1; i < events.length; i++) {
      expect(events[i].current).toBeGreaterThanOrEqual(events[i - 1].current);
    }
  });

  it('drops deleted tracks from the snapshot without re-parsing the device', async () => {
    const mount = await makeDevice(20);
    const gone = path.join(mount, 'MUSIC', 'Artist', 'Album', '05 song.flac');

    const before = await scanDevice(mount);
    expect(before.tracks).toHaveLength(20);
    shared.readTrackMetadata.mockClear();

    await fs.rm(gone);
    const after = await removeTracksFromDeviceSnapshot(mount, [gone]);

    expect(shared.readTrackMetadata).not.toHaveBeenCalled();
    expect(after.tracks).toHaveLength(19);
    expect(after.tracks.some((t: any) => t.filePath === gone)).toBe(false);
    expect(after.albums.reduce((n: number, a: any) => n + a.tracks.length, 0)).toBe(19);
  });

  it('returns null from the snapshot helper when the device was never scanned', async () => {
    const mount = await makeDevice(1);
    expect(await removeTracksFromDeviceSnapshot(mount, [])).toBeNull();
  });
});
