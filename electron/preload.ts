import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('stune', {
  // Drag & Drop
  // Electron 32 で DOM の File.path が削除されたため、ドロップされた File の
  // 絶対パスは webUtils.getPathForFile() でしか取得できない（main process 不要）。
  // 取得できない場合は空文字を返し、呼び出し側（Sidebar）でユーザーに通知する。
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },

  // Library
  selectLibraryFolder: () => ipcRenderer.invoke('select-library-folder'),

  // Library DB (persistent JSON storage)
  loadLibraryDb: () => ipcRenderer.invoke('load-library-db'),
  addLibraryFolder: (folderPath: string) =>
    ipcRenderer.invoke('add-library-folder', folderPath),
  rescanLibrary: () => ipcRenderer.invoke('rescan-library'),
  removeLibraryFolder: (folderPath: string) =>
    ipcRenderer.invoke('remove-library-folder', folderPath),
  updateTrackMeta: (
    filePath: string,
    updates: Partial<{
      rating: number;
      playCount: number;
      favorite: boolean;
      tags: string[];
      comment: string;
    }>
  ) => ipcRenderer.invoke('update-track-meta', { filePath, updates }),
  getLibraryDbPath: () => ipcRenderer.invoke('get-library-db-path'),
  setMasterFolder: () => ipcRenderer.invoke('set-master-folder'),

  // Device
  getDevices: () => ipcRenderer.invoke('get-devices'),
  isMtpCliAvailable: () => ipcRenderer.invoke('is-mtp-cli-available'),
  scanDevice: (mountPath: string) =>
    ipcRenderer.invoke('scan-device', mountPath),
  getDiskUsage: (mountPath: string) =>
    ipcRenderer.invoke('get-disk-usage', mountPath),

  // Eject
  ejectDevice: (mountPath: string) =>
    ipcRenderer.invoke('eject-device', mountPath),

  // MTP Browse & Playback
  mtpBrowse: (storageId: string, path: string) =>
    ipcRenderer.invoke('mtp-browse', { storageId, path }),
  mtpDownloadFile: (storageId: string, remotePath: string) =>
    ipcRenderer.invoke('mtp-download-file', { storageId, remotePath }),
  mtpGetDevices: () => ipcRenderer.invoke('mtp-get-devices'),

  // Import
  importToLibrary: () => ipcRenderer.invoke('import-to-library'),
  importFilesByPath: (filePaths: string[]) =>
    ipcRenderer.invoke('import-files-by-path', filePaths),

  // Sync
  computeSyncPlan: (deviceMountPath: string) =>
    ipcRenderer.invoke('compute-sync-plan', deviceMountPath),

  // Transfer
  copyTracks: (sourcePaths: string[], destinationDir: string) =>
    ipcRenderer.invoke('copy-tracks', { sourcePaths, destinationDir }),
  copyTracksStructured: (sourcePaths: string[], deviceMountPath: string) =>
    ipcRenderer.invoke('copy-tracks-structured', { sourcePaths, deviceMountPath }),
  deleteLibraryTracks: (filePaths: string[], fromDisk: boolean) =>
    ipcRenderer.invoke('delete-library-tracks', { filePaths, fromDisk }),
  deleteDeviceTracks: (mountPath: string, filePaths: string[]) =>
    ipcRenderer.invoke('delete-device-tracks', { mountPath, filePaths }),

  // Event listeners
  onDevicesChanged: (callback: (devices: any[]) => void) => {
    const handler = (_event: any, devices: any[]) => callback(devices);
    ipcRenderer.on('devices-changed', handler);
    return () => ipcRenderer.removeListener('devices-changed', handler);
  },
  onTransferProgress: (callback: (progress: any) => void) => {
    const handler = (_event: any, progress: any) => callback(progress);
    ipcRenderer.on('transfer-progress', handler);
    return () => ipcRenderer.removeListener('transfer-progress', handler);
  },
  onScanProgress: (
    callback: (progress: { current: number; total: number }) => void
  ) => {
    const handler = (
      _event: any,
      progress: { current: number; total: number }
    ) => callback(progress);
    ipcRenderer.on('scan-progress', handler);
    return () => ipcRenderer.removeListener('scan-progress', handler);
  },
});
