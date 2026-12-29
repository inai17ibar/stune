import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { app } from 'electron';
import { readTrackMetadata, isSupportedAudioFile } from './metadata';

// ===== Types =====

export interface TrackRecord {
  filePath: string;
  fileName: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  year: number | undefined;
  trackNumber: number | undefined;
  discNumber: number | undefined;
  genre: string;
  duration: number;
  bitrate: number | undefined;
  sampleRate: number | undefined;
  format: string;
  fileSize: number;
  coverArt: string | null; // path to cover art file (covers/<hash>.jpg) or data: URI
  // File tracking
  lastModified: number; // file mtime in ms
  dateAdded: string; // ISO string
  // Custom metadata
  rating: number; // 0-5
  playCount: number;
  favorite: boolean;
  tags: string[];
  comment: string;
}

export interface LibraryDatabase {
  version: number;
  libraryPaths: string[];
  /** マスターフォルダ: インポートした曲のコピー先。iTunes の "iTunes Media" に相当 */
  masterFolder: string;
  lastScanned: string;
  tracks: Record<string, TrackRecord>; // keyed by filePath
}

/**
 * A track as sent to the renderer: identical to {@link TrackRecord} except that
 * `coverArt` is a `stune-cover://` URL instead of an on-disk path.
 */
export type LibraryTrackView = TrackRecord;

export interface LibraryAlbumView {
  name: string;
  artist: string;
  year: number | undefined;
  tracks: LibraryTrackView[];
  coverArt: string | null;
}

/**
 * The non-track parts of the library view. Handlers that answer with a delta
 * send this instead of a whole library so the renderer can still refresh the
 * folder list / master folder / scan time (#81).
 */
export interface LibraryMetaView {
  rootPath: string;
  libraryPaths: string[];
  masterFolder: string;
  lastScanned: string;
}

export interface LibraryView extends LibraryMetaView {
  tracks: LibraryTrackView[];
  albums: LibraryAlbumView[];
  totalSize: number;
}

// ===== Track-set revision (#81) =====
// Handlers that mutate the DB need to know whether anything actually changed,
// so a no-op rescan doesn't answer with a full-library IPC payload. Every place
// that adds, replaces or removes a record in `db.tracks` bumps this counter.
// Kept in a WeakMap rather than on the DB so it is never written to disk.

const trackRevisions = new WeakMap<LibraryDatabase, number>();

/** Current track-set revision. Compare before/after a mutation to detect no-ops. */
export function getTracksRevision(db: LibraryDatabase): number {
  return trackRevisions.get(db) ?? 0;
}

/** Record that `db.tracks` changed. Must be called by every mutation site. */
export function bumpTracksRevision(db: LibraryDatabase): void {
  trackRevisions.set(db, (trackRevisions.get(db) ?? 0) + 1);
}

// ===== Helpers =====

function getDbDir(): string {
  return app.getPath('userData');
}

function getDbPath(): string {
  return path.join(getDbDir(), 'sTuneLibrary.json');
}

function getCoversDir(): string {
  return path.join(getDbDir(), 'covers');
}

function getDefaultMasterFolder(): string {
  return path.join(app.getPath('music'), 'sTunes');
}

export const CURRENT_DB_VERSION = 1;

function createEmptyDb(): LibraryDatabase {
  return {
    version: CURRENT_DB_VERSION,
    libraryPaths: [],
    masterFolder: getDefaultMasterFolder(),
    lastScanned: new Date().toISOString(),
    tracks: {},
  };
}

/**
 * カバーアートの base64 データをファイルに保存し、パスを返す。
 * 既に保存済みなら既存パスを返す。
 */
async function saveCoverArt(dataUri: string): Promise<string> {
  const coversDir = getCoversDir();
  await fs.promises.mkdir(coversDir, { recursive: true });

  // data:image/jpeg;base64,... → extract
  const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return dataUri; // not a data URI, return as-is

  const mimeType = match[1];
  const base64Data = match[2];
  const hash = crypto.createHash('md5').update(base64Data.slice(0, 1000)).digest('hex');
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
function coverArtToUrl(coverArt: string | null): string | null {
  if (!coverArt) return null;
  if (coverArt.startsWith('data:')) return coverArt;
  return `stune-cover://${encodeURIComponent(coverArt)}`;
}

// ===== Core Functions =====

/**
 * 旧アプリ名 (sTune) の DB が存在する場合はマイグレーションする。
 */
async function migrateOldDb(): Promise<void> {
  const newDbPath = getDbPath();
  let data: string | null = null;
  try {
    data = await fs.promises.readFile(newDbPath, 'utf-8');
  } catch (err) {
    // Only a missing file falls through to looking for old DBs (#44).
    // Any other read error: leave the file alone for loadLibraryDb to handle.
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') return;
  }
  if (data !== null) {
    // New DB already exists, check if it has meaningful data
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      // Exists but unparseable: never copy an old DB over it (#44).
      return;
    }
    // Anything loadLibraryDb would quarantine (bad shape, unsupported version)
    // must be left alone so it can be quarantined, not overwritten (#44).
    if (validateParsedDb(parsed) !== null) return;
    const db = parsed as unknown as LibraryDatabase;
    if (Object.keys(db.tracks).length > 0) return; // Has data, skip migration
  }

  // Look for old DB in sibling directories
  const userDataDir = getDbDir();
  const parentDir = path.dirname(userDataDir);
  const oldCandidates = ['sTune', 'stune'];
  for (const oldName of oldCandidates) {
    const oldDbPath = path.join(parentDir, oldName, 'sTuneLibrary.json');
    try {
      await fs.promises.access(oldDbPath);
      console.log(`Migrating library DB from ${oldDbPath}`);
      await fs.promises.mkdir(path.dirname(newDbPath), { recursive: true });
      await fs.promises.copyFile(oldDbPath, newDbPath);
      // Also copy covers directory if it exists
      const oldCoversDir = path.join(parentDir, oldName, 'covers');
      const newCoversDir = getCoversDir();
      try {
        await fs.promises.access(oldCoversDir);
        await fs.promises.cp(oldCoversDir, newCoversDir, { recursive: true });
      } catch { /* no covers to migrate */ }
      return;
    } catch {
      continue;
    }
  }
}

// ===== Load error state (#44) =====

export interface LibraryDbLoadError {
  /** Complete user-facing Japanese sentence */
  message: string;
  quarantinedTo: string | null;
  saveBlocked: boolean;
  reason: 'parse' | 'read' | 'version' | 'shape';
}

let lastLoadError: LibraryDbLoadError | null = null;
let saveBlocked = false;

export function getLibraryDbLoadError(): LibraryDbLoadError | null {
  return lastLoadError;
}

function clearLoadErrorState(): void {
  lastLoadError = null;
  saveBlocked = false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate a JSON-parsed library DB. Returns the reason it is unusable, or null
 * if it can be loaded. Shared by loadLibraryDb and migrateOldDb so migration
 * never overwrites a file that loading would quarantine.
 */
function validateParsedDb(parsed: unknown): 'shape' | 'version' | null {
  if (!isPlainObject(parsed) || !isPlainObject(parsed.tracks)) return 'shape';
  if (parsed.libraryPaths !== undefined) {
    if (!Array.isArray(parsed.libraryPaths)) return 'shape';
    if (!parsed.libraryPaths.every((p) => typeof p === 'string')) return 'shape';
  }
  for (const track of Object.values(parsed.tracks)) {
    if (!isPlainObject(track)) return 'shape';
    // Fields downstream code dereferences unconditionally (coverArt.startsWith
    // in the save path and in dbToLibrary) must have the expected type when
    // present; legacy records may omit them.
    if (track.coverArt !== undefined && track.coverArt !== null && typeof track.coverArt !== 'string') {
      return 'shape';
    }
    if (track.tags !== undefined && !Array.isArray(track.tags)) return 'shape';
  }
  if (parsed.version !== undefined && parsed.version !== CURRENT_DB_VERSION) return 'version';
  return null;
}

/**
 * The DB file exists but cannot be used. Move it aside so the next save can't
 * overwrite it; if that fails, block saving for the rest of the process.
 */
async function handleCorruptDb(
  dbPath: string,
  reason: LibraryDbLoadError['reason'],
  error: unknown
): Promise<LibraryDatabase> {
  console.error(`Library DB could not be loaded (${reason}): ${dbPath}`, error);
  const quarantinePath = dbPath + '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-');
  try {
    await fs.promises.rename(dbPath, quarantinePath);
    saveBlocked = false;
    lastLoadError = {
      message:
        `ライブラリデータベースを読み込めませんでした。元のファイルは「${path.basename(quarantinePath)}」に退避し、空のライブラリで起動しました。`,
      quarantinedTo: quarantinePath,
      saveBlocked: false,
      reason,
    };
  } catch (renameErr) {
    console.error(`Failed to quarantine corrupt library DB: ${dbPath}`, renameErr);
    saveBlocked = true;
    lastLoadError = {
      message:
        'ライブラリデータベースを読み込めず、バックアップも作成できませんでした。元のファイルを上書きしないよう、ライブラリの保存を停止しています。',
      quarantinedTo: null,
      saveBlocked: true,
      reason,
    };
  }
  return createEmptyDb();
}

// ===== DB file lock (#44) =====
// Serializes the operations that read-and-maybe-quarantine the DB file (load)
// against the operation that atomically replaces it (save rename). Without
// this, a save finishing while a load is quarantining a corrupt file could
// replace the live file first, and the quarantine rename would then move the
// newly saved snapshot instead of the file that failed validation.
// Neither side calls the other while holding the lock, so this cannot deadlock.
let dbFileLockChain: Promise<void> = Promise.resolve();

function withDbFileLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = dbFileLockChain.then(fn, fn);
  dbFileLockChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

let loadInFlight: Promise<LibraryDatabase> | null = null;

/**
 * Concurrent callers share one in-flight load, so two loads of a corrupt file
 * can't race the quarantine rename (the loser would fail the rename and flip
 * the state to saveBlocked after a successful quarantine).
 */
export function loadLibraryDb(): Promise<LibraryDatabase> {
  if (loadInFlight) return loadInFlight;
  const p: Promise<LibraryDatabase> = withDbFileLock(() => doLoadLibraryDb()).finally(() => {
    if (loadInFlight === p) loadInFlight = null;
  });
  loadInFlight = p;
  return p;
}

async function doLoadLibraryDb(): Promise<LibraryDatabase> {
  await migrateOldDb();
  const dbPath = getDbPath();

  let data: string;
  try {
    data = await fs.promises.readFile(dbPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      // First run: no DB yet.
      clearLoadErrorState();
      return createEmptyDb();
    }
    return handleCorruptDb(dbPath, 'read', err);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch (err) {
    return handleCorruptDb(dbPath, 'parse', err);
  }

  const invalid = validateParsedDb(parsed);
  if (invalid === 'shape') {
    return handleCorruptDb(dbPath, 'shape', new Error('Unexpected library DB structure'));
  }
  if (invalid === 'version') {
    return handleCorruptDb(
      dbPath,
      'version',
      new Error(`Unsupported library DB version: ${String((parsed as { version?: unknown }).version)}`)
    );
  }

  const db = parsed as unknown as LibraryDatabase;
  // Legacy files without a version field are treated as version 1.
  if (db.version === undefined) db.version = CURRENT_DB_VERSION;
  if (db.libraryPaths === undefined) db.libraryPaths = [];
  // Migration: add masterFolder for existing DBs
  if (!db.masterFolder) {
    db.masterFolder = getDefaultMasterFolder();
  }
  clearLoadErrorState();
  return db;
}

/**
 * Track records whose cover art has already been extracted by a save.
 * Records are replaced wholesale when metadata is re-read, and nothing mutates
 * `coverArt` in place (the only assignment is inside the save itself), so a
 * processed record's coverArt cannot become a fresh data URI. Skipping them
 * avoids re-walking every record on each save, and also stops malformed data
 * URIs (which saveCoverArt returns as-is) from being re-processed every time.
 */
const coverArtProcessed = new WeakSet<TrackRecord>();

const SAVE_BLOCKED_MESSAGE =
  '破損したライブラリデータベースをバックアップできなかったため、上書きを防ぐために保存を停止しています。';

async function doSaveLibraryDb(db: LibraryDatabase): Promise<void> {
  return withDbFileLock(() => doSaveLibraryDbLocked(db));
}

async function doSaveLibraryDbLocked(db: LibraryDatabase): Promise<void> {
  // Checked here (not only in saveLibraryDb) so saves already in flight and
  // queued follow-ups started via runSave also honour the block (#44).
  if (saveBlocked) throw new Error(SAVE_BLOCKED_MESSAGE);
  const dbPath = getDbPath();
  const dir = path.dirname(dbPath);
  await fs.promises.mkdir(dir, { recursive: true });

  // Extract cover art to files before saving to keep DB small
  for (const track of Object.values(db.tracks)) {
    if (coverArtProcessed.has(track)) continue;
    if (track.coverArt && track.coverArt.startsWith('data:')) {
      track.coverArt = await saveCoverArt(track.coverArt);
    }
    coverArtProcessed.add(track);
  }

  // Compact JSON (no pretty-print indentation): the file is machine-read only
  // (loadLibraryDb just JSON.parses it), and compact output is ~25–34% smaller
  // and faster to write at 100k tracks (#60). Older pretty-printed files still load.
  const tmpPath = dbPath + '.tmp';
  await fs.promises.writeFile(tmpPath, JSON.stringify(db), 'utf-8');
  // A load may have blocked saving while this write was in progress.
  if (saveBlocked) throw new Error(SAVE_BLOCKED_MESSAGE);
  await fs.promises.rename(tmpPath, dbPath);
}

// ===== Save coalescing (#60) =====
// At most one save runs at a time. Calls made while a save is in flight collapse
// into a single follow-up run that serializes the most recent `db` passed. All
// callers share the same in-memory db object (mutated before saving), so the
// follow-up snapshot includes every coalesced caller's change.

interface PendingSave {
  db: LibraryDatabase;
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

let saveInFlight: Promise<void> | null = null;
let pendingSave: PendingSave | null = null;

function runSave(db: LibraryDatabase): Promise<void> {
  // Clear the in-flight marker and start any queued follow-up before the
  // caller's promise settles, whether this write succeeded or failed — a
  // failed save must not strand the follow-up.
  const run = doSaveLibraryDb(db).finally(() => {
    saveInFlight = null;
    const next = pendingSave;
    pendingSave = null;
    if (next) {
      runSave(next.db).then(next.resolve, next.reject);
    }
  });
  saveInFlight = run;
  return run;
}

export function saveLibraryDb(db: LibraryDatabase): Promise<void> {
  if (saveBlocked) {
    return Promise.reject(new Error(SAVE_BLOCKED_MESSAGE));
  }
  if (!saveInFlight) {
    return runSave(db);
  }
  if (pendingSave) {
    pendingSave.db = db;
    return pendingSave.promise;
  }
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  pendingSave = { db, promise, resolve, reject };
  return promise;
}

/**
 * Recursively collect supported audio files under `dir`.
 * - Top-level readdir failure throws (the folder is unreadable, e.g. an unmounted
 *   drive) so callers never mistake it for an empty folder (#41).
 * - Subdirectory readdir failure records the directory in `unreadableDirs` and
 *   contributes no files for that subtree.
 */
async function walkDirectory(
  dir: string,
  unreadableDirs: string[],
  isTopLevel = true
): Promise<string[]> {
  const files: string[] = [];
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (isTopLevel) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Cannot read library folder ${dir}: ${reason}`, { cause: err });
    }
    unreadableDirs.push(dir);
    return files;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const subFiles = await walkDirectory(fullPath, unreadableDirs, false);
      // Push element-wise: spreading >~125k entries throws RangeError (#59).
      for (const subFile of subFiles) files.push(subFile);
    } else if (isSupportedAudioFile(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

/**
 * Scan a folder and merge results into the library database.
 * Only reads metadata for new or modified files; preserves custom metadata for unchanged files.
 */
export async function scanFolderIntoDb(
  db: LibraryDatabase,
  folderPath: string,
  onProgress?: (current: number, total: number) => void
): Promise<LibraryDatabase> {
  // Walk before mutating anything: if the folder can't be read, this throws and
  // the DB (tracks and libraryPaths) is left untouched (#41).
  const unreadableDirs: string[] = [];
  const audioFiles = await walkDirectory(folderPath, unreadableDirs);

  if (!db.libraryPaths.includes(folderPath)) {
    db.libraryPaths.push(folderPath);
  }
  // Kept low on purpose: a single malformed file can make the parser allocate
  // far more than its file size, and the batch multiplies that by batchSize.
  const batchSize = 4;
  let processed = 0;

  for (let i = 0; i < audioFiles.length; i += batchSize) {
    const batch = audioFiles.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (filePath) => {
        try {
          const stats = await fs.promises.stat(filePath);
          const mtime = stats.mtimeMs;
          const existing = db.tracks[filePath];

          // Skip if file hasn't changed since last scan
          // BUT re-read if existing data is all defaults (previous failed read)
          const existingIsDefault = existing
            && existing.artist === 'Unknown Artist'
            && existing.album === 'Unknown Album';
          if (existing && existing.lastModified === mtime && !existingIsDefault) {
            return;
          }

          // Read fresh metadata
          const meta = await readTrackMetadata(filePath);

          // Don't overwrite good data with fallback "Unknown" values
          // If metadata read returned defaults AND we have existing good data, keep existing
          const isMetaDefault = meta.artist === 'Unknown Artist' && meta.album === 'Unknown Album';
          if (isMetaDefault && existing && existing.artist !== 'Unknown Artist') {
            // Keep existing metadata, just update file info.
            // Replaced rather than mutated in place: dbToLibrary's incremental
            // cache detects changed records by identity (#81).
            if (existing.lastModified === mtime && existing.fileSize === meta.fileSize) return;
            db.tracks[filePath] = { ...existing, lastModified: mtime, fileSize: meta.fileSize };
            bumpTracksRevision(db);
            return;
          }

          db.tracks[filePath] = {
            ...meta,
            lastModified: mtime,
            dateAdded: existing?.dateAdded || new Date().toISOString(),
            rating: existing?.rating ?? 0,
            playCount: existing?.playCount ?? 0,
            favorite: existing?.favorite ?? false,
            tags: existing?.tags ?? [],
            comment: existing?.comment ?? '',
          };
          bumpTracksRevision(db);
        } catch {
          // Skip files that can't be read
        }
      })
    );
    processed += batch.length;
    onProgress?.(Math.min(processed, audioFiles.length), audioFiles.length);
  }

  // Remove tracks that no longer exist on disk (only for this folder).
  // Use a Set: scanning the array per track made this O(tracks × files) (#56).
  // Tracks inside unreadable subdirectories are kept: we can't tell whether
  // they still exist (#41).
  const audioFileSet = new Set(audioFiles);
  const isInUnreadableDir = (filePath: string) =>
    unreadableDirs.some((d) => filePath === d || filePath.startsWith(d + path.sep));
  for (const filePath of Object.keys(db.tracks)) {
    if (filePath.startsWith(folderPath)) {
      if (!audioFileSet.has(filePath) && !isInUnreadableDir(filePath)) {
        delete db.tracks[filePath];
        bumpTracksRevision(db);
      }
    }
  }

  db.lastScanned = new Date().toISOString();
  return db;
}

/**
 * File paths of every track registered under `folderPath`.
 * Shared by removeFolderFromDb and the `remove-library-folder` handler, so the
 * delta the renderer is told about always matches what was actually removed (#81).
 */
export function tracksUnderFolder(db: LibraryDatabase, folderPath: string): string[] {
  return Object.keys(db.tracks).filter((filePath) => filePath.startsWith(folderPath));
}

/**
 * Remove a folder from the library and delete all its tracks from the DB.
 */
export function removeFolderFromDb(
  db: LibraryDatabase,
  folderPath: string
): LibraryDatabase {
  db.libraryPaths = db.libraryPaths.filter((p) => p !== folderPath);
  for (const filePath of tracksUnderFolder(db, folderPath)) {
    delete db.tracks[filePath];
    bumpTracksRevision(db);
  }
  return db;
}

/**
 * Update custom metadata for a specific track.
 */
export function updateTrackCustomMeta(
  db: LibraryDatabase,
  filePath: string,
  updates: Partial<Pick<TrackRecord, 'rating' | 'playCount' | 'favorite' | 'tags' | 'comment'>>
): LibraryDatabase {
  const track = db.tracks[filePath];
  if (track) {
    // Replaced rather than mutated in place: dbToLibrary's incremental cache
    // detects changed records by identity (#81).
    db.tracks[filePath] = { ...track, ...updates };
    bumpTracksRevision(db);
  }
  return db;
}

// ===== DB -> renderer view (#81) =====
// `dbToLibrary` used to rebuild the whole view from scratch on every call:
// copy all 100k records, re-bucket them into albums, re-sort every album.
// That alone was ~560 ms at 100k tracks. Instead, the per-track view objects
// and the album buckets are cached per DB and only the buckets touched by
// changed/added/removed records are rebuilt. The result is structurally
// identical to a from-scratch rebuild — same album order, same track order,
// same `Various Artists` collapsing — just reused where nothing changed.

interface CachedTrackView {
  /** The record this view was built from; replaced records fail the identity check. */
  source: TrackRecord;
  /** `source.coverArt` at build time: the save path rewrites it in place. */
  sourceCoverArt: string | null;
  view: LibraryTrackView;
  albumKey: string;
  /** Mark-and-sweep marker, so deletions are found without a second key Set. */
  token: number;
}

interface LibraryViewCache {
  tracks: Map<string, CachedTrackView>;
  albums: Map<string, LibraryAlbumView>;
}

const libraryViewCaches = new WeakMap<LibraryDatabase, LibraryViewCache>();
let viewSweepToken = 0;

function albumKeyOf(track: Pick<TrackRecord, 'albumArtist' | 'artist' | 'album'>): string {
  return `${track.albumArtist || track.artist}\0${track.album}`;
}

function compareTrackOrder(a: LibraryTrackView, b: LibraryTrackView): number {
  const discA = a.discNumber || 1;
  const discB = b.discNumber || 1;
  if (discA !== discB) return discA - discB;
  return (a.trackNumber || 0) - (b.trackNumber || 0);
}

function buildAlbumView(albumTracks: LibraryTrackView[]): LibraryAlbumView {
  albumTracks.sort(compareTrackOrder);
  const first = albumTracks[0];
  // Use albumArtist if consistent, otherwise "Various Artists"
  const artists = new Set(albumTracks.map((t) => t.albumArtist));
  return {
    name: first.album,
    artist: artists.size === 1 ? first.albumArtist : 'Various Artists',
    year: first.year,
    tracks: albumTracks,
    coverArt: albumTracks.find((t) => t.coverArt)?.coverArt || null,
  };
}

/** The library view's non-track fields. Cheap: no per-track work. */
export function dbToLibraryMeta(db: LibraryDatabase): LibraryMetaView {
  return {
    rootPath: db.libraryPaths.join('; '),
    libraryPaths: db.libraryPaths,
    masterFolder: db.masterFolder,
    lastScanned: db.lastScanned,
  };
}

/** Drop the cached view of a DB. Only needed by tests that assert cache behaviour. */
export function clearLibraryViewCache(db: LibraryDatabase): void {
  libraryViewCaches.delete(db);
}

/**
 * Convert the DB into the Library format expected by the frontend.
 * Converts cover art file paths to `stune-cover://` URLs for display without
 * reading the image files (the stune-cover protocol handler serves them on
 * demand). Data URIs pass through unchanged.
 *
 * Note: callers that only changed a handful of tracks should send the renderer
 * a delta instead of this whole thing — the IPC structured clone of a 100k-track
 * library costs ~1.1 s on its own, which no amount of caching here can avoid (#81).
 */
export function dbToLibrary(db: LibraryDatabase): LibraryView {
  let cache = libraryViewCaches.get(db);
  if (!cache) {
    cache = { tracks: new Map(), albums: new Map() };
    libraryViewCaches.set(db, cache);
  }

  const filePaths = Object.keys(db.tracks);
  const token = ++viewSweepToken;
  const dirtyAlbumKeys = new Set<string>();
  const albumOrder: string[] = [];
  const seenAlbumKeys = new Set<string>();
  const tracks: LibraryTrackView[] = new Array(filePaths.length);
  let totalSize = 0;

  for (let i = 0; i < filePaths.length; i++) {
    const filePath = filePaths[i];
    const record = db.tracks[filePath];
    let entry = cache.tracks.get(filePath);
    if (!entry || entry.source !== record || entry.sourceCoverArt !== record.coverArt) {
      if (entry) {
        // The record may have moved to a different album; both buckets change.
        dirtyAlbumKeys.add(entry.albumKey);
      }
      const albumKey = albumKeyOf(record);
      entry = {
        source: record,
        sourceCoverArt: record.coverArt,
        view: { ...record, coverArt: coverArtToUrl(record.coverArt) },
        albumKey,
        token,
      };
      cache.tracks.set(filePath, entry);
      dirtyAlbumKeys.add(albumKey);
    } else {
      entry.token = token;
    }
    tracks[i] = entry.view;
    totalSize += record.fileSize;
    if (!seenAlbumKeys.has(entry.albumKey)) {
      seenAlbumKeys.add(entry.albumKey);
      albumOrder.push(entry.albumKey);
    }
  }

  // Sweep: cached views whose record is no longer in the DB.
  if (cache.tracks.size !== filePaths.length) {
    for (const [filePath, entry] of cache.tracks) {
      if (entry.token !== token) {
        dirtyAlbumKeys.add(entry.albumKey);
        cache.tracks.delete(filePath);
      }
    }
  }

  if (dirtyAlbumKeys.size > 0) {
    // Re-bucket only the affected albums. Members are collected in DB key order
    // so a from-scratch rebuild and an incremental one sort identically.
    const members = new Map<string, LibraryTrackView[]>();
    for (const key of dirtyAlbumKeys) members.set(key, []);
    for (const filePath of filePaths) {
      const entry = cache.tracks.get(filePath)!;
      members.get(entry.albumKey)?.push(entry.view);
    }
    for (const [key, albumTracks] of members) {
      if (albumTracks.length === 0) {
        cache.albums.delete(key);
      } else {
        cache.albums.set(key, buildAlbumView(albumTracks));
      }
    }
  }

  const albums = albumOrder.map((key) => cache.albums.get(key)!);

  return { ...dbToLibraryMeta(db), tracks, albums, totalSize };
}
