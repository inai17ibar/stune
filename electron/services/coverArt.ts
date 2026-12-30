import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { app } from 'electron';

/**
 * カバーアート画像の保存先。
 *
 * 通常は `{userData}/covers`。`app` が無い環境（vitest など、Electron の
 * ランタイム外で services を直接 import した場合）では tmpdir 配下に逃がす。
 * ここで落ちると、ライブラリ／デバイスのスキャンそのものが失敗してしまう。
 */
export function getCoversDir(): string {
  const userData =
    typeof app?.getPath === 'function' ? app.getPath('userData') : path.join(os.tmpdir(), 'sTunes');
  return path.join(userData, 'covers');
}

/**
 * カバーアートの base64 データ URI をファイルに保存し、保存先パスを返す。
 * 既に同じ内容が保存済みなら書き込まずに既存パスを返す。
 * data URI でない文字列はそのまま返す。
 */
export async function saveCoverArt(dataUri: string): Promise<string> {
  const coversDir = getCoversDir();
  await fs.promises.mkdir(coversDir, { recursive: true });

  // data:image/jpeg;base64,... → extract
  const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return dataUri; // not a data URI, return as-is

  const mimeType = match[1];
  const base64Data = match[2];
  // 画像全体をハッシュする。先頭だけだと、同じエンコーダの JPEG はヘッダが一致する
  // ため、別アルバムのジャケットが同じファイル名に衝突して違う絵が表示される。
  const hash = crypto.createHash('md5').update(base64Data).digest('hex');
  const ext = mimeType.includes('png') ? 'png' : 'jpg';
  const fileName = `${hash}.${ext}`;
  const filePath = path.join(coversDir, fileName);

  try {
    await fs.promises.access(filePath);
    // Already exists
  } catch {
    await fs.promises.writeFile(filePath, Buffer.from(base64Data, 'base64'));
  }

  return filePath;
}

/**
 * カバーアートのファイルパスを `stune-cover://` URL に変換する（フロントエンド送信用）。
 * ファイルは読まない（画像本体は renderer が stune-cover プロトコル経由で遅延取得する）。
 * data URI（レガシー / 保存前の一時値）はそのまま返す。
 */
export function coverArtToUrl(coverArt: string | null): string | null {
  if (!coverArt) return null;
  if (coverArt.startsWith('data:')) return coverArt;
  return `stune-cover://${encodeURIComponent(coverArt)}`;
}

/**
 * metadata.ts が返す base64 data URI を「ファイルに書き出して `stune-cover://` URL」に
 * 変換する。DB を経由しないスキャン結果（デバイススキャン等, #79）が、画像バイト列を
 * そのまま IPC で renderer に送ってしまうのを防ぐ。
 *
 * 画像の書き出しに失敗した場合は、巨大な data URI を送り返す代わりに null を返す
 * （ジャケットが 1 枚表示されないだけで済ませ、メモリ枯渇は起こさない）。
 */
export async function externalizeCoverArt(coverArt: string | null): Promise<string | null> {
  if (!coverArt) return null;
  if (!coverArt.startsWith('data:')) return coverArtToUrl(coverArt);
  try {
    const savedPath = await saveCoverArt(coverArt);
    if (savedPath.startsWith('data:')) return null; // 壊れた data URI
    return coverArtToUrl(savedPath);
  } catch (err) {
    console.error('Failed to externalize cover art', err);
    return null;
  }
}
