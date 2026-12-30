import { describe, it, expect } from 'vitest';
import {
  findAlbum,
  findArtistAlbums,
  isSameAlbum,
  toAlbumKey,
} from '../albumLookup';
import type { Album, Library, TrackMetadata } from '../../types';

function track(filePath: string, album: string, artist: string): TrackMetadata {
  return {
    filePath,
    fileName: filePath.split('/').pop() || filePath,
    title: filePath,
    artist,
    album,
    albumArtist: artist,
  } as TrackMetadata;
}

function album(name: string, artist: string, tracks: TrackMetadata[]): Album {
  return { name, artist, year: 2020, tracks, coverArt: null };
}

function library(albums: Album[]): Library {
  return {
    rootPath: '/music',
    tracks: albums.flatMap((a) => a.tracks),
    albums,
    totalSize: 0,
    lastScanned: '2026-01-01',
  };
}

const TEN = Array.from({ length: 10 }, (_, i) =>
  track(`/music/kick/${i + 1}.flac`, 'Kick', 'Beck')
);

describe('toAlbumKey', () => {
  it('keeps only artist and name (no track snapshot)', () => {
    const key = toAlbumKey(album('Kick', 'Beck', TEN));
    expect(key).toEqual({ artist: 'Beck', name: 'Kick' });
    expect(key && 'tracks' in key).toBe(false);
  });

  it('maps null/undefined to null', () => {
    expect(toAlbumKey(null)).toBeNull();
    expect(toAlbumKey(undefined)).toBeNull();
  });
});

describe('isSameAlbum', () => {
  it('matches on artist + name', () => {
    expect(
      isSameAlbum({ artist: 'Beck', name: 'Kick' }, { artist: 'Beck', name: 'Kick' })
    ).toBe(true);
  });

  it('does not match same album name from another artist', () => {
    expect(
      isSameAlbum({ artist: 'Beck', name: 'Kick' }, { artist: 'INXS', name: 'Kick' })
    ).toBe(false);
  });

  it('never matches null', () => {
    expect(isSameAlbum(null, { artist: 'Beck', name: 'Kick' })).toBe(false);
    expect(isSameAlbum({ artist: 'Beck', name: 'Kick' }, null)).toBe(false);
  });
});

describe('findAlbum', () => {
  it('returns the album from the current library, not a stale snapshot', () => {
    const snapshot = album('Kick', 'Beck', TEN);
    const key = toAlbumKey(snapshot)!;

    // 10 曲のうち 3 曲を削除した後の library
    const remaining = TEN.slice(3);
    const fresh = library([album('Kick', 'Beck', remaining)]);

    const resolved = findAlbum(fresh, key);
    expect(resolved?.tracks).toHaveLength(7);
    expect(resolved?.tracks.map((t) => t.filePath)).toEqual(
      remaining.map((t) => t.filePath)
    );
    // 消したはずの曲は含まれない
    expect(resolved?.tracks.some((t) => t.filePath === '/music/kick/1.flac')).toBe(
      false
    );
    // スナップショットの方は古いまま（= 直接描画してはいけない）
    expect(snapshot.tracks).toHaveLength(10);
  });

  it('returns null when every track of the album was deleted', () => {
    const key = toAlbumKey(album('Kick', 'Beck', TEN))!;
    expect(findAlbum(library([]), key)).toBeNull();
  });

  it('picks up a replaced library (rescan / import) with new order and cover art', () => {
    const key: { artist: string; name: string } = { artist: 'Beck', name: 'Kick' };
    const rescanned = library([
      {
        ...album('Kick', 'Beck', [...TEN].reverse()),
        coverArt: 'stune-cover:///music/kick/new.jpg',
      },
    ]);

    const resolved = findAlbum(rescanned, key);
    expect(resolved?.coverArt).toBe('stune-cover:///music/kick/new.jpg');
    expect(resolved?.tracks[0].filePath).toBe('/music/kick/10.flac');
  });

  it('does not confuse albums with the same name by another artist', () => {
    const lib = library([
      album('Kick', 'INXS', [track('/music/inxs/1.flac', 'Kick', 'INXS')]),
      album('Kick', 'Beck', TEN),
    ]);
    expect(findAlbum(lib, { artist: 'INXS', name: 'Kick' })?.tracks).toHaveLength(1);
    expect(findAlbum(lib, { artist: 'Beck', name: 'Kick' })?.tracks).toHaveLength(10);
  });

  it('returns null without a library or without a key', () => {
    expect(findAlbum(null, { artist: 'Beck', name: 'Kick' })).toBeNull();
    expect(findAlbum(library([album('Kick', 'Beck', TEN)]), null)).toBeNull();
  });
});

describe('findArtistAlbums', () => {
  it('returns the artist albums from the current library', () => {
    const lib = library([
      album('Kick', 'Beck', TEN),
      album('Odelay', 'Beck', [track('/music/odelay/1.flac', 'Odelay', 'Beck')]),
      album('Kick', 'INXS', [track('/music/inxs/1.flac', 'Kick', 'INXS')]),
    ]);
    expect(findArtistAlbums(lib, 'Beck').map((a) => a.name)).toEqual([
      'Kick',
      'Odelay',
    ]);
  });

  it('groups albums with a blank artist under Unknown Artist', () => {
    const lib = library([album('Demo', '', [track('/music/demo/1.flac', 'Demo', '')])]);
    expect(findArtistAlbums(lib, 'Unknown Artist').map((a) => a.name)).toEqual([
      'Demo',
    ]);
  });

  it('is empty for an artist whose tracks were all deleted', () => {
    expect(findArtistAlbums(library([]), 'Beck')).toEqual([]);
    expect(findArtistAlbums(null, 'Beck')).toEqual([]);
  });
});
