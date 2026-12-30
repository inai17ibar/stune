// MTP 試聴用の一時ファイル置き場 (os.tmpdir()/stune-playback) の後始末。
// 試聴のたびに FLAC/DSD が丸ごと残るとディスクを圧迫するため (#24)、
//  - 新しい曲をダウンロードする前に前回分を削除する
//  - 再生停止時とアプリ終了時にディレクトリごと削除する
// の両方をここで扱う。
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const PLAYBACK_CACHE_DIR_NAME = 'stune-playback';

/** 試聴用一時ディレクトリのパス。tmpRoot はテストから差し替えるためだけの引数。 */
export function getPlaybackCacheDir(tmpRoot: string = os.tmpdir()): string {
  return path.join(tmpRoot, PLAYBACK_CACHE_DIR_NAME);
}

/**
 * 再帰削除の誤爆を防ぐガード。
 * 絶対パスで、かつ末尾が stune-playback であるディレクトリ以外は触らない。
 */
export function assertPlaybackCacheDir(dir: unknown): asserts dir is string {
  if (typeof dir !== 'string' || dir === '' || !path.isAbsolute(dir)) {
    throw new Error('Playback cache path must be an absolute path');
  }
  const normalized = path.normalize(dir);
  if (path.basename(normalized) !== PLAYBACK_CACHE_DIR_NAME) {
    throw new Error(`Refusing to touch a directory that is not named ${PLAYBACK_CACHE_DIR_NAME}`);
  }
}

/**
 * 一時ディレクトリの中身を削除する (ディレクトリ自体は残す)。
 * 戻り値は削除したエントリ数。存在しない場合は 0。
 */
export async function clearPlaybackCache(dir: string = getPlaybackCacheDir()): Promise<number> {
  assertPlaybackCacheDir(dir);
  let entries: string[];
  try {
    entries = await fs.promises.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw err;
  }
  let removed = 0;
  for (const name of entries) {
    try {
      await fs.promises.rm(path.join(dir, name), { recursive: true, force: true });
      removed++;
    } catch (err) {
      console.error('[playbackCache] Failed to remove temp file:', name, err);
    }
  }
  return removed;
}

/**
 * 新しい曲をダウンロードする直前に呼ぶ。
 * 前回の一時ファイルを消したうえで、空のディレクトリを用意して返す。
 */
export async function preparePlaybackCacheDir(dir: string = getPlaybackCacheDir()): Promise<string> {
  assertPlaybackCacheDir(dir);
  await clearPlaybackCache(dir);
  await fs.promises.mkdir(dir, { recursive: true });
  return dir;
}

/**
 * ディレクトリごと削除する。
 * will-quit は非同期を待たないため同期版を用意している。
 */
export function removePlaybackCacheSync(dir: string = getPlaybackCacheDir()): void {
  assertPlaybackCacheDir(dir);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    console.error('[playbackCache] Failed to remove playback cache dir:', err);
  }
}
