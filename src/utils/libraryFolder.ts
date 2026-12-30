/**
 * Helpers for removing a library folder from the sidebar.
 *
 * Removing a folder also drops every TrackRecord under it from the library DB
 * (see `removeFolderFromDb` in `electron/services/libraryDb.ts`), taking
 * dateAdded / rating / playCount / tags with it. There is no undo, so the UI
 * has to spell out the damage before asking for confirmation.
 */

/**
 * Count the library tracks that a folder removal would delete.
 *
 * This intentionally mirrors `removeFolderFromDb`'s plain `startsWith` match so
 * that the number shown in the confirmation is exactly the number of records
 * that will disappear from the DB.
 */
export function countTracksInFolder(
  tracks: readonly { filePath: string }[],
  folderPath: string
): number {
  if (!folderPath) return 0;
  let count = 0;
  for (const track of tracks) {
    if (track.filePath.startsWith(folderPath)) count += 1;
  }
  return count;
}

/** Display name for a folder path (last path segment, falling back to the path). */
export function folderDisplayName(folderPath: string): string {
  const segments = folderPath.split('/').filter((s) => s.length > 0);
  return segments.length > 0 ? segments[segments.length - 1] : folderPath;
}

/**
 * Build the confirmation message shown before a library folder is removed.
 * Names the folder, the number of tracks lost, and that files stay on disk.
 */
export function buildRemoveFolderConfirmMessage(
  folderPath: string,
  trackCount: number
): string {
  const name = folderDisplayName(folderPath);
  if (trackCount === 0) {
    return `「${name}」をライブラリから外しますか？ディスク上のファイルは残ります。`;
  }
  return `「${name}」をライブラリから外しますか？${trackCount} 曲の評価・再生回数・タグ・追加日も消え、取り消せません。ディスク上のファイルは残ります。`;
}
