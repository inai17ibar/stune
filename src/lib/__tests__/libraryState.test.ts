// 曲が0件のライブラリでも登録フォルダ・Rescan を UI に残すための判定 (#27)。
import { describe, it, expect } from 'vitest';
import type { Library } from '../../types';
import {
  canRescanLibrary,
  getEmptyLibraryReason,
  getLibraryPaths,
  hasLibraryTracks,
} from '../libraryState';

function library(overrides: Partial<Library> = {}): Library {
  return {
    rootPath: '',
    libraryPaths: [],
    masterFolder: '/Users/me/Music/sTunes',
    tracks: [],
    albums: [],
    totalSize: 0,
    lastScanned: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const track = { filePath: '/music/a.mp3' } as Library['tracks'][number];

describe('getLibraryPaths', () => {
  it('returns the registered folders', () => {
    expect(getLibraryPaths(library({ libraryPaths: ['/music'] }))).toEqual(['/music']);
  });

  it('returns an empty array when the library is not loaded or has no paths field', () => {
    expect(getLibraryPaths(null)).toEqual([]);
    expect(getLibraryPaths(undefined)).toEqual([]);
    expect(getLibraryPaths(library({ libraryPaths: undefined }))).toEqual([]);
  });
});

describe('canRescanLibrary', () => {
  it('allows rescanning a registered folder that has no tracks', () => {
    expect(canRescanLibrary(library({ libraryPaths: ['/Volumes/External/Music'] }))).toBe(true);
  });

  it('allows rescanning when tracks exist', () => {
    expect(canRescanLibrary(library({ libraryPaths: ['/music'], tracks: [track] }))).toBe(true);
  });

  it('is false with no registered folder and with no library at all', () => {
    expect(canRescanLibrary(library())).toBe(false);
    expect(canRescanLibrary(null)).toBe(false);
  });
});

describe('hasLibraryTracks', () => {
  it('reflects whether any track is present', () => {
    expect(hasLibraryTracks(library({ tracks: [track] }))).toBe(true);
    expect(hasLibraryTracks(library())).toBe(false);
    expect(hasLibraryTracks(null)).toBe(false);
  });
});

describe('getEmptyLibraryReason', () => {
  it('distinguishes an unloaded library, no folders, and folders without tracks', () => {
    expect(getEmptyLibraryReason(null)).toBe('no-library');
    expect(getEmptyLibraryReason(library())).toBe('no-folders');
    expect(getEmptyLibraryReason(library({ libraryPaths: ['/music'] }))).toBe('no-tracks');
  });

  it('is null when the library has tracks', () => {
    expect(getEmptyLibraryReason(library({ libraryPaths: ['/music'], tracks: [track] }))).toBeNull();
  });
});
