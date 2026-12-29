// The renderer patches its library from the delta the main process returns (#81).
// These tests pin the result to what `dbToLibrary` would have produced for the
// remaining tracks: same album grouping, same "Various Artists" collapsing,
// same cover pick, same album order, and a `totalSize` that still adds up.
import { describe, it, expect } from 'vitest';

import { removeTracksFromLibrary } from '../libraryDelta';
import type { Album, Library, TrackMetadata } from '../../types';

function makeTrack(overrides: Partial<TrackMetadata> & { filePath: string }): TrackMetadata {
  return {
    fileName: overrides.filePath.split('/').pop()!,
    title: 'Song',
    artist: 'Artist A',
    album: 'Album A',
    albumArtist: 'Artist A',
    year: 2001,
    trackNumber: 1,
    discNumber: 1,
    genre: 'Rock',
    duration: 200,
    bitrate: 320,
    sampleRate: 44100,
    format: 'mp3',
    fileSize: 1000,
    coverArt: null,
    ...overrides,
  };
}

/** Group tracks exactly the way dbToLibrary does, so fixtures stay honest. */
function buildLibrary(tracks: TrackMetadata[]): Library {
  const buckets = new Map<string, TrackMetadata[]>();
  for (const track of tracks) {
    const key = `${track.albumArtist || track.artist}\0${track.album}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(track);
    else buckets.set(key, [track]);
  }
  const albums: Album[] = Array.from(buckets.values()).map((albumTracks) => {
    albumTracks.sort(
      (a, b) =>
        (a.discNumber || 1) - (b.discNumber || 1) || (a.trackNumber || 0) - (b.trackNumber || 0)
    );
    const artists = new Set(albumTracks.map((t) => t.albumArtist));
    return {
      name: albumTracks[0].album,
      artist: artists.size === 1 ? albumTracks[0].albumArtist : 'Various Artists',
      year: albumTracks[0].year,
      tracks: albumTracks,
      coverArt: albumTracks.find((t) => t.coverArt)?.coverArt || null,
    };
  });
  return {
    rootPath: '/music',
    libraryPaths: ['/music'],
    masterFolder: '/music/sTunes',
    tracks,
    albums,
    totalSize: tracks.reduce((sum, t) => sum + t.fileSize, 0),
    lastScanned: '2024-01-01T00:00:00.000Z',
  };
}

const sampleTracks = () => [
  makeTrack({ filePath: '/music/a/1.mp3', trackNumber: 1, coverArt: 'cover-a' }),
  makeTrack({ filePath: '/music/a/2.mp3', trackNumber: 2, coverArt: 'cover-a' }),
  makeTrack({ filePath: '/music/a/3.mp3', trackNumber: 3, coverArt: 'cover-a' }),
  makeTrack({
    filePath: '/music/b/1.mp3',
    album: 'Album B',
    artist: 'Artist B',
    albumArtist: 'Artist B',
    year: 2010,
    fileSize: 2000,
  }),
];

describe('removeTracksFromLibrary', () => {
  it('removes one track and leaves every other display value identical', () => {
    const library = buildLibrary(sampleTracks());
    const next = removeTracksFromLibrary(library, ['/music/a/2.mp3']);

    expect(next.tracks.map((t) => t.filePath)).toEqual([
      '/music/a/1.mp3',
      '/music/a/3.mp3',
      '/music/b/1.mp3',
    ]);
    expect(next.albums).toHaveLength(2);
    expect(next.albums[0].tracks.map((t) => t.trackNumber)).toEqual([1, 3]);
    expect(next.totalSize).toBe(library.totalSize - 1000);
    // Metadata and the untouched album are carried over unchanged.
    expect(next.rootPath).toBe(library.rootPath);
    expect(next.masterFolder).toBe(library.masterFolder);
    expect(next.albums[1]).toBe(library.albums[1]);
  });

  it('matches a full rebuild of the surviving tracks', () => {
    const tracks = sampleTracks();
    const library = buildLibrary(tracks);
    const removed = ['/music/a/2.mp3'];

    const next = removeTracksFromLibrary(library, removed);
    const expected = buildLibrary(tracks.filter((t) => !removed.includes(t.filePath)));

    expect(next.tracks).toEqual(expected.tracks);
    expect(next.albums).toEqual(expected.albums);
    expect(next.totalSize).toBe(expected.totalSize);
  });

  it('drops an album whose last track is removed, keeping the others in order', () => {
    const library = buildLibrary(sampleTracks());
    const next = removeTracksFromLibrary(library, [
      '/music/a/1.mp3',
      '/music/a/2.mp3',
      '/music/a/3.mp3',
    ]);

    expect(next.albums.map((a) => a.name)).toEqual(['Album B']);
    expect(next.tracks.map((t) => t.filePath)).toEqual(['/music/b/1.mp3']);
    expect(next.totalSize).toBe(2000);
  });

  it('recomputes the album cover when the only track carrying it is removed', () => {
    const library = buildLibrary([
      makeTrack({ filePath: '/music/a/1.mp3', trackNumber: 1, coverArt: null }),
      makeTrack({ filePath: '/music/a/2.mp3', trackNumber: 2, coverArt: 'cover-a' }),
    ]);
    expect(library.albums[0].coverArt).toBe('cover-a');

    const next = removeTracksFromLibrary(library, ['/music/a/2.mp3']);
    expect(next.albums[0].coverArt).toBeNull();
  });

  it('collapses back from Various Artists when the odd track out is removed', () => {
    const library = buildLibrary([
      makeTrack({ filePath: '/music/a/1.mp3', trackNumber: 1 }),
      // Same bucket (albumArtist falls back to artist) but a different albumArtist.
      makeTrack({ filePath: '/music/a/2.mp3', trackNumber: 2, albumArtist: '' }),
    ]);
    expect(library.albums[0].artist).toBe('Various Artists');

    const next = removeTracksFromLibrary(library, ['/music/a/2.mp3']);
    expect(next.albums[0].artist).toBe('Artist A');
  });

  it('returns the same object when nothing matched, so no re-render is triggered', () => {
    const library = buildLibrary(sampleTracks());
    expect(removeTracksFromLibrary(library, [])).toBe(library);
    expect(removeTracksFromLibrary(library, ['/music/not/here.mp3'])).toBe(library);
  });

  it('ignores paths the library never had while still applying the rest', () => {
    const library = buildLibrary(sampleTracks());
    const next = removeTracksFromLibrary(library, ['/music/not/here.mp3', '/music/b/1.mp3']);

    expect(next.albums.map((a) => a.name)).toEqual(['Album A']);
    expect(next.totalSize).toBe(3000);
  });

  it('removes a whole folder worth of tracks in one pass', () => {
    const tracks = [
      ...Array.from({ length: 50 }, (_, i) =>
        makeTrack({
          filePath: `/music/gone/${i}.mp3`,
          album: `Gone ${Math.floor(i / 10)}`,
          trackNumber: (i % 10) + 1,
        })
      ),
      ...sampleTracks(),
    ];
    const library = buildLibrary(tracks);
    const next = removeTracksFromLibrary(
      library,
      tracks.filter((t) => t.filePath.startsWith('/music/gone/')).map((t) => t.filePath)
    );

    expect(next.tracks).toHaveLength(4);
    expect(next.albums.map((a) => a.name)).toEqual(['Album A', 'Album B']);
    expect(next.totalSize).toBe(5000);
  });
});
