// Repro: USB デバイス画面で選んだ曲が、サイドバーで "All Tracks" に戻っても
// selectedTracks に残り続ける。ライブラリ画面はそれを「ライブラリの選択」として扱う。
import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from '../useStore';
import type { WalkmanDevice } from '../../types';

const device = (mountPath: string) =>
  ({ name: mountPath, mountPath } as WalkmanDevice);

beforeEach(() => {
  useStore.setState({
    devices: [],
    activeDevice: null,
    viewMode: 'library',
    selectedTracks: new Set(),
  });
});

describe('selection scope between device view and library view', () => {
  it('drops device-track selection when the user switches back to a library view', () => {
    const walkman = device('/Volumes/WALKMAN');
    useStore.getState().setDevices([walkman]);
    useStore.getState().setActiveDevice(walkman); // sidebar: click the device
    expect(useStore.getState().viewMode).toBe('device');

    // DeviceView: tick two tracks that live on the Walkman
    useStore.getState().selectAllTracks([
      '/Volumes/WALKMAN/MUSIC/Artist/Album/01 a.flac',
      '/Volumes/WALKMAN/MUSIC/Artist/Album/02 b.flac',
    ]);

    // sidebar: click "All Tracks" / "Albums" / "Artists"
    useStore.getState().setViewMode('library');

    // LibraryView would otherwise offer "選択中の 2 曲を転送" for device paths
    expect([...useStore.getState().selectedTracks]).toEqual([]);
  });
});
