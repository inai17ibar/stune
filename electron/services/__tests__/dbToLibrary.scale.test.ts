// #81: a mutation's IPC reply must be sized by the change, not by the library.
//
// Before the fix every mutating handler answered with `dbToLibrary(db)`, whose
// return value Electron then structured-clones on the way to the renderer. At
// 100k tracks that was ~1.7 s of blocked main process and ~132 MB on the wire
// for a single deleted song — and the clone alone is ~1.1 s, so no amount of
// optimising `dbToLibrary` could have fixed it. The handlers now answer with a
// delta and the renderer patches the library it already holds.
import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      name === 'music' ? '/tmp/stunes-dbtolib-music' : '/tmp/stunes-dbtolib-userdata',
  },
}));

import {
  dbToLibrary,
  dbToLibraryMeta,
  getTracksRevision,
  clearLibraryViewCache,
  removeFolderFromDb,
  tracksUnderFolder,
  updateTrackCustomMeta,
  type LibraryDatabase,
  type TrackRecord,
} from '../libraryDb';
import { deleteLibraryTracks } from '../fileDeletion';

function makeDb(trackCount: number): LibraryDatabase {
  const tracks: Record<string, TrackRecord> = {};
  for (let i = 0; i < trackCount; i++) {
    const album = Math.floor(i / 12);
    const artist = Math.floor(album / 10);
    const fileName = `${String((i % 12) + 1).padStart(2, '0')} Some Reasonably Long Song Title ${i}.flac`;
    const filePath = `/Users/me/Music/Artist ${artist}/Album ${album}/${fileName}`;
    tracks[filePath] = {
      filePath,
      fileName,
      title: `Some Reasonably Long Song Title ${i}`,
      artist: `Artist ${artist}`,
      album: `Album ${album}`,
      albumArtist: `Artist ${artist}`,
      year: 1990 + (i % 35),
      trackNumber: (i % 12) + 1,
      discNumber: 1,
      genre: 'Rock',
      duration: 245.3,
      bitrate: 987000,
      sampleRate: 44100,
      format: 'FLAC',
      fileSize: 41234567,
      // Already extracted to a file by #21's fix — no base64 here.
      coverArt: `/Users/me/Library/Application Support/sTunes/covers/${'a'.repeat(32)}.jpg`,
      lastModified: 1700000000000,
      dateAdded: '2024-01-01T00:00:00.000Z',
      rating: 0,
      playCount: 0,
      favorite: false,
      tags: [],
      comment: '',
    };
  }
  return {
    version: 1,
    libraryPaths: ['/Users/me/Music'],
    masterFolder: '/Users/me/Music/sTunes',
    lastScanned: '2024-01-01T00:00:00.000Z',
    tracks,
  };
}

const TRACKS = 100_000;
/** Budget for one user action's main-process work. 100 ms is already a visible stall. */
const BUDGET_MS = 300;

describe('library payload per mutation (audit: scale)', () => {
  it('deleting one track out of 100k does not cost a full-library rebuild + IPC clone', async () => {
    const db = makeDb(TRACKS);
    const victim = Object.keys(db.tracks)[0];

    const t0 = process.hrtime.bigint();
    const { deletedCount, errors, removedFilePaths } = await deleteLibraryTracks(db, [victim], false);
    // What the `delete-library-tracks` handler now returns.
    const reply = { removedFilePaths, deletedCount, errors };
    // Electron's IPC serialises the return value with the structured-clone
    // algorithm before it reaches the renderer; structuredClone is the closest
    // in-process stand-in for that cost.
    const clone = structuredClone(reply);
    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;

    const payloadMb = JSON.stringify(reply).length / 1048576;

    console.log(
      `[delete-library-tracks] deleted=${deletedCount} of ${TRACKS} -> ` +
        `payload paths=${reply.removedFilePaths.length} ` +
        `${payloadMb.toFixed(4)} MB, reply+clone=${elapsedMs.toFixed(0)} ms`
    );

    expect(deletedCount).toBe(1);
    expect(clone.removedFilePaths).toEqual([victim]);
    expect(Object.keys(db.tracks)).toHaveLength(TRACKS - 1);

    // A one-track change is answered with a one-track-sized reply.
    expect(elapsedMs).toBeLessThan(BUDGET_MS);
    expect(payloadMb).toBeLessThan(0.01);
  });

  it('a rescan that changed nothing is detectable without rebuilding the library', () => {
    const db = makeDb(1_000);
    const before = getTracksRevision(db);

    // Nothing mutated `db.tracks`, so the handler answers `library: null`.
    expect(getTracksRevision(db)).toBe(before);

    // Any track-set change bumps it, so a real rescan still resends.
    delete db.tracks[Object.keys(db.tracks)[0]];
    updateTrackCustomMeta(db, Object.keys(db.tracks)[0], { rating: 4 });
    expect(getTracksRevision(db)).toBeGreaterThan(before);
  });

  it('dbToLibraryMeta answers folder-only changes without touching tracks', () => {
    const db = makeDb(1_000);
    const t0 = process.hrtime.bigint();
    const meta = structuredClone(dbToLibraryMeta(db));
    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;

    expect(meta).toEqual({
      rootPath: '/Users/me/Music',
      libraryPaths: ['/Users/me/Music'],
      masterFolder: '/Users/me/Music/sTunes',
      lastScanned: '2024-01-01T00:00:00.000Z',
    });
    expect(elapsedMs).toBeLessThan(BUDGET_MS);
  });

  it('removing a folder reports the removed paths instead of the survivors', () => {
    const db = makeDb(1_000);
    db.libraryPaths = ['/Users/me/Music/Artist 0', '/Users/me/Music/Artist 1'];

    const removedFilePaths = tracksUnderFolder(db, '/Users/me/Music/Artist 0');
    removeFolderFromDb(db, '/Users/me/Music/Artist 0');

    // 10 albums x 12 tracks per artist directory.
    expect(removedFilePaths).toHaveLength(120);
    expect(Object.keys(db.tracks)).toHaveLength(880);
    expect(removedFilePaths.every((p) => !(p in db.tracks))).toBe(true);
    expect(db.libraryPaths).toEqual(['/Users/me/Music/Artist 1']);
  });
});

describe('dbToLibrary incremental rebuild (#81)', () => {
  /** A from-scratch rebuild of the same DB, for comparing against the cached one. */
  function rebuildFromScratch(db: LibraryDatabase) {
    clearLibraryViewCache(db);
    return dbToLibrary(db);
  }

  function summarise(library: ReturnType<typeof dbToLibrary>) {
    return {
      tracks: library.tracks.map((t) => [t.filePath, t.coverArt, t.fileSize, t.rating]),
      albums: library.albums.map((a) => [
        a.name,
        a.artist,
        a.year,
        a.coverArt,
        a.tracks.map((t) => t.filePath),
      ]),
      totalSize: library.totalSize,
      rootPath: library.rootPath,
    };
  }

  it('converts cover art paths to stune-cover:// URLs', () => {
    const db = makeDb(3);
    const library = dbToLibrary(db);
    expect(library.tracks[0].coverArt).toBe(
      `stune-cover://${encodeURIComponent(
        `/Users/me/Library/Application Support/sTunes/covers/${'a'.repeat(32)}.jpg`
      )}`
    );
    expect(library.albums[0].coverArt).toBe(library.tracks[0].coverArt);
  });

  it('matches a from-scratch rebuild after deletes, edits and additions', () => {
    const db = makeDb(600);
    dbToLibrary(db); // warm the cache

    // Delete one track from one album, and every track of the next album.
    delete db.tracks['/Users/me/Music/Artist 0/Album 0/03 Some Reasonably Long Song Title 2.flac'];
    for (const filePath of tracksUnderFolder(db, '/Users/me/Music/Artist 0/Album 1/')) {
      delete db.tracks[filePath];
    }
    // Edit a record in place (custom metadata) and re-tag another into a new album.
    updateTrackCustomMeta(
      db,
      '/Users/me/Music/Artist 0/Album 2/01 Some Reasonably Long Song Title 24.flac',
      { rating: 5 }
    );
    const moved = '/Users/me/Music/Artist 0/Album 3/01 Some Reasonably Long Song Title 36.flac';
    db.tracks[moved] = { ...db.tracks[moved], album: 'Brand New Album', albumArtist: 'Someone Else' };
    // Add a track to an existing album.
    const added = '/Users/me/Music/Artist 0/Album 4/13 Extra Track.flac';
    db.tracks[added] = {
      ...db.tracks['/Users/me/Music/Artist 0/Album 4/01 Some Reasonably Long Song Title 48.flac'],
      filePath: added,
      fileName: '13 Extra Track.flac',
      title: 'Extra Track',
      trackNumber: 13,
      coverArt: null,
    };

    const incremental = summarise(dbToLibrary(db));
    const fresh = summarise(rebuildFromScratch(db));
    expect(incremental).toEqual(fresh);
  });

  it('reuses unchanged album objects so memoized sections keep their identity', () => {
    const db = makeDb(120);
    const first = dbToLibrary(db);
    const untouched = first.albums[9];

    delete db.tracks['/Users/me/Music/Artist 0/Album 0/01 Some Reasonably Long Song Title 0.flac'];
    const second = dbToLibrary(db);

    expect(second.albums[9]).toBe(untouched);
    expect(second.albums[0]).not.toBe(first.albums[0]);
    expect(second.albums[0].tracks).toHaveLength(11);
  });

  it('drops an album once its last track is gone', () => {
    const db = makeDb(24);
    expect(dbToLibrary(db).albums).toHaveLength(2);
    for (const filePath of Object.keys(db.tracks).slice(0, 12)) delete db.tracks[filePath];
    const library = dbToLibrary(db);
    expect(library.albums).toHaveLength(1);
    expect(library.albums[0].name).toBe('Album 1');
    expect(library.tracks).toHaveLength(12);
  });

  it('picks up a cover art path rewritten in place by the save path', () => {
    const db = makeDb(1);
    const filePath = Object.keys(db.tracks)[0];
    db.tracks[filePath].coverArt = 'data:image/jpeg;base64,AAAA';
    expect(dbToLibrary(db).tracks[0].coverArt).toBe('data:image/jpeg;base64,AAAA');

    // saveLibraryDb extracts the data URI to a file, mutating the record.
    db.tracks[filePath].coverArt = '/covers/deadbeef.jpg';
    expect(dbToLibrary(db).tracks[0].coverArt).toBe(
      `stune-cover://${encodeURIComponent('/covers/deadbeef.jpg')}`
    );
  });

  it('is cheap enough to answer the handlers that must still send everything', () => {
    const db = makeDb(TRACKS);
    dbToLibrary(db); // first build pays for everything

    const victim = Object.keys(db.tracks)[0];
    delete db.tracks[victim];

    const t0 = process.hrtime.bigint();
    const library = dbToLibrary(db);
    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;

    console.log(`[dbToLibrary] incremental rebuild at ${TRACKS} tracks: ${elapsedMs.toFixed(0)} ms`);
    expect(library.tracks).toHaveLength(TRACKS - 1);
    expect(elapsedMs).toBeLessThan(BUDGET_MS);
  });
});
