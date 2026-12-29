interface STuneAPI {
  selectLibraryFolder: () => Promise<string | null>;

  // Library DB (persistent JSON storage)
  loadLibraryDb: () => Promise<any | null>;
  addLibraryFolder: (folderPath: string) => Promise<any>;
  /**
   * `library` is null when the rescan found no track changes: there is nothing
   * to resend, so the renderer keeps the library it already has (#81).
   */
  rescanLibrary: () => Promise<{
    library: any | null;
    meta: import('./types').LibraryMeta;
    errors: string[];
  }>;
  /** Answers with a delta: the removed paths, not the surviving library (#81). */
  removeLibraryFolder: (
    folderPath: string
  ) => Promise<{ removedFilePaths: string[]; meta: import('./types').LibraryMeta }>;
  updateTrackMeta: (
    filePath: string,
    updates: Partial<{
      rating: number;
      playCount: number;
      favorite: boolean;
      tags: string[];
      comment: string;
    }>
  ) => Promise<any>;
  getLibraryDbPath: () => Promise<string>;
  setMasterFolder: () => Promise<{
    masterFolder: string;
    meta: import('./types').LibraryMeta;
  } | null>;

  // Device
  getDevices: () => Promise<any[]>;
  isMtpCliAvailable: () => Promise<boolean>;
  scanDevice: (mountPath: string) => Promise<any>;
  getDiskUsage: (mountPath: string) => Promise<any>;

  // Eject
  ejectDevice: (mountPath: string) => Promise<{
    success: boolean;
    message: string;
    /** MTP のようにユーザーが物理的にケーブルを抜く必要がある場合 true */
    requiresManualDisconnect?: boolean;
  }>;

  // MTP Browse & Playback
  mtpBrowse: (storageId: string, path: string) => Promise<any[]>;
  mtpDownloadFile: (storageId: string, remotePath: string) => Promise<string | null>;
  mtpGetDevices: () => Promise<any[]>;

  // Import
  importToLibrary: () => Promise<{ library: any; imported: number; skipped: number; errors: string[] } | null>;
  importFilesByPath: (filePaths: string[]) => Promise<{ library: any; imported: number; skipped: number; errors: string[] }>;

  // Sync
  computeSyncPlan: (deviceMountPath: string) => Promise<{
    toTransfer: import('./types').SyncPlanTrack[];
    toDelete: import('./types').SyncPlanTrack[];
    matchedCount: number;
    freeSpace?: number;
    totalSpace?: number;
  }>;

  // Transfer
  copyTracks: (
    sourcePaths: string[],
    destinationDir: string
  ) => Promise<{ success: boolean; copiedCount: number; errors: string[] }>;
  copyTracksStructured: (
    sourcePaths: string[],
    deviceMountPath: string
  ) => Promise<{ success: boolean; copiedCount: number; errors: string[] }>;
  /** Answers with a delta: the removed paths, not the surviving library (#81). */
  deleteLibraryTracks: (
    filePaths: string[],
    fromDisk: boolean
  ) => Promise<{ removedFilePaths: string[]; deletedCount: number; errors: string[] }>;
  deleteDeviceTracks: (
    mountPath: string,
    filePaths: string[]
  ) => Promise<{ success: boolean; deletedCount: number; errors: string[]; device: any }>;

  // Event listeners
  onDevicesChanged: (callback: (devices: any[]) => void) => () => void;
  onTransferProgress: (callback: (progress: any) => void) => () => void;
  onScanProgress: (
    callback: (progress: { current: number; total: number }) => void
  ) => () => void;
}

interface Window {
  stune: STuneAPI;
}
