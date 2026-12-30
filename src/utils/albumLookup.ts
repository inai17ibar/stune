import type { Album, Library } from '../types';

/**
 * アルバム詳細画面が保持するのは Album オブジェクトのスナップショットではなく
 * この「キー」だけ。描画のたびに library から引き直すことで、削除・再スキャン・
 * インポートで library が差し替わっても詳細画面が古いままにならない (#36)。
 */
export interface AlbumKey {
  artist: string;
  name: string;
}

/** Album / AlbumKey からキー部分だけを取り出す */
export function toAlbumKey(
  album: AlbumKey | null | undefined
): AlbumKey | null {
  if (!album) return null;
  return { artist: album.artist, name: album.name };
}

/** 2 つのキーが同じアルバムを指すか */
export function isSameAlbum(
  a: AlbumKey | null | undefined,
  b: AlbumKey | null | undefined
): boolean {
  if (!a || !b) return false;
  return a.artist === b.artist && a.name === b.name;
}

/**
 * library.albums から artist + name でアルバムを引き直す。
 * 見つからなければ null（= 呼び出し側は一覧に戻る）。
 */
export function findAlbum(
  library: Library | null | undefined,
  key: AlbumKey | null | undefined
): Album | null {
  if (!library || !key) return null;
  return library.albums.find((a) => isSameAlbum(a, key)) ?? null;
}

/** album.artist の表示用正規化（ArtistView のグルーピングと合わせる） */
export function albumArtistName(album: { artist: string }): string {
  return album.artist || 'Unknown Artist';
}

/** 指定アーティストのアルバムを library から引き直す（検索絞り込みの影響を受けない） */
export function findArtistAlbums(
  library: Library | null | undefined,
  artist: string | null | undefined
): Album[] {
  if (!library || artist == null) return [];
  return library.albums.filter((a) => albumArtistName(a) === artist);
}
