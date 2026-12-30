import type { Library } from '../types';

/**
 * ライブラリ表示まわりの判定。曲が0件のライブラリ（音源のないフォルダを登録した、
 * 外付けドライブを外した状態で Rescan した など）でも、登録フォルダ・マスターフォルダ・
 * Rescan を UI から消さないための共通ルール (#27)。
 */

/** DB に登録済みの音楽フォルダ一覧。library が未読み込みなら空配列。 */
export function getLibraryPaths(library: Library | null | undefined): string[] {
  return library?.libraryPaths ?? [];
}

/** 登録フォルダが1つでもあれば、曲が0件でも再スキャンできる。 */
export function canRescanLibrary(library: Library | null | undefined): boolean {
  return getLibraryPaths(library).length > 0;
}

/** 曲が1曲でもあるか（All Tracks / Albums / Artists の表示判定）。 */
export function hasLibraryTracks(library: Library | null | undefined): boolean {
  return (library?.tracks.length ?? 0) > 0;
}

/**
 * ライブラリは読み込めているが曲が0件の状態。登録フォルダの有無で案内を変えるため、
 * 「フォルダ未登録」と区別して返す。
 */
export function getEmptyLibraryReason(
  library: Library | null | undefined
): 'no-library' | 'no-folders' | 'no-tracks' | null {
  if (!library) return 'no-library';
  if (hasLibraryTracks(library)) return null;
  return canRescanLibrary(library) ? 'no-tracks' : 'no-folders';
}
