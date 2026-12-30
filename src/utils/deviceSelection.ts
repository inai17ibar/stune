import type { Album, TrackMetadata } from '../types';

/**
 * Artist > Album grouping used by the device (USB) tree view.
 */
export interface ArtistGroup {
  artist: string;
  albums: Album[];
  trackCount: number;
}

/**
 * Group albums by artist for the USB tree view.
 */
export function groupByArtist(albums: Album[]): ArtistGroup[] {
  const map = new Map<string, Album[]>();
  for (const album of albums) {
    const key = album.artist || 'Unknown Artist';
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(album);
  }
  return Array.from(map.entries())
    .map(([artist, artistAlbums]) => ({
      artist,
      albums: artistAlbums.sort(
        (a, b) => (a.year ?? 0) - (b.year ?? 0) || a.name.localeCompare(b.name)
      ),
      trackCount: artistAlbums.reduce((sum, al) => sum + al.tracks.length, 0),
    }))
    .sort((a, b) => a.artist.localeCompare(b.artist));
}

/**
 * Narrow artist groups down to the tracks matching the search query.
 * Albums / artists with no matching track are dropped entirely, so the result
 * contains exactly the rows that are rendered on screen.
 */
export function filterArtistGroups(groups: ArtistGroup[], query: string): ArtistGroup[] {
  if (!query) return groups;
  const q = query.toLowerCase();
  return groups
    .map((ag) => {
      const matchedAlbums = ag.albums
        .map((album) => {
          const tracks = album.tracks.filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              t.artist.toLowerCase().includes(q) ||
              t.album.toLowerCase().includes(q)
          );
          if (tracks.length === 0) return null;
          return { ...album, tracks };
        })
        .filter(Boolean) as Album[];
      if (matchedAlbums.length === 0) return null;
      return {
        ...ag,
        albums: matchedAlbums,
        trackCount: matchedAlbums.reduce((s, a) => s + a.tracks.length, 0),
      };
    })
    .filter(Boolean) as ArtistGroup[];
}

/**
 * File paths of every track currently visible in the tree (de-duplicated,
 * in render order). This is the only set "select all" / "deselect all" and the
 * destructive delete action may ever operate on.
 */
export function visibleTrackPaths(groups: ArtistGroup[]): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const ag of groups) {
    for (const album of ag.albums) {
      for (const track of album.tracks as TrackMetadata[]) {
        if (seen.has(track.filePath)) continue;
        seen.add(track.filePath);
        paths.push(track.filePath);
      }
    }
  }
  return paths;
}

/**
 * True when every visible track is selected (and there is at least one).
 * Selected tracks that are filtered out do not count towards this.
 */
export function isAllVisibleSelected(
  visiblePaths: string[],
  selectedTracks: ReadonlySet<string>
): boolean {
  if (visiblePaths.length === 0) return false;
  return visiblePaths.every((p) => selectedTracks.has(p));
}

/**
 * Next selection for the "select all / deselect all" button.
 * - all visible selected -> empty selection
 * - otherwise            -> exactly the visible tracks (drops any selection
 *   left over from tracks hidden by the current filter, so the delete action
 *   can never target rows the user cannot see)
 */
export function nextSelectAllState(
  visiblePaths: string[],
  selectedTracks: ReadonlySet<string>
): string[] {
  if (isAllVisibleSelected(visiblePaths, selectedTracks)) return [];
  return [...visiblePaths];
}
