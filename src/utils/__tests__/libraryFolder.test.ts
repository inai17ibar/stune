import { describe, it, expect } from 'vitest';
import {
  buildRemoveFolderConfirmMessage,
  countTracksInFolder,
  folderDisplayName,
} from '../libraryFolder';

const tracks = [
  { filePath: '/Users/me/Music/A/1.flac' },
  { filePath: '/Users/me/Music/A/2.flac' },
  { filePath: '/Users/me/Music/B/3.flac' },
  { filePath: '/Users/me/Other/4.flac' },
];

describe('countTracksInFolder', () => {
  it('counts every track under the folder', () => {
    expect(countTracksInFolder(tracks, '/Users/me/Music')).toBe(3);
    expect(countTracksInFolder(tracks, '/Users/me/Music/A')).toBe(2);
  });

  it('returns 0 for a folder with no tracks', () => {
    expect(countTracksInFolder(tracks, '/Users/me/Empty')).toBe(0);
    expect(countTracksInFolder([], '/Users/me/Music')).toBe(0);
  });

  it('returns 0 for an empty folder path instead of counting everything', () => {
    expect(countTracksInFolder(tracks, '')).toBe(0);
  });
});

describe('folderDisplayName', () => {
  it('uses the last path segment', () => {
    expect(folderDisplayName('/Users/me/Music/A')).toBe('A');
  });

  it('ignores a trailing slash', () => {
    expect(folderDisplayName('/Users/me/Music/A/')).toBe('A');
  });

  it('falls back to the path when there is no segment', () => {
    expect(folderDisplayName('/')).toBe('/');
  });
});

describe('buildRemoveFolderConfirmMessage', () => {
  it('names the folder and the number of tracks that will be lost', () => {
    const msg = buildRemoveFolderConfirmMessage('/Users/me/Music/A', 123);
    expect(msg).toContain('A');
    expect(msg).toContain('123');
    // 評価・再生回数が失われることと、ファイルは残ることを明示する
    expect(msg).toContain('評価');
    expect(msg).toContain('再生回数');
    expect(msg).toContain('ディスク上のファイルは残ります');
  });

  it('omits the track-loss warning when the folder has no tracks', () => {
    const msg = buildRemoveFolderConfirmMessage('/Users/me/Empty', 0);
    expect(msg).toContain('Empty');
    expect(msg).not.toContain('評価');
    expect(msg).toContain('ディスク上のファイルは残ります');
  });
});
