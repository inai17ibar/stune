// Issue #9 の回帰防止。ドラッグ&ドロップは実機でしか動作確認できないので、
// 「File.path に戻っていないか」「preload が webUtils を公開しているか」を
// ソースの突き合わせで機械的に確認する（ipcContract.test.ts と同じ方針）。
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(__dirname, '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf-8');

describe('drag & drop wiring', () => {
  it('preload.ts が webUtils.getPathForFile を公開している', () => {
    const preload = read('electron/preload.ts');
    expect(preload, "electron/preload.ts で webUtils を import してください").toMatch(
      /import\s*\{[^}]*webUtils[^}]*\}\s*from\s*'electron'/
    );
    expect(preload, 'getPathForFile を contextBridge 経由で公開してください').toMatch(
      /getPathForFile[\s\S]{0,200}webUtils\.getPathForFile/
    );
  });

  it('global.d.ts の STuneAPI に getPathForFile の型がある', () => {
    expect(read('src/global.d.ts')).toMatch(/getPathForFile:\s*\(file:\s*File\)\s*=>\s*string/);
  });

  it('Sidebar.tsx が削除済みの File.path に依存していない', () => {
    const sidebar = read('src/components/Sidebar.tsx');
    // Electron 32 で削除された DOM の File.path を復活させていないこと
    expect(sidebar, 'File.path は Electron 32 で削除済みです。getPathForFile を使ってください').not.toMatch(
      /File\s*&\s*\{\s*path\?/
    );
    expect(sidebar).toMatch(/getPathForFile/);
  });

  it('Sidebar.tsx のドロップ処理がパス取得に失敗したら showError する', () => {
    const sidebar = read('src/components/Sidebar.tsx');
    const start = sidebar.indexOf('const handleDrop');
    const end = sidebar.indexOf('const libraryPaths');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const dropBody = sidebar.slice(start, end);
    // paths が空のときに無言 return せず通知していること
    expect(dropBody).toMatch(/paths\.length === 0[\s\S]{0,120}showError/);
  });
});
