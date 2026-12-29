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

export interface ScanOptions {
  /** Called after each batch so the UI can show "N / M". */
  onProgress?: (current: number, total: number) => void;
  /**
   * Enables the mtime+size metadata cache for this root (#80).
   * Scans sharing a key reuse each other's parsed metadata.
   */
  cacheKey?: string;
}

interface MetaCacheEntry {
  mtimeMs: number;
  size: number;
  track: any;
}

/**
 * Parsed metadata per scan root, keyed by file path (#80).
 *
 * The cached track objects are the very same objects held by the device
 * snapshot below, so keeping them costs no extra memory beyond the snapshot
 * the delete path needs anyway.
 */
const metaCache = new Map<string, Map<string, MetaCacheEntry>>();

/** Last scan result per device mount path, so deletions need no rescan (#80). */
const deviceSnapshots = new Map<string, any>();

/** Cap the number of remembered roots; devices come and go. */
const MAX_CACHED_ROOTS = 4;

function rememberCache(key: string, cache: Map<string, MetaCacheEntry>): void {
  metaCache.delete(key);
  metaCache.set(key, cache);
  while (metaCache.size > MAX_CACHED_ROOTS) {
    const oldest = metaCache.keys().next().value;
    if (oldest === undefined) break;
    metaCache.delete(oldest);
  }
}

export async function scanLibrary(
  folderPath: string,
  options: ScanOptions = {}
): Promise<any> {
  const audioFiles = await walkDirectory(folderPath);

  // Process files in batches to avoid memory pressure.
  // Kept low on purpose: a single malformed file can make the parser allocate
  // far more than its file size, and the batch multiplies that by batchSize.
  const batchSize = 4;
  const tracks: any[] = [];

  const { cacheKey, onProgress } = options;
  const previous = cacheKey ? metaCache.get(cacheKey) : undefined;
  // Built fresh every scan: files that disappeared simply drop out.
  const nextCache = cacheKey ? new Map<string, MetaCacheEntry>() : undefined;

  onProgress?.(0, audioFiles.length);

  for (let i = 0; i < audioFiles.length; i += batchSize) {
    const batch = audioFiles.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (filePath) => {
        let stats: fs.Stats | null = null;
        try {
          stats = await fs.promises.stat(filePath);
        } catch {
          // Unreadable stat: fall through and let the parser decide.
        }

        // Unchanged since the last scan? Reuse the parsed metadata (#80).
        const cached = previous?.get(filePath);
        if (
          cached &&
          stats &&
          cached.mtimeMs === stats.mtimeMs &&
          cached.size === stats.size
        ) {
          nextCache?.set(filePath, cached);
          return cached.track;
        }

        const track = await readTrackMetadata(filePath);
        if (stats) {
          nextCache?.set(filePath, {
            mtimeMs: stats.mtimeMs,
            size: stats.size,
            track,
          });
        }
        return track;
      })
    );
    // Push element-wise: spreading a huge batch result can throw RangeError.
    for (const track of batchResults) tracks.push(track);
    onProgress?.(Math.min(tracks.length, audioFiles.length), audioFiles.length);
  }

  if (cacheKey && nextCache) rememberCache(cacheKey, nextCache);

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

async function readDiskUsage(mountPath: string): Promise<{ totalSpace: number; freeSpace: number }> {
  try {
    const stats = await fs.promises.statfs(mountPath);
    return {
      totalSpace: stats.bsize * stats.blocks,
      freeSpace: stats.bsize * stats.bfree,
    };
  } catch {
    // Disk stats not available
    return { totalSpace: 0, freeSpace: 0 };
  }
}

export async function scanDevice(
  mountPath: string,
  options: ScanOptions = {}
): Promise<any> {
  // NW-A300 stores music in MUSIC folder
  const possiblePaths = [
    path.join(mountPath, 'MUSIC'),
    path.join(mountPath, 'Music'),
    path.join(mountPath, 'music'),
    mountPath,
  ];

  let musicPath = mountPath;
  for (const p of possiblePaths) {
    try {
      await fs.promises.access(p);
      musicPath = p;
      break;
    } catch {
      continue;
    }
  }

  const library = await scanLibrary(musicPath, {
    onProgress: options.onProgress,
    cacheKey: options.cacheKey ?? `device:${mountPath}`,
  });

  const { totalSpace, freeSpace } = await readDiskUsage(mountPath);

  const device = {
    name: path.basename(mountPath),
    mountPath,
    musicPath,
    totalSpace,
    usedSpace: totalSpace - freeSpace,
    freeSpace,
    tracks: library.tracks,
    albums: library.albums,
  };

  deviceSnapshots.set(mountPath, device);
  return device;
}

/**
 * Drop the given files from the remembered device snapshot (#80).
 *
 * Deleting a track is the cheapest possible change: we already know which
 * paths went away, so there is nothing to re-read from the device. Returns
 * null when no snapshot is available (e.g. the app restarted), so the caller
 * can fall back to a full scan.
 */
export async function removeTracksFromDeviceSnapshot(
  mountPath: string,
  removedPaths: string[]
): Promise<any | null> {
  const snapshot = deviceSnapshots.get(mountPath);
  if (!snapshot) return null;

  const removed = new Set(removedPaths);
  const tracks = snapshot.tracks.filter((t: any) => !removed.has(t.filePath));

  const cache = metaCache.get(`device:${mountPath}`);
  if (cache) for (const filePath of removed) cache.delete(filePath);

  // Freeing files changes the free space, and statfs is cheap.
  const { totalSpace, freeSpace } = await readDiskUsage(mountPath);

  const device = {
    ...snapshot,
    totalSpace,
    usedSpace: totalSpace - freeSpace,
    freeSpace,
    tracks,
    albums: groupIntoAlbums(tracks),
  };

  deviceSnapshots.set(mountPath, device);
  return device;
}

/** Forget cached scan data (tests, and devices that went away). */
export function clearDeviceScanCache(mountPath?: string): void {
  if (mountPath === undefined) {
    metaCache.clear();
    deviceSnapshots.clear();
    return;
  }
  metaCache.delete(`device:${mountPath}`);
  deviceSnapshots.delete(mountPath);
}
