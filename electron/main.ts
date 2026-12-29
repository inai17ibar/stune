import { app, BrowserWindow, ipcMain, dialog, shell, protocol, net } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { scanDevice } from './services/library';
import { getConnectedWalkman, watchDevices, refreshDevices } from './services/device';
import { ejectDevice } from './services/eject';
import { copyTracks } from './services/transfer';
import { sanitizePathSegment, buildTransferFileName, computeSyncPlan } from './services/syncDiff';
import { scanMtpDevice, isMtpPath, mtpUpload, openMtpSession, isMtpCliAvailable, mtpBrowse, mtpDownloadFile, getMtpDevices, mtpDeleteFiles } from './services/mtp';
import { assertPathInside, isDevicePathInside } from './services/pathGuard';
import { deleteLibraryTracks, validateAudioDeletion, validateMtpDeletion, isWithin } from './services/fileDeletion';
import { secureWebContents, isAppDocument } from './services/windowSecurity';
import { pathToFileURL } from 'url';
import { importFilesIntoDb } from './services/importFiles';
import {
  loadLibraryDb,
  saveLibraryDb,
  scanFolderIntoDb,
  removeFolderFromDb,
  updateTrackCustomMeta,
  dbToLibrary,
  getLibraryDbLoadError,
  dbToLibraryMeta,
  getTracksRevision,
  tracksUnderFolder,
  type LibraryDatabase,
} from './services/libraryDb';

let libraryDb: LibraryDatabase | null = null;

let mainWindow: BrowserWindow | null = null;

const isDev = !app.isPackaged;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: 'sTunes',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#0d1117',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  secureWebContents(mainWindow.webContents, (url) => shell.openExternal(url));

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('ready-to-show', () => {
    mainWindow!.show();
    mainWindow!.focus();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Register custom protocols for serving local audio files and cover art
protocol.registerSchemesAsPrivileged([
  { scheme: 'stune-audio', privileges: { stream: true, bypassCSP: true } },
  { scheme: 'stune-cover', privileges: { stream: true, bypassCSP: true } },
]);

app.whenReady().then(() => {
  // Register file protocol handler for audio playback
  protocol.handle('stune-audio', (request) => {
    const filePath = decodeURIComponent(request.url.replace('stune-audio://', ''));
    return net.fetch('file://' + filePath);
  });

  // Register file protocol handler for cover art images
  protocol.handle('stune-cover', (request) => {
    const filePath = decodeURIComponent(request.url.replace('stune-cover://', ''));
    return net.fetch('file://' + filePath);
  });

  createWindow();

  // Watch for Walkman device connections
  watchDevices((devices) => {
    if (mainWindow) {
      mainWindow.webContents.send('devices-changed', devices);
    }
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});

function handleTrusted(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => any) {
  // eslint-disable-next-line no-restricted-syntax -- ここが唯一の ipcMain 登録箇所
  ipcMain.handle(channel, (event, ...args) => {
    const appUrl = isDev ? 'http://localhost:5173/' : pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame ||
        !isAppDocument(event.senderFrame.url, appUrl)) {
      throw new Error('Untrusted IPC sender');
    }
    return handler(event, ...args);
  });
}

// ===== IPC Handlers =====

// Select a folder for the music library
handleTrusted('select-library-folder', async () => {
  if (!mainWindow) return null;
  const defaultMusicPath = path.join(app.getPath('home'), 'Music');
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'treatPackageAsDirectory'],
    title: 'Select Music Library Folder',
    defaultPath: defaultMusicPath,
    message: 'Select a folder containing your music files',
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// Get connected Walkman devices
handleTrusted('get-devices', async () => {
  return await getConnectedWalkman();
});

// MTP 用 mtp-cli が利用可能か（サイドバーで表示用）
handleTrusted('is-mtp-cli-available', () => isMtpCliAvailable());

// Scan a specific Walkman device（USB マウント or MTP）
handleTrusted('scan-device', async (_event, mountPath: string) => {
  if (isMtpPath(mountPath)) return await scanMtpDevice(mountPath);
  return await scanDevice(mountPath);
});

// Compute a sync plan: diff the library against a device's current contents
handleTrusted('compute-sync-plan', async (_event, deviceMountPath: string) => {
  if (!libraryDb) {
    libraryDb = await loadLibraryDb();
  }
  const libraryTracks = Object.values(libraryDb.tracks);
  const device = isMtpPath(deviceMountPath)
    ? await scanMtpDevice(deviceMountPath)
    : await scanDevice(deviceMountPath);

  const plan = computeSyncPlan(libraryTracks, device.tracks, {
    musicRoot: device.musicPath,
  });

  // Strip heavy fields (coverArt) before sending over IPC
  const slim = (t: any) => ({
    filePath: t.filePath,
    fileName: t.fileName,
    title: t.title || '',
    artist: t.artist || '',
    album: t.album || '',
    trackNumber: t.trackNumber,
    fileSize: t.fileSize || 0,
  });

  return {
    toTransfer: plan.toTransfer.map(slim),
    toDelete: plan.toDelete.map(slim),
    matchedCount: plan.matched.length,
    // 同期先ストレージの容量（転送前の空き容量チェック用, #35）
    freeSpace: device.freeSpace,
    totalSpace: device.totalSpace,
  };
});

// Copy tracks from source to destination（USB または MTP へ）
handleTrusted(
  'copy-tracks',
  async (_event, args: { sourcePaths: string[]; destinationDir: string }) => {
    if (isMtpPath(args.destinationDir)) {
      const total = args.sourcePaths.length;
      const result = await mtpUpload(
        args.destinationDir,
        args.sourcePaths,
        '/MUSIC',
        (current, tot, currentFile) => {
          if (mainWindow) {
            mainWindow.webContents.send('transfer-progress', {
              totalFiles: tot,
              completedFiles: current,
              currentFile: currentFile.split('/').pop() || currentFile,
              percentage: Math.round((current / tot) * 100),
              status: current === tot ? 'completed' : 'transferring',
            });
          }
        }
      );
      if (!result.success && mainWindow) {
        mainWindow.webContents.send('transfer-progress', {
          totalFiles: total,
          completedFiles: 0,
          currentFile: '',
          percentage: 0,
          status: 'error',
          error: result.error,
        });
      }
      return {
        success: result.success,
        copiedCount: result.success ? total : 0,
        errors: result.error ? [result.error] : [],
      };
    }
    return await copyTracks(
      args.sourcePaths,
      args.destinationDir,
      (progress) => {
        if (mainWindow) {
          mainWindow.webContents.send('transfer-progress', progress);
        }
      }
    );
  }
);

// Copy tracks to device with Artist/Album directory structure
handleTrusted(
  'copy-tracks-structured',
  async (_event, args: { sourcePaths: string[]; deviceMountPath: string }) => {
    if (!libraryDb) {
      libraryDb = await loadLibraryDb();
    }
    const total = args.sourcePaths.length;
    const errors: string[] = [];
    let completed = 0;

    const isMtp = isMtpPath(args.deviceMountPath);

    // Build ordered filename: prefix with disc/track number so Walkman plays in order
    const tmpDir = isMtp ? path.join(app.getPath('temp'), 'stunes-transfer') : '';
    if (isMtp && tmpDir) {
      await fs.promises.mkdir(tmpDir, { recursive: true });
    }

    // MTP: 全トラックを 1 プロセス / 1 MTP セッションで転送する
    const mtpSession = isMtp ? await openMtpSession(args.deviceMountPath) : null;

    try {
      for (const filePath of args.sourcePaths) {
        const track = libraryDb.tracks[filePath];
        const artist = sanitizePathSegment(track?.artist || 'Unknown Artist');
        const album = sanitizePathSegment(track?.album || 'Unknown Album');
        const origFileName = path.basename(filePath);
        // Track-number-prefixed filename for correct playback order.
        // Shared with syncDiff so diff detection stays in lockstep with transfer.
        const destFileName = buildTransferFileName({
          filePath,
          fileName: origFileName,
          trackNumber: track?.trackNumber,
          discNumber: track?.discNumber,
        });

        if (mainWindow) {
          mainWindow.webContents.send('transfer-progress', {
            totalFiles: total,
            completedFiles: completed,
            currentFile: origFileName,
            percentage: Math.round((completed / total) * 100),
            status: 'transferring',
          });
        }

        try {
          if (isMtp) {
            const destDir = `/MUSIC/${artist}/${album}`;
            // Tags must not steer the upload out of the device MUSIC folder.
            if (!isDevicePathInside('/MUSIC', destDir)) {
              throw new Error(`refusing to upload outside /MUSIC: ${destDir}`);
            }
            // For MTP, create a symlink with the desired filename so mtp-cli uses it
            const symlinkPath = path.join(tmpDir, destFileName);
            try { await fs.promises.unlink(symlinkPath); } catch { /* ignore */ }
            await fs.promises.symlink(filePath, symlinkPath);
            console.log(`[transfer] MTP upload: ${destFileName} -> ${destDir} (storage: ${args.deviceMountPath})`);
            const res = mtpSession ? await mtpSession.uploadOne(symlinkPath, destDir) : null;
            try { await fs.promises.unlink(symlinkPath); } catch { /* ignore */ }
            // null = バイナリ未検出・セッションを開けない・プロセス異常終了・タイムアウト
            const uploadError = !res
              ? `MTP upload failed: no response (${destFileName})`
              : res.error;
            if (uploadError) {
              console.error(`[transfer] MTP upload failed: ${destFileName}: ${uploadError}`);
              errors.push(`${destFileName}: ${uploadError}`);
            }
          } else {
            // USB mount: create directory and copy file with prefixed name
            const musicRoot = path.join(args.deviceMountPath, 'MUSIC');
            const destDir = path.join(musicRoot, artist, album);
            const destPath = path.join(destDir, destFileName);
            // Tags must not steer the copy out of the device MUSIC folder — that
            // would write onto the Mac (e.g. /Volumes) and never show up in the
            // sync diff, so the track would be re-transferred forever.
            assertPathInside(musicRoot, destPath);
            await fs.promises.mkdir(destDir, { recursive: true });
            await fs.promises.copyFile(filePath, destPath);
          }
        } catch (err: any) {
          errors.push(`${origFileName}: ${err.message}`);
        }
        completed++;
      }
    } finally {
      await mtpSession?.close();
    }

    // Clean up temp directory
    if (isMtp && tmpDir) {
      try { await fs.promises.rm(tmpDir, { recursive: true }); } catch { /* ignore */ }
    }

    if (mainWindow) {
      mainWindow.webContents.send('transfer-progress', {
        totalFiles: total,
        completedFiles: total,
        currentFile: '',
        percentage: 100,
        status: errors.length > 0 ? 'error' : 'completed',
        error: errors.length > 0 ? errors.join('\n') : undefined,
      });
    }

    return { success: errors.length === 0, copiedCount: completed - errors.length, errors };
  }
);

// Delete tracks from a device (USB or MTP), then rescan to update the view
handleTrusted(
  'delete-device-tracks',
  async (_event, args: { mountPath: string; filePaths: string[] }) => {
    if (!args || typeof args.mountPath !== 'string' || !Array.isArray(args.filePaths) ||
        !args.filePaths.every((file) => typeof file === 'string')) throw new Error('Invalid deletion request');
    const devices = await getConnectedWalkman();
    if (!devices.some((device) => device.mountPath === args.mountPath)) throw new Error('Unknown device');
    // MTP device
    if (isMtpPath(args.mountPath)) {
      const storageId = args.mountPath.replace('mtp://', '').split('/')[0];
      const mtpPaths = args.filePaths.map((file) => validateMtpDeletion(args.mountPath, file));
      const result = await mtpDeleteFiles(storageId, mtpPaths);
      let device: any = null;
      try { device = await scanMtpDevice(args.mountPath); } catch { /* ignore */ }
      return {
        success: result.success,
        deletedCount: result.deletedCount,
        errors: result.error ? [result.error] : [],
        device,
      };
    }

    // USB-mounted device
    const errors: string[] = [];
    for (const filePath of args.filePaths) {
      try {
        const musicRoots = ['MUSIC', 'Music', 'music'].map((name) => path.join(args.mountPath, name));
        const canonicalMount = await fs.promises.realpath(args.mountPath);
        const allowedRoots: string[] = [];
        for (const root of musicRoots) {
          try {
            if (isWithin(canonicalMount, await fs.promises.realpath(root))) allowedRoots.push(root);
          } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
        }
        await validateAudioDeletion(filePath, allowedRoots);
        await fs.promises.unlink(filePath);

        // Clean up empty parent directories up to the MUSIC folder
        const musicRoot = path.join(args.mountPath, 'MUSIC');
        let dir = path.dirname(filePath);
        while (dir.startsWith(musicRoot + path.sep)) {
          const entries = await fs.promises.readdir(dir);
          if (entries.length === 0) {
            await fs.promises.rmdir(dir);
            dir = path.dirname(dir);
          } else {
            break;
          }
        }
      } catch (err: any) {
        errors.push(`${path.basename(filePath)}: ${err.message}`);
      }
    }

    // Rescan device to get updated track list
    const updatedDevice = await scanDevice(args.mountPath);

    return {
      success: errors.length === 0,
      deletedCount: args.filePaths.length - errors.length,
      errors,
      device: updatedDevice,
    };
  }
);

// Delete tracks from the library DB, optionally also from disk.
// Answers with the removed file paths, not the whole library: rebuilding and
// structured-cloning a 100k-track library for a one-track delete stalled the
// main process for ~1.7 s and pushed ~132 MB over IPC (#81). The renderer
// applies the delta to the library it already holds.
handleTrusted(
  'delete-library-tracks',
  async (_event, args: { filePaths: string[]; fromDisk: boolean }) => {
    if (!libraryDb) {
      libraryDb = await loadLibraryDb();
    }
    const { deletedCount, errors, removedFilePaths } = await deleteLibraryTracks(
      libraryDb,
      args.filePaths,
      args.fromDisk
    );

    await saveLibraryDb(libraryDb);
    return { removedFilePaths, deletedCount, errors };
  }
);

// ===== Library DB Handlers =====

// Load the persistent library database
handleTrusted('load-library-db', async () => {
  libraryDb = await loadLibraryDb();
  const loadError = getLibraryDbLoadError();
  if (loadError) return { ...dbToLibrary(libraryDb), dbLoadError: loadError };
  if (Object.keys(libraryDb.tracks).length > 0) return dbToLibrary(libraryDb);
  return null;
});

// Add a folder to the library and scan it
handleTrusted('add-library-folder', async (_event, folderPath: string) => {
  if (!libraryDb) {
    libraryDb = await loadLibraryDb();
  }
  libraryDb = await scanFolderIntoDb(libraryDb, folderPath, (current, total) => {
    if (mainWindow) {
      mainWindow.webContents.send('scan-progress', { current, total });
    }
  });
  await saveLibraryDb(libraryDb);
  return dbToLibrary(libraryDb);
});

// Rescan all library folders (incremental - only changed files)
handleTrusted('rescan-library', async () => {
  if (!libraryDb) {
    libraryDb = await loadLibraryDb();
  }
  // A folder that can't be read (e.g. unmounted drive) is reported and skipped;
  // its tracks are kept untouched (#41).
  const errors: string[] = [];
  const revisionBefore = getTracksRevision(libraryDb);
  for (const folderPath of [...libraryDb.libraryPaths]) {
    try {
      libraryDb = await scanFolderIntoDb(libraryDb, folderPath, (current, total) => {
        if (mainWindow) {
          mainWindow.webContents.send('scan-progress', { current, total });
        }
      });
    } catch (err) {
      errors.push(`${folderPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  await saveLibraryDb(libraryDb);
  // A rescan that found nothing new must not answer with a full-library payload:
  // at 100k tracks that was ~1.7 s of main-process work and ~132 MB of IPC for
  // zero changes (#81). `library: null` means "keep what you have".
  const changed = getTracksRevision(libraryDb) !== revisionBefore;
  return {
    library: changed ? dbToLibrary(libraryDb) : null,
    meta: dbToLibraryMeta(libraryDb),
    errors,
  };
});

// Remove a folder from the library.
// Like delete-library-tracks, this answers with the removed file paths so the
// renderer can patch its copy instead of receiving every remaining track (#81).
handleTrusted('remove-library-folder', async (_event, folderPath: string) => {
  if (!libraryDb) {
    libraryDb = await loadLibraryDb();
  }
  const removedFilePaths = tracksUnderFolder(libraryDb, folderPath);
  libraryDb = removeFolderFromDb(libraryDb, folderPath);
  await saveLibraryDb(libraryDb);
  return { removedFilePaths, meta: dbToLibraryMeta(libraryDb) };
});

// Update custom metadata for a track (rating, tags, etc.)
handleTrusted(
  'update-track-meta',
  async (
    _event,
    args: {
      filePath: string;
      updates: Partial<{
        rating: number;
        playCount: number;
        favorite: boolean;
        tags: string[];
        comment: string;
      }>;
    }
  ) => {
    if (!libraryDb) {
      libraryDb = await loadLibraryDb();
    }
    libraryDb = updateTrackCustomMeta(libraryDb, args.filePath, args.updates);
    await saveLibraryDb(libraryDb);
    return libraryDb.tracks[args.filePath] || null;
  }
);

// Get the library DB file path (for debugging / export)
handleTrusted('get-library-db-path', async () => {
  const userDataPath = app.getPath('userData');
  return path.join(userDataPath, 'sTuneLibrary.json');
});

// Set master folder (iTunes-style managed library folder)
handleTrusted('set-master-folder', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'マスターフォルダを選択',
    message: 'インポートした曲のコピー先フォルダを選択してください',
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  if (!libraryDb) {
    libraryDb = await loadLibraryDb();
  }
  libraryDb.masterFolder = result.filePaths[0];
  // Ensure it's also in libraryPaths so it gets scanned
  if (!libraryDb.libraryPaths.includes(libraryDb.masterFolder)) {
    libraryDb.libraryPaths.push(libraryDb.masterFolder);
  }
  await saveLibraryDb(libraryDb);
  // No track is added or removed here, only the folder list — so there is
  // nothing to resend but the metadata (#81). The folders themselves are picked
  // up by the next rescan, as before.
  return { masterFolder: libraryDb.masterFolder, meta: dbToLibraryMeta(libraryDb) };
});

// Browse MTP device directory (filtered)
handleTrusted('mtp-browse', async (_event, args: { storageId: string; path: string }) => {
  return await mtpBrowse(args.storageId, args.path);
});

// Download file from MTP device to temp directory for playback
handleTrusted('mtp-download-file', async (_event, args: { storageId: string; remotePath: string }) => {
  const tempDir = path.join(os.tmpdir(), 'stune-playback');
  if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
  return await mtpDownloadFile(args.storageId, args.remotePath, tempDir);
});

// Get MTP device info with all storages
handleTrusted('mtp-get-devices', async () => {
  return await getMtpDevices();
});

// Eject a device (USB: diskutil eject, MTP: セッション切断 + ケーブルを抜く案内)
handleTrusted('eject-device', async (_event, mountPath: string) => {
  const result = await ejectDevice(mountPath);
  if (result.success) {
    // ポーリング（3 秒間隔）を待たずに一覧を再取得する。
    // watchDevices のリスナー経由で renderer に devices-changed が届く
    await refreshDevices();
  }
  return result;
});

// Import files into library: select files, read metadata, copy to ~/Music/sTunes/Artist/Album/
handleTrusted('import-to-library', async () => {
  if (!mainWindow) return null;

  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    title: 'Import Music Files',
    filters: [
      { name: 'Audio Files', extensions: ['mp3', 'flac', 'wav', 'aac', 'm4a', 'aiff', 'aif', 'ogg', 'wma', 'dsf', 'dff', 'opus'] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  if (!libraryDb) {
    libraryDb = await loadLibraryDb();
  }

  const { imported, skipped, errors } = await importFilesIntoDb(
    libraryDb,
    result.filePaths,
    (current, total) => {
      if (mainWindow) {
        mainWindow.webContents.send('scan-progress', { current, total });
      }
    }
  );

  await saveLibraryDb(libraryDb);

  return { library: dbToLibrary(libraryDb), imported, skipped, errors };
});

// Import files by paths (for drag & drop - no dialog)
handleTrusted('import-files-by-path', async (_event, filePaths: string[]) => {
  if (!libraryDb) {
    libraryDb = await loadLibraryDb();
  }

  const AUDIO_EXTS = new Set(['.mp3', '.flac', '.wav', '.aac', '.m4a', '.aiff', '.aif', '.ogg', '.wma', '.dsf', '.dff', '.opus']);
  let imported = 0;
  const errors: string[] = [];

  // Separate directories and files
  const dirs: string[] = [];
  const files: string[] = [];
  for (const p of filePaths) {
    try {
      const stat = await fs.promises.stat(p);
      if (stat.isDirectory()) {
        dirs.push(p);
      } else if (AUDIO_EXTS.has(path.extname(p).toLowerCase())) {
        files.push(p);
      }
    } catch { /* skip invalid paths */ }
  }

  // Add directories as library folders
  let scannedDirs = 0;
  for (const dir of dirs) {
    try {
      libraryDb = await scanFolderIntoDb(libraryDb, dir, (current, total) => {
        if (mainWindow) {
          mainWindow.webContents.send('scan-progress', { current, total });
        }
      });
      scannedDirs++;
    } catch (err) {
      errors.push(`${dir}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Import individual files to managed folder
  const fileResult = await importFilesIntoDb(libraryDb, files, (current, total) => {
    if (mainWindow) {
      mainWindow.webContents.send('scan-progress', { current, total });
    }
  });
  imported += fileResult.imported;
  errors.push(...fileResult.errors);

  await saveLibraryDb(libraryDb);

  return {
    library: dbToLibrary(libraryDb),
    imported: imported + scannedDirs,
    skipped: fileResult.skipped,
    errors,
  };
});

// Get disk usage for a path
handleTrusted('get-disk-usage', async (_event, mountPath: string) => {
  try {
    const stats = await fs.promises.statfs(mountPath);
    return {
      total: stats.bsize * stats.blocks,
      free: stats.bsize * stats.bfree,
      used: stats.bsize * (stats.blocks - stats.bfree),
    };
  } catch {
    return null;
  }
});
