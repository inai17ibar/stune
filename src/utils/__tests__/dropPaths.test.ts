// Issue #9: ドラッグ&ドロップが常に無反応だった原因は DOM の File.path 依存。
// Electron 32 で File.path は削除されたので、preload の webUtils.getPathForFile を使う。
import { describe, it, expect } from 'vitest';
import { resolveDroppedPaths, describeFailedDrop } from '../dropPaths';

const makeFile = (name: string) => ({ name }) as unknown as File;

describe('resolveDroppedPaths', () => {
  it('getPathForFile で解決した絶対パスを返す', () => {
    const files = [makeFile('a.mp3'), makeFile('b.flac')];
    const map: Record<string, string> = {
      'a.mp3': '/Users/me/Music/a.mp3',
      'b.flac': '/Users/me/Music/b.flac',
    };
    const result = resolveDroppedPaths(files, (f) => map[f.name]);
    expect(result.paths).toEqual(['/Users/me/Music/a.mp3', '/Users/me/Music/b.flac']);
    expect(result.failedNames).toEqual([]);
  });

  it('File.path には依存しない（Electron 32 以降は常に undefined）', () => {
    const file = { name: 'a.mp3', path: undefined } as unknown as File;
    const result = resolveDroppedPaths([file], () => '/resolved/a.mp3');
    expect(result.paths).toEqual(['/resolved/a.mp3']);
  });

  it('空文字が返った場合は失敗として記録し、無言で捨てない', () => {
    const result = resolveDroppedPaths([makeFile('ghost.mp3')], () => '');
    expect(result.paths).toEqual([]);
    expect(result.failedNames).toEqual(['ghost.mp3']);
  });

  it('getPathForFile が例外を投げても他のファイルは処理を続ける', () => {
    const files = [makeFile('ok.mp3'), makeFile('ng.mp3')];
    const result = resolveDroppedPaths(files, (f) => {
      if (f.name === 'ng.mp3') throw new Error('not a real file');
      return '/music/ok.mp3';
    });
    expect(result.paths).toEqual(['/music/ok.mp3']);
    expect(result.failedNames).toEqual(['ng.mp3']);
  });

  it('FileList 風の ArrayLike でも動作する', () => {
    const fileList = { length: 1, 0: makeFile('a.mp3') } as unknown as FileList;
    const result = resolveDroppedPaths(fileList, () => '/music/a.mp3');
    expect(result.paths).toEqual(['/music/a.mp3']);
  });

  it('名前が無いファイルでも失敗一覧に残る', () => {
    const result = resolveDroppedPaths([{} as unknown as File], () => '');
    expect(result.failedNames).toEqual(['file#1']);
  });
});

describe('describeFailedDrop', () => {
  it('失敗したファイル名を含む', () => {
    expect(describeFailedDrop(['a.mp3'])).toContain('a.mp3');
  });

  it('4件以上は3件＋残数で要約する', () => {
    const msg = describeFailedDrop(['a', 'b', 'c', 'd', 'e']);
    expect(msg).toContain('a, b, c');
    expect(msg).toContain('ほか2件');
  });
});
