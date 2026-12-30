import * as fs from 'fs';
import * as path from 'path';
import { readTrackMetadata, isSupportedAudioFile } from './metadata';

async function walkDirectory(dir: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    // Skip hidden files/folders
    if (entry.name.startsWith('.')) continue;

    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const subFiles = await walkDirectory(fullPath);
      // Push element-wise: spreading >~125k entries throws RangeError (#59).
      for (const subFile of subFiles) files.push(subFile);
    } else if (isSupportedAudioFile(entry.name)) {
      files.push(fullPath);
    }
  }

  return files;
}

function groupIntoAlbums(tracks: any[]): any[] {
  const albumMap = new Map<string, any[]>();

  for (const track of tracks) {
    const key = `${track.albumArtist}:::${track.album}`;
    if (!albumMap.has(key)) {
      albumMap.set(key, []);
    }
    albumMap.get(key)!.push(track);
  }

  return Array.from(albumMap.entries()).map(([_key, albumTracks]) => {
    // Sort tracks by disc number then track number
    albumTracks.sort((a: any, b: any) => {
      const discA = a.discNumber || 1;
      const discB = b.discNumber || 1;
      if (discA !== discB) return discA - discB;
      return (a.trackNumber || 0) - (b.trackNumber || 0);
    });

    const firstTrack = albumTracks[0];
    return {
      name: firstTrack.album,
      artist: firstTrack.albumArtist,
      year: firstTrack.year,
      tracks: albumTracks,
      coverArt: albumTracks.find((t: any) => t.coverArt)?.coverArt || null,
    };
  });
}

export async function scanLibrary(folderPath: string): Promise<any> {
  const audioFiles = await walkDirectory(folderPath);

  // Process files in batches to avoid memory pressure.
  // Kept low on purpose: a single malformed file can make the parser allocate
  // far more than its file size, and the batch multiplies that by batchSize.
  const batchSize = 4;
  const tracks: any[] = [];

  for (let i = 0; i < audioFiles.length; i += batchSize) {
    const batch = audioFiles.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map((f) => readTrackMetadata(f))
    );
    tracks.push(...batchResults);
  }

  const albums = groupIntoAlbums(tracks);
  const totalSize = tracks.reduce((sum, t) => sum + t.fileSize, 0);

  return {
    rootPath: folderPath,
    tracks,
    albums,
    totalSize,
    lastScanned: new Date().toISOString(),
  };
}

/** Folder names a Walkman may use for its music root, in priority order. */
export const DEVICE_MUSIC_FOLDER_NAMES = ['MUSIC', 'Music', 'music'] as const;

/**
 * Every folder on a mounted device that may hold its music, in priority order.
 *
 * Single source of truth shared by scanning (`scanDevice`, which takes the
 * first entry) and the deletion allow-list in `main.ts` (which allows them
 * all), so the tracks we list are exactly the tracks that can be deleted.
 * Several names can match at once on a case-insensitive volume, hence a list.
 * Devices without any music folder (e.g. a volume named "SONY" or an SD card
 * with music at the root) fall back to the mount point itself.
 */
export async function resolveDeviceMusicRoots(mountPath: string): Promise<string[]> {
  const roots: string[] = [];
  for (const name of DEVICE_MUSIC_FOLDER_NAMES) {
    const candidate = path.join(mountPath, name);
    try {
      await fs.promises.access(candidate);
      roots.push(candidate);
    } catch {
      continue;
    }
  }
  return roots.length > 0 ? roots : [mountPath];
}

/** The folder a device's tracks are scanned from. */
export async function resolveDeviceMusicPath(mountPath: string): Promise<string> {
  return (await resolveDeviceMusicRoots(mountPath))[0];
}

export async function scanDevice(mountPath: string): Promise<any> {
  // NW-A300 stores music in MUSIC folder; otherwise scan the volume root
  const musicPath = await resolveDeviceMusicPath(mountPath);

  const library = await scanLibrary(musicPath);

  // Get disk usage
  let totalSpace = 0;
  let freeSpace = 0;
  try {
    const stats = await fs.promises.statfs(mountPath);
    totalSpace = stats.bsize * stats.blocks;
    freeSpace = stats.bsize * stats.bfree;
  } catch {
    // Disk stats not available
  }

  return {
    name: path.basename(mountPath),
    mountPath,
    musicPath,
    totalSpace,
    usedSpace: totalSpace - freeSpace,
    freeSpace,
    tracks: library.tracks,
    albums: library.albums,
  };
}
