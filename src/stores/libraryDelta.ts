// Apply a track-removal delta to the library the renderer already holds (#81).
//
// Mutating handlers used to answer with a freshly rebuilt, fully cloned library:
// deleting one track out of 100,000 cost ~1.7 s of main-process time and ~132 MB
// over IPC. They now answer with the list of removed file paths, and this module
// patches the in-memory library instead.
//
// The result must be indistinguishable from what `dbToLibrary`
// (electron/services/libraryDb.ts) would have produced for the remaining tracks:
// same album grouping key, same "Various Artists" collapsing, same album cover
// pick, same album order (albums keep their position; an album whose last track
// is gone disappears).

import type { Album, Library, TrackMetadata } from '../types';

/** Same grouping key as dbToLibrary: album artist (falling back to artist) + album. */
function albumKeyOf(track: TrackMetadata): string {
  return `${track.albumArtist || track.artist}\0${track.album}`;
}

/** Same album derivation as dbToLibrary, for an already disc/track-sorted list. */
function rebuildAlbum(albumTracks: TrackMetadata[]): Album {
  const first = albumTracks[0];
  // Use albumArtist if consistent, otherwise "Various Artists"
  const artists = new Set(albumTracks.map((t) => t.albumArtist));
  return {
    name: first.album,
    artist: artists.size === 1 ? first.albumArtist : 'Various Artists',
    year: first.year,
    tracks: albumTracks,
    coverArt: albumTracks.find((t) => t.coverArt)?.coverArt || null,
  };
}

/**
 * Remove `removedFilePaths` from `library`, returning a new library.
 * Returns the same object when nothing matched, so React/zustand consumers can
 * skip the re-render entirely.
 */
export function removeTracksFromLibrary(
  library: Library,
  removedFilePaths: string[]
): Library {
  if (removedFilePaths.length === 0) return library;
  const removed = new Set(removedFilePaths);

  // One pass over the tracks: which album buckets are affected, and how much
  // of `totalSize` goes away. Paths the main process reports but that this
  // library never had are ignored.
  const dirtyAlbumKeys = new Set<string>();
  let removedSize = 0;
  let removedCount = 0;
  for (const track of library.tracks) {
    if (!removed.has(track.filePath)) continue;
    dirtyAlbumKeys.add(albumKeyOf(track));
    removedSize += track.fileSize;
    removedCount++;
  }
  if (removedCount === 0) return library;

  const tracks = library.tracks.filter((t) => !removed.has(t.filePath));

  // Only the affected albums are rebuilt; the rest keep their identity so
  // memoized album sections do not have to re-render.
  const albums: Album[] = [];
  for (const album of library.albums) {
    const first = album.tracks[0];
    if (!first || !dirtyAlbumKeys.has(albumKeyOf(first))) {
      albums.push(album);
      continue;
    }
    const kept = album.tracks.filter((t) => !removed.has(t.filePath));
    if (kept.length === 0) continue; // last track gone: the album goes too
    albums.push(rebuildAlbum(kept));
  }

  return { ...library, tracks, albums, totalSize: library.totalSize - removedSize };
}
