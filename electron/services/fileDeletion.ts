import * as fs from 'fs';
import * as path from 'path';
import { isSupportedAudioFile } from './metadata';
import type { LibraryDatabase } from './libraryDb';

export function isWithin(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Check both lexical and canonical paths; never follow a file symlink for deletion. */
export async function validateAudioDeletion(file: string, roots: string[]): Promise<void> {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file) !== file || !isSupportedAudioFile(file)) {
    throw new Error('Invalid audio file path');
  }
  const root = roots.find((r) => path.isAbsolute(r) && isWithin(path.resolve(r), file));
  if (!root) throw new Error('File is outside the allowed folders');
  const canonicalRoot = await fs.promises.realpath(root);
  // Walk only genuinely missing components. An existing (including dangling)
  // symlink must resolve successfully and stay inside the canonical root.
  let ancestor = path.dirname(file);
  while (ancestor !== root) {
    try {
      await fs.promises.lstat(ancestor);
      break;
    } catch (error: any) {
      if (error.code !== 'ENOENT') throw error;
      ancestor = path.dirname(ancestor);
    }
  }
  const canonicalParent = await fs.promises.realpath(ancestor);
  if (canonicalParent !== canonicalRoot && !isWithin(canonicalRoot, canonicalParent)) {
    throw new Error('File parent escapes the allowed folder');
  }
  try {
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Only regular audio files may be deleted');
    const canonicalFile = await fs.promises.realpath(file);
    if (!isWithin(canonicalRoot, canonicalFile)) throw new Error('File escapes the allowed folder');
  } catch (error: any) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function deleteLibraryTracks(db: LibraryDatabase, files: unknown, fromDisk: unknown) {
  if (!Array.isArray(files) || !files.every((f) => typeof f === 'string') || typeof fromDisk !== 'boolean') {
    throw new Error('Invalid deletion request');
  }
  const errors: string[] = [];
  let deletedCount = 0;
  for (const file of new Set<string>(files)) {
    try {
      if (!Object.prototype.hasOwnProperty.call(db.tracks, file) || db.tracks[file].filePath !== file) {
        throw new Error('Track is not registered in the library');
      }
      if (fromDisk) {
        await validateAudioDeletion(file, [...db.libraryPaths, db.masterFolder]);
        try { await fs.promises.unlink(file); } catch (error: any) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      delete db.tracks[file];
      deletedCount++;
    } catch (error: any) {
      errors.push(`${file}: ${error.message}`);
    }
  }
  return { deletedCount, errors };
}

/**
 * Boundary shared by every MTP deletion target (song or folder): the path must
 * belong to the selected storage, sit *below* the music folder (so the music
 * root itself can never be the target), and be a plain normalized POSIX path
 * with no `..` segment and no backslash.
 * MTP paths use POSIX separators regardless of the host platform.
 */
function toMtpMusicPath(mount: string, target: string): string {
  let relative = target;
  if (target.startsWith('mtp://')) {
    if (!target.startsWith(mount + '/')) throw new Error('Track belongs to another MTP storage');
    relative = target.slice(mount.length);
  }
  if (!relative.startsWith('/MUSIC/') && !relative.startsWith('/Music/')) throw new Error('Track is outside MTP music folder');
  if (relative.includes('\\') || path.posix.normalize(relative) !== relative) throw new Error('Invalid MTP path');
  return relative;
}

/** A single song on an MTP device: must additionally be a supported audio file. */
export function validateMtpDeletion(mount: string, file: string): string {
  let relative: string;
  try {
    relative = toMtpMusicPath(mount, file);
  } catch (error: any) {
    // Keep the historical message for the generic path checks.
    throw error.message === 'Invalid MTP path' ? new Error('Invalid MTP audio path') : error;
  }
  if (!isSupportedAudioFile(relative)) throw new Error('Invalid MTP audio path');
  return relative;
}

/**
 * A folder on an MTP device (the 🗑 button on an MTP browser folder card).
 * Directories carry no audio extension, so they need their own validation
 * path — the song checker must keep requiring one. The music-folder,
 * traversal and separator guards are identical.
 */
export function validateMtpFolderDeletion(mount: string, dir: string): string {
  const relative = toMtpMusicPath(mount, dir);
  // A trailing slash would make the target ambiguous, and `/MUSIC/` would
  // otherwise slip past the "below the music folder" check above.
  if (relative.endsWith('/')) throw new Error('Invalid MTP folder path');
  if (isSupportedAudioFile(relative)) throw new Error('Invalid MTP folder path');
  return relative;
}

/**
 * Validate one deletion target chosen in the MTP browser. Audio files go
 * through the song checker, everything else through the folder checker; both
 * stay inside the device music folder.
 */
export function validateMtpDeletionTarget(mount: string, target: string): string {
  return isSupportedAudioFile(target)
    ? validateMtpDeletion(mount, target)
    : validateMtpFolderDeletion(mount, target);
}
