import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

// metadata.ts turns the first embedded picture into
//   `data:<mime>;base64,<entire picture>`   (metadata.ts:107-112)
// The real parser cannot run under vitest (`new Function('return import(...)')`
// has no dynamic-import callback), so this mock reproduces that exact shape.
const shared = vi.hoisted(() => {
  const COVER_BYTES = 200 * 1024; // a modest 200 KB album jacket
  return {
    COVER_BYTES,
    userData: '', // per-test temp dir, set in beforeEach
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

// Point covers/ at a directory this test owns, so cleanup can never reach the
// app's real `{userData}/covers`.
vi.mock('electron', () => ({
  app: { getPath: () => shared.userData },
}));

import { scanDevice } from '../library';

const dirs: string[] = [];

beforeEach(async () => {
  shared.userData = await fs.mkdtemp(path.join(os.tmpdir(), 'stune-devscale-userdata-'));
  dirs.push(shared.userData);
});

afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
  // mockReset restores the implementation passed to vi.fn() (vitest 3+)
  shared.readTrackMetadata.mockReset();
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
  it('does not embed base64 image data in the per-track device payload', async () => {
    const mount = await makeDevice(40);
    const device = await scanDevice(mount);

    expect(device.tracks).toHaveLength(40);

    const dataUriTracks = device.tracks.filter(
      (t: any) => typeof t.coverArt === 'string' && t.coverArt.startsWith('data:')
    );
    const coverChars = device.tracks[0].coverArt.length;

    console.log(
      `[scanDevice] tracks=${device.tracks.length}, ` +
        `tracks carrying a base64 cover=${dataUriTracks.length}, ` +
        `coverArt=${(coverChars / 1024).toFixed(0)} KB of chars per track ` +
        `for a ${shared.COVER_BYTES / 1024} KB jacket ` +
        `(~${((coverChars * 2) / 1024).toFixed(0)} KB per track in memory as UTF-16, ` +
        `and the same again after the IPC clone)`
    );

    // libraryDb.ts solves this by writing the picture to covers/<hash>.jpg and
    // sending a `stune-cover://` URL instead (libraryDb.ts:80-114). scanDevice
    // must not ship the bytes themselves: the whole array crosses IPC on every
    // `scan-device` call and is then kept in the renderer store.
    expect(dataUriTracks).toHaveLength(0);
  });

  it('writes the jacket to a covers file and ships a resolvable stune-cover:// URL', async () => {
    const mount = await makeDevice(3);
    const device = await scanDevice(mount);

    // Every track, and the album DeviceView renders (DeviceView.tsx:570-576),
    // gets a stune-cover:// URL rather than the image bytes.
    for (const track of device.tracks) {
      expect(track.coverArt).toMatch(/^stune-cover:\/\//);
    }
    expect(device.albums).toHaveLength(1);
    expect(device.albums[0].coverArt).toBe(device.tracks[0].coverArt);

    // The URL resolves back to a file holding the original picture bytes, which
    // is what the `stune-cover` protocol handler serves (main.ts:83-86).
    const coverPath = decodeURIComponent(
      device.albums[0].coverArt.replace('stune-cover://', '')
    );
    const written = await fs.readFile(coverPath);
    expect(written).toEqual(Buffer.alloc(shared.COVER_BYTES, 0xab));
    expect(path.dirname(coverPath)).toBe(path.join(shared.userData, 'covers'));

    // The identical jacket is stored once, not once per track.
    const uniqueCovers = new Set(device.tracks.map((t: any) => t.coverArt));
    expect(uniqueCovers.size).toBe(1);
  });

  it('keeps jackets apart when they share the same leading bytes', async () => {
    // Baseline JPEGs from one encoder open with identical JFIF/DQT/DHT headers,
    // so only the bytes after them tell two jackets apart.
    const header = Buffer.alloc(2048, 0x11);
    const jackets = [0x01, 0x02].map((fill) => Buffer.concat([header, Buffer.alloc(4096, fill)]));
    const base = await shared.readTrackMetadata('/unused.flac');
    shared.readTrackMetadata.mockImplementation(async (filePath: string) => ({
      ...base,
      filePath,
      coverArt:
        'data:image/jpeg;base64,' +
        jackets[path.basename(filePath).startsWith('01') ? 0 : 1].toString('base64'),
    }));

    const device = await scanDevice(await makeDevice(2));

    expect(device.tracks).toHaveLength(2);
    for (const track of device.tracks) {
      const coverPath = decodeURIComponent(track.coverArt.replace('stune-cover://', ''));
      const expected = jackets[path.basename(track.filePath).startsWith('01') ? 0 : 1];
      expect((await fs.readFile(coverPath)).equals(expected)).toBe(true);
    }
  });

  it('leaves tracks without a jacket at null', async () => {
    shared.readTrackMetadata.mockImplementationOnce((async (filePath: string) => ({
      filePath,
      fileName: path.basename(filePath),
      title: 'No jacket',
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
      fileSize: 1,
      coverArt: null,
    })) as any);

    const mount = await makeDevice(1);
    const device = await scanDevice(mount);

    expect(device.tracks[0].coverArt).toBeNull();
    expect(device.albums[0].coverArt).toBeNull();
  });
});
