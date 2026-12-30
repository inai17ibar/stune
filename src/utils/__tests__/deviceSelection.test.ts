import { describe, it, expect } from 'vitest';
import {
  groupByArtist,
  filterArtistGroups,
  visibleTrackPaths,
  isAllVisibleSelected,
  nextSelectAllState,
} from '../deviceSelection';
import type { Album, TrackMetadata } from '../../types';

function track(partial: Partial<TrackMetadata> & { filePath: string }): TrackMetadata {
  return {
    fileName: partial.filePath.split('/').pop() ?? '',
    title: '',
    artist: '',
    album: '',
    albumArtist: '',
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
    ...partial,
  };
}

function album(name: string, artist: string, tracks: TrackMetadata[]): Album {
  return { name, artist, year: undefined, tracks, coverArt: null };
}

// Device content: 2 artists / 3 albums / 6 tracks
const albums: Album[] = [
  album('Blue', 'Aimer', [
    track({ filePath: '/V/MUSIC/Aimer/Blue/01.mp3', title: 'Ocean', artist: 'Aimer', album: 'Blue' }),
    track({ filePath: '/V/MUSIC/Aimer/Blue/02.mp3', title: 'Sky', artist: 'Aimer', album: 'Blue' }),
  ]),
  album('Red', 'Aimer', [
    track({ filePath: '/V/MUSIC/Aimer/Red/01.mp3', title: 'Fire', artist: 'Aimer', album: 'Red' }),
  ]),
  album('Zenith', 'Zephyr', [
    track({ filePath: '/V/MUSIC/Zephyr/Zenith/01.mp3', title: 'Ocean Drive', artist: 'Zephyr', album: 'Zenith' }),
    track({ filePath: '/V/MUSIC/Zephyr/Zenith/02.mp3', title: 'Wind', artist: 'Zephyr', album: 'Zenith' }),
    track({ filePath: '/V/MUSIC/Zephyr/Zenith/03.mp3', title: 'Storm', artist: 'Zephyr', album: 'Zenith' }),
  ]),
];

const allPaths = albums.flatMap((a) => a.tracks.map((t) => t.filePath));

describe('groupByArtist', () => {
  it('groups albums per artist and counts tracks', () => {
    const groups = groupByArtist(albums);
    expect(groups.map((g) => g.artist)).toEqual(['Aimer', 'Zephyr']);
    expect(groups[0].trackCount).toBe(3);
    expect(groups[1].trackCount).toBe(3);
  });

  it('falls back to "Unknown Artist"', () => {
    const groups = groupByArtist([album('Untitled', '', [track({ filePath: '/V/x.mp3' })])]);
    expect(groups[0].artist).toBe('Unknown Artist');
  });
});

describe('filterArtistGroups', () => {
  const groups = groupByArtist(albums);

  it('returns every group when the query is empty', () => {
    expect(filterArtistGroups(groups, '')).toBe(groups);
  });

  it('keeps only matching tracks and drops empty albums/artists', () => {
    const filtered = filterArtistGroups(groups, 'ocean');
    expect(visibleTrackPaths(filtered)).toEqual([
      '/V/MUSIC/Aimer/Blue/01.mp3',
      '/V/MUSIC/Zephyr/Zenith/01.mp3',
    ]);
    expect(filtered.every((g) => g.albums.every((a) => a.tracks.length > 0))).toBe(true);
  });

  it('does not mutate the source groups', () => {
    filterArtistGroups(groups, 'ocean');
    expect(visibleTrackPaths(groups)).toEqual(allPaths);
  });
});

describe('visibleTrackPaths', () => {
  it('lists every rendered track once', () => {
    expect(visibleTrackPaths(groupByArtist(albums))).toEqual(allPaths);
  });

  it('returns an empty list for no groups', () => {
    expect(visibleTrackPaths([])).toEqual([]);
  });
});

describe('isAllVisibleSelected', () => {
  it('is false when nothing is visible, even with a non-empty selection', () => {
    expect(isAllVisibleSelected([], new Set(allPaths))).toBe(false);
  });

  it('is true only when every visible track is selected', () => {
    const visible = ['/V/MUSIC/Aimer/Blue/01.mp3', '/V/MUSIC/Zephyr/Zenith/01.mp3'];
    expect(isAllVisibleSelected(visible, new Set(visible))).toBe(true);
    expect(isAllVisibleSelected(visible, new Set([visible[0]]))).toBe(false);
  });

  it('ignores selected tracks that are filtered out (issue #11)', () => {
    // 6 tracks selected on the device, but only 2 are on screen:
    // the button must read "deselect", not compare counts against the device total.
    const visible = ['/V/MUSIC/Aimer/Blue/01.mp3', '/V/MUSIC/Zephyr/Zenith/01.mp3'];
    expect(isAllVisibleSelected(visible, new Set(allPaths))).toBe(true);
    // ...and a selection of the same *size* as the visible set but of other
    // tracks must not count as "all selected".
    const otherTwo = new Set(['/V/MUSIC/Aimer/Red/01.mp3', '/V/MUSIC/Zephyr/Zenith/03.mp3']);
    expect(isAllVisibleSelected(visible, otherTwo)).toBe(false);
  });
});

describe('nextSelectAllState (issue #11)', () => {
  const filtered = filterArtistGroups(groupByArtist(albums), 'ocean');
  const visible = visibleTrackPaths(filtered);

  it('selects only the tracks matching the search filter', () => {
    expect(visible).toHaveLength(2);
    const next = nextSelectAllState(visible, new Set());
    expect(next).toEqual(visible);
    // The 4 tracks hidden by the filter must never be selected.
    expect(next).toHaveLength(2);
    for (const p of allPaths.filter((p) => !visible.includes(p))) {
      expect(next).not.toContain(p);
    }
  });

  it('clears the selection when every visible track is already selected', () => {
    expect(nextSelectAllState(visible, new Set(visible))).toEqual([]);
  });

  it('drops stale selections of tracks hidden by the filter', () => {
    // Selected everything with no filter, then typed a query: pressing the
    // button must not leave hidden tracks armed for deletion.
    const next = nextSelectAllState(visible, new Set(['/V/MUSIC/Aimer/Red/01.mp3']));
    expect(next).toEqual(visible);
  });

  it('selects the whole device when no filter is applied', () => {
    const unfiltered = visibleTrackPaths(groupByArtist(albums));
    expect(nextSelectAllState(unfiltered, new Set())).toEqual(allPaths);
    expect(nextSelectAllState(unfiltered, new Set(allPaths))).toEqual([]);
  });

  it('is a no-op when nothing is visible', () => {
    expect(nextSelectAllState([], new Set(allPaths))).toEqual([]);
  });
});
