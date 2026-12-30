// Electron 32 で DOM の File.path が削除されたため、ドロップされた File から
// 絶対パスを得るには preload が公開する webUtils.getPathForFile() を使う必要がある。
// ここはその呼び出しをまとめ、失敗を握りつぶさずに呼び出し側へ返すためのユーティリティ。

export interface ResolvedDropPaths {
  /** 解決できた絶対パス */
  paths: string[];
  /** パスを解決できなかったファイル名（通知に使う） */
  failedNames: string[];
}

/**
 * ドロップされた FileList を絶対パスの配列に変換する。
 *
 * @param files   DataTransfer.files
 * @param getPathForFile preload 経由の webUtils.getPathForFile
 */
export function resolveDroppedPaths(
  files: ArrayLike<File>,
  getPathForFile: (file: File) => string
): ResolvedDropPaths {
  const paths: string[] = [];
  const failedNames: string[] = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    let resolved = '';
    try {
      resolved = getPathForFile(file) || '';
    } catch {
      resolved = '';
    }
    if (resolved) {
      paths.push(resolved);
    } else {
      failedNames.push(file?.name || `file#${i + 1}`);
    }
  }

  return { paths, failedNames };
}

/** 解決できなかったファイルをユーザーに伝えるメッセージ（最大3件まで列挙） */
export function describeFailedDrop(failedNames: string[]): string {
  const shown = failedNames.slice(0, 3).join(', ');
  const rest = failedNames.length - Math.min(3, failedNames.length);
  const suffix = rest > 0 ? ` ほか${rest}件` : '';
  return `ファイルのパスを取得できませんでした: ${shown}${suffix}`;
}
