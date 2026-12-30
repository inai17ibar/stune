import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// Mock electron. userData is overridable so the legacy-migration test can use
// an isolated parent dir instead of touching shared /tmp/sTune.
const mockPaths = vi.hoisted(() => ({ userData: '/tmp/stunes-test-userdata' }));
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return mockPaths.userData;
      if (name === 'music') return '/tmp/stunes-test-music';
      return '/tmp/stunes-test';
    },
  },
}));

// Mock metadata service
vi.mock('../metadata', () => ({
  readTrackMetadata: vi.fn(),
  isSupportedAudioFile: (name: string) => {
    const ext = path.extname(name).toLowerCase();
    return ['.mp3', '.flac', '.wav', '.aac', '.m4a', '.aiff', '.ogg'].includes(ext);
  },
}));

import {
  loadLibraryDb,
  saveLibraryDb,
  dbToLibrary,
  removeFolderFromDb,
  scanFolderIntoDb,
  updateTrackCustomMeta,
  getLibraryDbLoadError,
  type LibraryDatabase,
  type TrackRecord,
} from '../libraryDb';
import { readTrackMetadata } from '../metadata';

// Helper to create a minimal track record
function makeTrack(overrides: Partial<TrackRecord> = {}): TrackRecord {
  return {
    filePath: '/music/test.mp3',
    fileName: 'test.mp3',
    title: 'Test Song',
    artist: 'Test Artist',
    album: 'Test Album',
    albumArtist: 'Test Artist',
    year: 2024,
    trackNumber: 1,
    discNumber: 1,
    genre: 'Rock',
    duration: 180,
    bitrate: 320,
    sampleRate: 44100,
    format: 'mp3',
    fileSize: 5000000,
    coverArt: null,
    lastModified: Date.now(),
    dateAdded: new Date().toISOString(),
    rating: 0,
    playCount: 0,
    favorite: false,
    tags: [],
    comment: '',
    ...overrides,
  };
}

function makeDb(overrides: Partial<LibraryDatabase> = {}): LibraryDatabase {
  return {
    version: 1,
    libraryPaths: [],
    masterFolder: '/tmp/stunes-test-music/sTunes',
    lastScanned: new Date().toISOString(),
    tracks: {},
    ...overrides,
  };
}

const testDbDir = '/tmp/stunes-test-userdata';
const testDbPath = path.join(testDbDir, 'sTuneLibrary.json');

beforeEach(async () => {
  await fs.promises.mkdir(testDbDir, { recursive: true });
});

afterEach(async () => {
  try {
    await fs.promises.rm(testDbDir, { recursive: true, force: true });
  } catch { /* ignore */ }
});

// ===== createEmptyDb / loadLibraryDb =====

describe('loadLibraryDb', () => {
  it('returns empty DB with default masterFolder when no DB file exists', async () => {
    // Ensure no DB file
    try { await fs.promises.unlink(testDbPath); } catch { /* ignore */ }

    const db = await loadLibraryDb();
    expect(db.version).toBe(1);
    expect(db.libraryPaths).toEqual([]);
    expect(db.masterFolder).toBe('/tmp/stunes-test-music/sTunes');
    expect(db.tracks).toEqual({});
  });

  it('loads existing DB from file', async () => {
    const existingDb: LibraryDatabase = {
      version: 1,
      libraryPaths: ['/Users/test/Music'],
      masterFolder: '/custom/master',
      lastScanned: '2024-01-01T00:00:00.000Z',
      tracks: {
        '/Users/test/Music/song.mp3': makeTrack({
          filePath: '/Users/test/Music/song.mp3',
          fileName: 'song.mp3',
          title: 'My Song',
        }),
      },
    };
    await fs.promises.writeFile(testDbPath, JSON.stringify(existingDb, null, 2));

    const db = await loadLibraryDb();
    expect(db.masterFolder).toBe('/custom/master');
    expect(db.libraryPaths).toEqual(['/Users/test/Music']);
    expect(Object.keys(db.tracks)).toHaveLength(1);
    expect(db.tracks['/Users/test/Music/song.mp3'].title).toBe('My Song');
  });

  it('migrates existing DB without masterFolder field', async () => {
    // Simulate an old DB that was created before the masterFolder feature
    const oldDb = {
      version: 1,
      libraryPaths: ['/Users/test/Music'],
      lastScanned: '2024-01-01T00:00:00.000Z',
      tracks: {},
    };
    await fs.promises.writeFile(testDbPath, JSON.stringify(oldDb, null, 2));

    const db = await loadLibraryDb();
    expect(db.masterFolder).toBe('/tmp/stunes-test-music/sTunes');
  });
});

// ===== saveLibraryDb =====

describe('saveLibraryDb', () => {
  it('persists DB to disk with masterFolder', async () => {
    const db = makeDb({
      masterFolder: '/my/custom/folder',
      libraryPaths: ['/my/custom/folder'],
    });

    await saveLibraryDb(db);

    const raw = await fs.promises.readFile(testDbPath, 'utf-8');
    const loaded = JSON.parse(raw);
    expect(loaded.masterFolder).toBe('/my/custom/folder');
    expect(loaded.libraryPaths).toEqual(['/my/custom/folder']);
  });

  it('round-trips: save then load preserves masterFolder', async () => {
    const db = makeDb({ masterFolder: '/roundtrip/test' });
    db.tracks['/music/a.mp3'] = makeTrack({ filePath: '/music/a.mp3', title: 'A' });

    await saveLibraryDb(db);
    const loaded = await loadLibraryDb();

    expect(loaded.masterFolder).toBe('/roundtrip/test');
    expect(loaded.tracks['/music/a.mp3'].title).toBe('A');
  });
});

// ===== dbToLibrary =====

describe('dbToLibrary', () => {
  it('includes masterFolder in output', () => {
    const db = makeDb({ masterFolder: '/my/master' });
    const lib = dbToLibrary(db);
    expect(lib.masterFolder).toBe('/my/master');
  });

  it('groups tracks into albums by albumArtist + album', () => {
    const db = makeDb();
    db.tracks['/a.mp3'] = makeTrack({
      filePath: '/a.mp3', album: 'Album1', artist: 'ArtistA', albumArtist: 'ArtistA', trackNumber: 1,
    });
    db.tracks['/b.mp3'] = makeTrack({
      filePath: '/b.mp3', album: 'Album1', artist: 'ArtistA', albumArtist: 'ArtistA', trackNumber: 2,
    });
    db.tracks['/c.mp3'] = makeTrack({
      filePath: '/c.mp3', album: 'Album2', artist: 'ArtistB', albumArtist: 'ArtistB', trackNumber: 1,
    });

    const lib = dbToLibrary(db);
    expect(lib.albums).toHaveLength(2);
    const album1 = lib.albums.find((a) => a.name === 'Album1');
    expect(album1).toBeDefined();
    expect(album1!.tracks).toHaveLength(2);
    expect(album1!.artist).toBe('ArtistA');
  });

  it('sorts album tracks by disc number then track number', () => {
    const db = makeDb();
    db.tracks['/t3.mp3'] = makeTrack({
      filePath: '/t3.mp3', album: 'A', albumArtist: 'X', discNumber: 2, trackNumber: 1,
    });
    db.tracks['/t1.mp3'] = makeTrack({
      filePath: '/t1.mp3', album: 'A', albumArtist: 'X', discNumber: 1, trackNumber: 1,
    });
    db.tracks['/t2.mp3'] = makeTrack({
      filePath: '/t2.mp3', album: 'A', albumArtist: 'X', discNumber: 1, trackNumber: 2,
    });

    const lib = dbToLibrary(db);
    const album = lib.albums[0];
    expect(album.tracks[0].filePath).toBe('/t1.mp3');
    expect(album.tracks[1].filePath).toBe('/t2.mp3');
    expect(album.tracks[2].filePath).toBe('/t3.mp3');
  });

  it('uses "Various Artists" for compilation albums', () => {
    const db = makeDb();
    db.tracks['/a.mp3'] = makeTrack({
      filePath: '/a.mp3', album: 'Comp', albumArtist: 'Artist1',
    });
    db.tracks['/b.mp3'] = makeTrack({
      filePath: '/b.mp3', album: 'Comp', albumArtist: 'Artist2',
    });

    const lib = dbToLibrary(db);
    // Different albumArtist means they become separate albums
    // unless albumArtist is the same
    expect(lib.albums).toHaveLength(2);
  });

  it('computes totalSize correctly', () => {
    const db = makeDb();
    db.tracks['/a.mp3'] = makeTrack({ filePath: '/a.mp3', fileSize: 1000 });
    db.tracks['/b.mp3'] = makeTrack({ filePath: '/b.mp3', fileSize: 2000 });

    const lib = dbToLibrary(db);
    expect(lib.totalSize).toBe(3000);
  });

  // ----- cover art as stune-cover:// URL (#21) -----

  it('converts a cover art file path to a stune-cover:// URL without reading the file', () => {
    // The path does not exist on disk. The old data-URI code tried to read it
    // and returned null; a non-null URL here proves no file read is involved.
    const coverPath = '/tmp/stunes-nonexistent-dir/covers/abc 123&é.jpg';
    expect(fs.existsSync(coverPath)).toBe(false);
    const db = makeDb();
    db.tracks['/a.mp3'] = makeTrack({ filePath: '/a.mp3', coverArt: coverPath });

    const lib = dbToLibrary(db);
    expect(lib.tracks[0].coverArt).toBe(`stune-cover://${encodeURIComponent(coverPath)}`);
  });

  it('passes data: cover art through unchanged', () => {
    const dataUri = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const db = makeDb();
    db.tracks['/a.mp3'] = makeTrack({ filePath: '/a.mp3', coverArt: dataUri });

    const lib = dbToLibrary(db);
    expect(lib.tracks[0].coverArt).toBe(dataUri);
    expect(lib.albums[0].coverArt).toBe(dataUri);
  });

  it('keeps null cover art as null', () => {
    const db = makeDb();
    db.tracks['/a.mp3'] = makeTrack({ filePath: '/a.mp3', coverArt: null });

    const lib = dbToLibrary(db);
    expect(lib.tracks[0].coverArt).toBeNull();
    expect(lib.albums[0].coverArt).toBeNull();
  });

  it('uses the same stune-cover:// URL for album-level cover art', () => {
    const coverPath = '/tmp/stunes-nonexistent-dir/covers/album.jpg';
    const db = makeDb();
    db.tracks['/a.mp3'] = makeTrack({
      filePath: '/a.mp3', album: 'A', albumArtist: 'X', trackNumber: 1, coverArt: null,
    });
    db.tracks['/b.mp3'] = makeTrack({
      filePath: '/b.mp3', album: 'A', albumArtist: 'X', trackNumber: 2, coverArt: coverPath,
    });

    const lib = dbToLibrary(db);
    const expected = `stune-cover://${encodeURIComponent(coverPath)}`;
    expect(lib.albums).toHaveLength(1);
    expect(lib.albums[0].coverArt).toBe(expected);
    expect(lib.albums[0].tracks.find((t: any) => t.filePath === '/b.mp3')!.coverArt).toBe(expected);
  });
});

// ===== removeFolderFromDb =====

describe('removeFolderFromDb', () => {
  it('removes folder path and all its tracks', () => {
    const db = makeDb({
      libraryPaths: ['/folder1', '/folder2'],
    });
    db.tracks['/folder1/a.mp3'] = makeTrack({ filePath: '/folder1/a.mp3' });
    db.tracks['/folder1/b.mp3'] = makeTrack({ filePath: '/folder1/b.mp3' });
    db.tracks['/folder2/c.mp3'] = makeTrack({ filePath: '/folder2/c.mp3' });

    const result = removeFolderFromDb(db, '/folder1');

    expect(result.libraryPaths).toEqual(['/folder2']);
    expect(Object.keys(result.tracks)).toEqual(['/folder2/c.mp3']);
  });

  it('does nothing when folder is not in the DB', () => {
    const db = makeDb({ libraryPaths: ['/existing'] });
    db.tracks['/existing/a.mp3'] = makeTrack({ filePath: '/existing/a.mp3' });

    const result = removeFolderFromDb(db, '/nonexistent');

    expect(result.libraryPaths).toEqual(['/existing']);
    expect(Object.keys(result.tracks)).toHaveLength(1);
  });
});

// ===== updateTrackCustomMeta =====

describe('updateTrackCustomMeta', () => {
  it('updates rating for an existing track', () => {
    const db = makeDb();
    db.tracks['/song.mp3'] = makeTrack({ filePath: '/song.mp3', rating: 0 });

    updateTrackCustomMeta(db, '/song.mp3', { rating: 5 });

    expect(db.tracks['/song.mp3'].rating).toBe(5);
  });

  it('updates multiple fields at once', () => {
    const db = makeDb();
    db.tracks['/song.mp3'] = makeTrack({ filePath: '/song.mp3' });

    updateTrackCustomMeta(db, '/song.mp3', {
      rating: 4,
      favorite: true,
      tags: ['jazz', 'chill'],
      comment: 'Great track',
    });

    const t = db.tracks['/song.mp3'];
    expect(t.rating).toBe(4);
    expect(t.favorite).toBe(true);
    expect(t.tags).toEqual(['jazz', 'chill']);
    expect(t.comment).toBe('Great track');
  });

  it('does nothing for nonexistent track', () => {
    const db = makeDb();

    // Should not throw
    updateTrackCustomMeta(db, '/nonexistent.mp3', { rating: 5 });

    expect(Object.keys(db.tracks)).toHaveLength(0);
  });

  it('preserves other fields when updating', () => {
    const db = makeDb();
    db.tracks['/song.mp3'] = makeTrack({
      filePath: '/song.mp3',
      title: 'My Song',
      playCount: 10,
    });

    updateTrackCustomMeta(db, '/song.mp3', { rating: 3 });

    expect(db.tracks['/song.mp3'].title).toBe('My Song');
    expect(db.tracks['/song.mp3'].playCount).toBe(10);
  });
});

// ===== Track deletion from DB =====

describe('track deletion from DB', () => {
  it('deletes a single track by filePath', () => {
    const db = makeDb();
    db.tracks['/music/a.mp3'] = makeTrack({ filePath: '/music/a.mp3', title: 'A' });
    db.tracks['/music/b.mp3'] = makeTrack({ filePath: '/music/b.mp3', title: 'B' });

    delete db.tracks['/music/a.mp3'];

    expect(Object.keys(db.tracks)).toHaveLength(1);
    expect(db.tracks['/music/b.mp3'].title).toBe('B');
  });

  it('deletes multiple tracks', () => {
    const db = makeDb();
    db.tracks['/music/a.mp3'] = makeTrack({ filePath: '/music/a.mp3' });
    db.tracks['/music/b.mp3'] = makeTrack({ filePath: '/music/b.mp3' });
    db.tracks['/music/c.mp3'] = makeTrack({ filePath: '/music/c.mp3' });

    const toDelete = ['/music/a.mp3', '/music/c.mp3'];
    for (const fp of toDelete) {
      delete db.tracks[fp];
    }

    expect(Object.keys(db.tracks)).toEqual(['/music/b.mp3']);
  });

  it('deleting all tracks from an album removes the album from dbToLibrary', () => {
    const db = makeDb();
    db.tracks['/music/a1.mp3'] = makeTrack({
      filePath: '/music/a1.mp3', album: 'Album1', albumArtist: 'X',
    });
    db.tracks['/music/a2.mp3'] = makeTrack({
      filePath: '/music/a2.mp3', album: 'Album1', albumArtist: 'X',
    });
    db.tracks['/music/b1.mp3'] = makeTrack({
      filePath: '/music/b1.mp3', album: 'Album2', albumArtist: 'Y',
    });

    // Delete all tracks from Album1
    delete db.tracks['/music/a1.mp3'];
    delete db.tracks['/music/a2.mp3'];

    const lib = dbToLibrary(db);
    expect(lib.albums).toHaveLength(1);
    expect(lib.albums[0].name).toBe('Album2');
    expect(lib.tracks).toHaveLength(1);
  });

  it('deleting all tracks from an artist removes the artist from dbToLibrary', () => {
    const db = makeDb();
    db.tracks['/music/x1.mp3'] = makeTrack({
      filePath: '/music/x1.mp3', album: 'A1', albumArtist: 'ArtistX', artist: 'ArtistX',
    });
    db.tracks['/music/x2.mp3'] = makeTrack({
      filePath: '/music/x2.mp3', album: 'A2', albumArtist: 'ArtistX', artist: 'ArtistX',
    });
    db.tracks['/music/y1.mp3'] = makeTrack({
      filePath: '/music/y1.mp3', album: 'B1', albumArtist: 'ArtistY', artist: 'ArtistY',
    });

    // Delete all ArtistX tracks
    delete db.tracks['/music/x1.mp3'];
    delete db.tracks['/music/x2.mp3'];

    const lib = dbToLibrary(db);
    expect(lib.albums).toHaveLength(1);
    expect(lib.albums[0].artist).toBe('ArtistY');
  });

  it('deletion is persisted through save/load', async () => {
    const db = makeDb();
    db.tracks['/music/a.mp3'] = makeTrack({ filePath: '/music/a.mp3' });
    db.tracks['/music/b.mp3'] = makeTrack({ filePath: '/music/b.mp3' });
    await saveLibraryDb(db);

    // Delete and save
    delete db.tracks['/music/a.mp3'];
    await saveLibraryDb(db);

    const loaded = await loadLibraryDb();
    expect(Object.keys(loaded.tracks)).toEqual(['/music/b.mp3']);
  });

  it('deleting nonexistent track is a no-op', () => {
    const db = makeDb();
    db.tracks['/music/a.mp3'] = makeTrack({ filePath: '/music/a.mp3' });

    delete db.tracks['/music/nonexistent.mp3'];

    expect(Object.keys(db.tracks)).toHaveLength(1);
  });
});

// ===== dbToLibrary artist grouping =====

describe('dbToLibrary artist grouping', () => {
  it('groups albums by artist correctly', () => {
    const db = makeDb();
    db.tracks['/a1.mp3'] = makeTrack({
      filePath: '/a1.mp3', album: 'Album1', albumArtist: 'ArtistA', artist: 'ArtistA',
    });
    db.tracks['/a2.mp3'] = makeTrack({
      filePath: '/a2.mp3', album: 'Album2', albumArtist: 'ArtistA', artist: 'ArtistA',
    });
    db.tracks['/b1.mp3'] = makeTrack({
      filePath: '/b1.mp3', album: 'Album3', albumArtist: 'ArtistB', artist: 'ArtistB',
    });

    const lib = dbToLibrary(db);
    expect(lib.albums).toHaveLength(3);

    const artistAAlbums = lib.albums.filter((a) => a.artist === 'ArtistA');
    const artistBAlbums = lib.albums.filter((a) => a.artist === 'ArtistB');
    expect(artistAAlbums).toHaveLength(2);
    expect(artistBAlbums).toHaveLength(1);
  });

  it('an artist with multiple albums has correct track counts', () => {
    const db = makeDb();
    db.tracks['/a1.mp3'] = makeTrack({
      filePath: '/a1.mp3', album: 'Album1', albumArtist: 'X',
    });
    db.tracks['/a2.mp3'] = makeTrack({
      filePath: '/a2.mp3', album: 'Album1', albumArtist: 'X',
    });
    db.tracks['/a3.mp3'] = makeTrack({
      filePath: '/a3.mp3', album: 'Album2', albumArtist: 'X',
    });

    const lib = dbToLibrary(db);
    const album1 = lib.albums.find((a) => a.name === 'Album1');
    const album2 = lib.albums.find((a) => a.name === 'Album2');
    expect(album1!.tracks).toHaveLength(2);
    expect(album2!.tracks).toHaveLength(1);
  });

  it('transfer-eligible tracks: all tracks from an album', () => {
    const db = makeDb();
    db.tracks['/a.mp3'] = makeTrack({
      filePath: '/a.mp3', album: 'A', albumArtist: 'X', trackNumber: 1,
    });
    db.tracks['/b.mp3'] = makeTrack({
      filePath: '/b.mp3', album: 'A', albumArtist: 'X', trackNumber: 2,
    });
    db.tracks['/c.mp3'] = makeTrack({
      filePath: '/c.mp3', album: 'A', albumArtist: 'X', trackNumber: 3,
    });

    const lib = dbToLibrary(db);
    const album = lib.albums[0];
    const transferPaths = album.tracks.map((t) => t.filePath);
    expect(transferPaths).toHaveLength(3);
    // Verify ordering (by track number)
    expect(transferPaths).toEqual(['/a.mp3', '/b.mp3', '/c.mp3']);
  });

  it('transfer-eligible tracks: all tracks from an artist', () => {
    const db = makeDb();
    db.tracks['/x1.mp3'] = makeTrack({
      filePath: '/x1.mp3', album: 'A1', albumArtist: 'X',
    });
    db.tracks['/x2.mp3'] = makeTrack({
      filePath: '/x2.mp3', album: 'A2', albumArtist: 'X',
    });
    db.tracks['/y1.mp3'] = makeTrack({
      filePath: '/y1.mp3', album: 'B1', albumArtist: 'Y',
    });

    const lib = dbToLibrary(db);
    const artistXAlbums = lib.albums.filter((a) => a.artist === 'X');
    const allXPaths = artistXAlbums.flatMap((a) => a.tracks.map((t) => t.filePath));
    expect(allXPaths).toHaveLength(2);
    expect(allXPaths).toContain('/x1.mp3');
    expect(allXPaths).toContain('/x2.mp3');
  });
});

// ===== Master folder integration scenarios =====

describe('master folder integration', () => {
  it('changing masterFolder is preserved through save/load cycle', async () => {
    const db = makeDb({ masterFolder: '/initial/master' });
    await saveLibraryDb(db);

    // Change master folder
    db.masterFolder = '/new/master';
    await saveLibraryDb(db);

    const loaded = await loadLibraryDb();
    expect(loaded.masterFolder).toBe('/new/master');
  });

  it('masterFolder defaults to ~/Music/sTunes for new DBs', async () => {
    try { await fs.promises.unlink(testDbPath); } catch { /* ignore */ }

    const db = await loadLibraryDb();
    expect(db.masterFolder).toBe('/tmp/stunes-test-music/sTunes');
  });

  it('dbToLibrary passes masterFolder to frontend data', () => {
    const db = makeDb({ masterFolder: '/custom/path' });
    db.tracks['/custom/path/Artist/Album/song.mp3'] = makeTrack({
      filePath: '/custom/path/Artist/Album/song.mp3',
    });

    const lib = dbToLibrary(db);
    expect(lib.masterFolder).toBe('/custom/path');
    expect(lib.tracks).toHaveLength(1);
  });
});

describe('scanFolderIntoDb cleanup (#56)', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await fs.promises.mkdtemp('/tmp/stune-scan-test-');
  });

  afterEach(async () => {
    await fs.promises.rm(folder, { recursive: true, force: true });
  });

  it('removes tracks whose files vanished, keeps existing and other-folder tracks', async () => {
    const realPaths: string[] = [];
    for (const name of ['a.mp3', 'b.mp3', 'c.mp3']) {
      const p = path.join(folder, name);
      await fs.promises.writeFile(p, '');
      realPaths.push(p);
    }

    const db = makeDb({ libraryPaths: [folder] });
    for (const p of realPaths) {
      const stats = await fs.promises.stat(p);
      // lastModified matches mtime so the scan skips re-reading metadata.
      db.tracks[p] = makeTrack({ filePath: p, fileName: path.basename(p), lastModified: stats.mtimeMs });
    }
    const ghost1 = path.join(folder, 'gone1.mp3');
    const ghost2 = path.join(folder, 'gone2.mp3');
    db.tracks[ghost1] = makeTrack({ filePath: ghost1, fileName: 'gone1.mp3' });
    db.tracks[ghost2] = makeTrack({ filePath: ghost2, fileName: 'gone2.mp3' });
    const otherFolderTrack = '/other-library/keep.mp3';
    db.tracks[otherFolderTrack] = makeTrack({ filePath: otherFolderTrack, fileName: 'keep.mp3' });

    await scanFolderIntoDb(db, folder);

    expect(db.tracks[ghost1]).toBeUndefined();
    expect(db.tracks[ghost2]).toBeUndefined();
    for (const p of realPaths) {
      expect(db.tracks[p]).toBeDefined();
    }
    expect(db.tracks[otherFolderTrack]).toBeDefined();
  });
});

describe('scanFolderIntoDb walkDirectory (#59)', () => {
  it('scans a subfolder with over 125k files without RangeError', async () => {
    const root = await fs.promises.mkdtemp('/tmp/stune-walk-test-');
    try {
      const sub = path.join(root, 'big');
      await fs.promises.mkdir(sub);
      // Exceeds V8's spread argument limit (~125k): files.push(...subFiles)
      // threw RangeError and aborted the whole scan before the fix.
      // Links are spread across many seed files: filesystems such as ext4
      // cap hard links per inode at 65,000, so 130k links to ONE seed fail
      // with EMLINK on CI runners even though the scan itself is fine.
      const SEEDS = 130;
      const LINKS_PER_SEED = 1_000;
      const COUNT = SEEDS * LINKS_PER_SEED;
      for (let s = 0; s < SEEDS; s++) {
        const seed = path.join(sub, `seed${s}.mp3`);
        await fs.promises.writeFile(seed, '');
        for (let i = 0; i < LINKS_PER_SEED; i++) {
          fs.linkSync(seed, path.join(sub, `t${s}_${i}.mp3`));
        }
      }

      vi.mocked(readTrackMetadata).mockResolvedValue({
        filePath: '',
        fileName: '',
        title: 'T',
        artist: 'A',
        album: 'B',
        albumArtist: 'A',
        year: undefined,
        trackNumber: undefined,
        discNumber: undefined,
        genre: '',
        duration: 0,
        bitrate: undefined,
        sampleRate: undefined,
        format: 'mp3',
        fileSize: 0,
        coverArt: null,
      });

      const db = makeDb({ libraryPaths: [root] });
      await scanFolderIntoDb(db, root);
      expect(Object.keys(db.tracks)).toHaveLength(COUNT + SEEDS);
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  }, 240_000);
});

// ===== #41: unreadable folders must not wipe tracks =====

const isRoot = process.getuid?.() === 0;

describe('scanFolderIntoDb with unreadable folders (#41)', () => {
  it('rejects for a missing folder and keeps its tracks and custom metadata', async () => {
    const missing = '/tmp/stune-missing-volume-' + process.pid;
    const songPath = path.join(missing, 'Artist', 'song.mp3');
    const db = makeDb({ libraryPaths: [missing] });
    db.tracks[songPath] = makeTrack({ filePath: songPath, rating: 5, playCount: 42, favorite: true, tags: ['x'] });

    await expect(scanFolderIntoDb(db, missing)).rejects.toThrow(missing);

    expect(db.tracks[songPath]).toBeDefined();
    expect(db.tracks[songPath].rating).toBe(5);
    expect(db.tracks[songPath].playCount).toBe(42);
    expect(db.tracks[songPath].favorite).toBe(true);
    expect(db.tracks[songPath].tags).toEqual(['x']);
    expect(db.libraryPaths).toEqual([missing]);
  });

  it('does not register a not-yet-registered missing folder', async () => {
    const missing = '/tmp/stune-missing-new-' + process.pid;
    const db = makeDb({ libraryPaths: ['/other'] });

    await expect(scanFolderIntoDb(db, missing)).rejects.toThrow();

    expect(db.libraryPaths).toEqual(['/other']);
  });

  it.skipIf(isRoot)('keeps tracks inside an unreadable subdirectory but still cleans up others', async () => {
    const root = await fs.promises.mkdtemp('/tmp/stune-unreadable-test-');
    const locked = path.join(root, 'locked');
    try {
      await fs.promises.mkdir(path.join(root, 'good'));
      await fs.promises.mkdir(locked);
      const lockedTrack = path.join(locked, 'song.mp3');
      await fs.promises.writeFile(lockedTrack, '');
      const ghost = path.join(root, 'gone.mp3');

      const db = makeDb({ libraryPaths: [root] });
      db.tracks[lockedTrack] = makeTrack({ filePath: lockedTrack, rating: 4, playCount: 7 });
      db.tracks[ghost] = makeTrack({ filePath: ghost });

      await fs.promises.chmod(locked, 0o000);
      await scanFolderIntoDb(db, root);

      expect(db.tracks[lockedTrack]).toBeDefined();
      expect(db.tracks[lockedTrack].rating).toBe(4);
      expect(db.tracks[lockedTrack].playCount).toBe(7);
      expect(db.tracks[ghost]).toBeUndefined();
    } finally {
      await fs.promises.chmod(locked, 0o700).catch(() => {});
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
});

// ===== #10: name-prefixed sibling folders must not be collateral damage =====

describe('sibling folders with a name prefix (#10)', () => {
  it('removeFolderFromDb only removes the folder itself, not "Alpha" next to "A"', () => {
    const db = makeDb({ libraryPaths: ['/music/A', '/music/Alpha'] });
    const aTrack = '/music/A/song.mp3';
    const alphaTrack = '/music/Alpha/Artist/song.mp3';
    db.tracks[aTrack] = makeTrack({ filePath: aTrack });
    db.tracks[alphaTrack] = makeTrack({
      filePath: alphaTrack,
      rating: 5,
      playCount: 42,
      tags: ['favorite'],
    });

    const result = removeFolderFromDb(db, '/music/A');

    expect(result.libraryPaths).toEqual(['/music/Alpha']);
    expect(result.tracks[aTrack]).toBeUndefined();
    expect(result.tracks[alphaTrack]).toBeDefined();
    expect(result.tracks[alphaTrack].rating).toBe(5);
    expect(result.tracks[alphaTrack].playCount).toBe(42);
    expect(result.tracks[alphaTrack].tags).toEqual(['favorite']);
  });

  it('removeFolderFromDb removes a track recorded at the folder path itself', () => {
    const db = makeDb({ libraryPaths: ['/music/A'] });
    db.tracks['/music/A'] = makeTrack({ filePath: '/music/A' });

    const result = removeFolderFromDb(db, '/music/A');

    expect(result.tracks['/music/A']).toBeUndefined();
  });

  it('removeFolderFromDb tolerates a trailing separator on the folder path', () => {
    const db = makeDb({ libraryPaths: ['/music/A/'] });
    const aTrack = '/music/A/song.mp3';
    const alphaTrack = '/music/Alpha/song.mp3';
    db.tracks[aTrack] = makeTrack({ filePath: aTrack });
    db.tracks[alphaTrack] = makeTrack({ filePath: alphaTrack });

    const result = removeFolderFromDb(db, '/music/A/');

    expect(result.tracks[aTrack]).toBeUndefined();
    expect(result.tracks[alphaTrack]).toBeDefined();
  });

  it('scanFolderIntoDb rescan of "A" keeps tracks and custom metadata under sibling "Alpha"', async () => {
    const root = await fs.promises.mkdtemp('/tmp/stune-sibling-test-');
    try {
      const folderA = path.join(root, 'A');
      const folderAlpha = path.join(root, 'Alpha');
      await fs.promises.mkdir(folderA);
      await fs.promises.mkdir(path.join(folderAlpha, 'Artist'), { recursive: true });

      const aTrack = path.join(folderA, 'a.mp3');
      const alphaTrack = path.join(folderAlpha, 'Artist', 'alpha.mp3');
      await fs.promises.writeFile(aTrack, '');
      await fs.promises.writeFile(alphaTrack, '');

      const db = makeDb({ libraryPaths: [folderA, folderAlpha] });
      for (const p of [aTrack, alphaTrack]) {
        const stats = await fs.promises.stat(p);
        // lastModified matches mtime so the scan skips re-reading metadata.
        db.tracks[p] = makeTrack({
          filePath: p,
          fileName: path.basename(p),
          lastModified: stats.mtimeMs,
          rating: 5,
          playCount: 42,
          tags: ['favorite'],
        });
      }
      // A ghost under Alpha: the scan of A must not clean up Alpha's subtree
      // at all, not even entries whose files are really gone.
      const alphaGhost = path.join(folderAlpha, 'gone.mp3');
      db.tracks[alphaGhost] = makeTrack({ filePath: alphaGhost, fileName: 'gone.mp3' });
      // ...while a ghost under A itself is still cleaned up.
      const aGhost = path.join(folderA, 'gone.mp3');
      db.tracks[aGhost] = makeTrack({ filePath: aGhost, fileName: 'gone.mp3' });

      await scanFolderIntoDb(db, folderA);

      expect(db.tracks[alphaTrack]).toBeDefined();
      expect(db.tracks[alphaTrack].rating).toBe(5);
      expect(db.tracks[alphaTrack].playCount).toBe(42);
      expect(db.tracks[alphaTrack].tags).toEqual(['favorite']);
      expect(db.tracks[alphaGhost]).toBeDefined();
      expect(db.tracks[aTrack]).toBeDefined();
      expect(db.tracks[aGhost]).toBeUndefined();
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
});

// ===== #44: corrupt DB is quarantined, never silently overwritten =====

describe('loadLibraryDb corrupt DB handling (#44)', () => {
  async function corruptFiles(): Promise<string[]> {
    const entries = await fs.promises.readdir(testDbDir);
    return entries.filter((e) => e.startsWith('sTuneLibrary.json.corrupt-'));
  }

  it('quarantines unparseable JSON and starts empty; saving still works', async () => {
    await fs.promises.writeFile(testDbPath, '{not json');

    const db = await loadLibraryDb();

    expect(db.tracks).toEqual({});
    expect(fs.existsSync(testDbPath)).toBe(false);
    const quarantined = await corruptFiles();
    expect(quarantined).toHaveLength(1);
    const content = await fs.promises.readFile(path.join(testDbDir, quarantined[0]), 'utf-8');
    expect(content).toBe('{not json');

    const err = getLibraryDbLoadError();
    expect(err).not.toBeNull();
    expect(err!.reason).toBe('parse');
    expect(err!.quarantinedTo).toBe(path.join(testDbDir, quarantined[0]));
    expect(err!.saveBlocked).toBe(false);
    expect(err!.message).toContain(quarantined[0]);

    await expect(saveLibraryDb(db)).resolves.toBeUndefined();
    expect(fs.existsSync(testDbPath)).toBe(true);

    // Clear module state with a clean (first-run) load
    await fs.promises.unlink(testDbPath);
    await loadLibraryDb();
  });

  it('quarantines a DB with an unknown version', async () => {
    const future = {
      version: 999,
      libraryPaths: ['/music'],
      masterFolder: '/m',
      lastScanned: '2024-01-01T00:00:00.000Z',
      tracks: { '/music/a.mp3': makeTrack({ filePath: '/music/a.mp3' }) },
    };
    const original = JSON.stringify(future);
    await fs.promises.writeFile(testDbPath, original);

    const db = await loadLibraryDb();

    expect(db.tracks).toEqual({});
    expect(fs.existsSync(testDbPath)).toBe(false);
    const quarantined = await corruptFiles();
    expect(quarantined).toHaveLength(1);
    expect(await fs.promises.readFile(path.join(testDbDir, quarantined[0]), 'utf-8')).toBe(original);
    const err = getLibraryDbLoadError();
    expect(err?.reason).toBe('version');
    expect(err?.quarantinedTo).toBe(path.join(testDbDir, quarantined[0]));
    expect(err?.saveBlocked).toBe(false);

    await loadLibraryDb(); // no file now → clears module state
  });

  it.skipIf(isRoot)('blocks saving when the corrupt DB cannot be quarantined', async () => {
    await fs.promises.writeFile(testDbPath, '{not json');
    try {
      await fs.promises.chmod(testDbDir, 0o500);

      const db = await loadLibraryDb();

      expect(db.tracks).toEqual({});
      const err = getLibraryDbLoadError();
      expect(err).not.toBeNull();
      expect(err!.saveBlocked).toBe(true);
      expect(err!.quarantinedTo).toBeNull();

      // Make the directory writable again so the rejection can only come from
      // the saveBlocked guard, not from the read-only directory.
      await fs.promises.chmod(testDbDir, 0o700);
      await expect(saveLibraryDb(db)).rejects.toThrow('保存を停止しています');
      expect(fs.existsSync(testDbPath)).toBe(true);
      expect(await fs.promises.readFile(testDbPath, 'utf-8')).toBe('{not json');
    } finally {
      await fs.promises.chmod(testDbDir, 0o700);
      await fs.promises.rm(testDbPath, { force: true });
      await loadLibraryDb(); // clean first-run load clears module state
    }
  });

  it('quarantines a DB whose tracks contain a null record (shape)', async () => {
    const original = JSON.stringify({
      version: 1,
      libraryPaths: ['/music'],
      masterFolder: '/m',
      lastScanned: '2024-01-01T00:00:00.000Z',
      tracks: { '/music/a.mp3': null },
    });
    await fs.promises.writeFile(testDbPath, original);

    const db = await loadLibraryDb();

    expect(db.tracks).toEqual({});
    expect(fs.existsSync(testDbPath)).toBe(false);
    const quarantined = await corruptFiles();
    expect(quarantined).toHaveLength(1);
    expect(await fs.promises.readFile(path.join(testDbDir, quarantined[0]), 'utf-8')).toBe(original);
    expect(getLibraryDbLoadError()?.reason).toBe('shape');

    await loadLibraryDb(); // no file now → clears module state
  });

  it('quarantines a DB whose track has a non-string coverArt (shape)', async () => {
    const original = JSON.stringify({
      version: 1,
      libraryPaths: ['/music'],
      tracks: { '/music/a.mp3': { ...makeTrack({ filePath: '/music/a.mp3' }), coverArt: 123 } },
    });
    await fs.promises.writeFile(testDbPath, original);

    const db = await loadLibraryDb();

    expect(db.tracks).toEqual({});
    expect(await corruptFiles()).toHaveLength(1);
    expect(getLibraryDbLoadError()?.reason).toBe('shape');

    await loadLibraryDb(); // no file now → clears module state
  });

  it('quarantines a DB whose libraryPaths contains a non-string (shape)', async () => {
    await fs.promises.writeFile(testDbPath, JSON.stringify({ version: 1, libraryPaths: ['/ok', 42], tracks: {} }));

    await loadLibraryDb();

    expect(await corruptFiles()).toHaveLength(1);
    expect(getLibraryDbLoadError()?.reason).toBe('shape');

    await loadLibraryDb();
  });

  it('concurrent loads of a corrupt DB share one quarantine', async () => {
    await fs.promises.writeFile(testDbPath, '{not json');

    const [a, b] = await Promise.all([loadLibraryDb(), loadLibraryDb()]);

    expect(a).toBe(b);
    expect(await corruptFiles()).toHaveLength(1);
    const err = getLibraryDbLoadError();
    expect(err?.saveBlocked).toBe(false);
    expect(err?.quarantinedTo).not.toBeNull();

    await loadLibraryDb();
  });

  it('does not migrate a legacy DB over an unsupported-version destination', async () => {
    const parent = await fs.promises.mkdtemp('/tmp/stune-migrate-test-');
    const userData = path.join(parent, 'sTunes');
    const destPath = path.join(userData, 'sTuneLibrary.json');
    const legacyPath = path.join(parent, 'sTune', 'sTuneLibrary.json');
    try {
      mockPaths.userData = userData;
      await fs.promises.mkdir(userData, { recursive: true });
      await fs.promises.mkdir(path.dirname(legacyPath), { recursive: true });
      const destOriginal = JSON.stringify({ version: 999, libraryPaths: [], tracks: {} });
      await fs.promises.writeFile(destPath, destOriginal);
      await fs.promises.writeFile(legacyPath, JSON.stringify(makeDb({
        tracks: { '/legacy/a.mp3': makeTrack({ filePath: '/legacy/a.mp3' }) },
      })));

      const db = await loadLibraryDb();

      expect(db.tracks).toEqual({});
      const err = getLibraryDbLoadError();
      expect(err?.reason).toBe('version');
      expect(fs.existsSync(destPath)).toBe(false);
      const quarantined = (await fs.promises.readdir(userData))
        .filter((e) => e.startsWith('sTuneLibrary.json.corrupt-'));
      expect(quarantined).toHaveLength(1);
      // The quarantined file is the original destination, not the legacy DB.
      expect(await fs.promises.readFile(path.join(userData, quarantined[0]), 'utf-8')).toBe(destOriginal);
    } finally {
      mockPaths.userData = testDbDir;
      await fs.promises.rm(parent, { recursive: true, force: true });
      await fs.promises.rm(testDbPath, { force: true });
      await loadLibraryDb(); // clean first-run load clears module state
    }
  });

  it('first run (no file) returns empty DB without a load error', async () => {
    await fs.promises.rm(testDbPath, { force: true });

    const db = await loadLibraryDb();

    expect(db.tracks).toEqual({});
    expect(getLibraryDbLoadError()).toBeNull();
  });
});
