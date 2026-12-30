import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from '../useStore';
import type { Album, WalkmanDevice } from '../../types';

function device(mountPath: string): WalkmanDevice {
  return { name: mountPath, mountPath } as WalkmanDevice;
}

beforeEach(() => {
  useStore.setState({
    devices: [],
    activeDevice: null,
    viewMode: 'library',
  });
});

describe('removeDevice', () => {
  it('removes the ejected device from the list', () => {
    useStore.getState().setDevices([
      device('/Volumes/WALKMAN'),
      device('mtp://65537'),
    ]);

    useStore.getState().removeDevice('/Volumes/WALKMAN');

    expect(useStore.getState().devices.map((d) => d.mountPath)).toEqual([
      'mtp://65537',
    ]);
  });

  it('returns to the library view when the ejected device was open', () => {
    const walkman = device('/Volumes/WALKMAN');
    useStore.getState().setDevices([walkman]);
    useStore.getState().setActiveDevice(walkman);
    expect(useStore.getState().viewMode).toBe('device');

    useStore.getState().removeDevice('/Volumes/WALKMAN');

    expect(useStore.getState().activeDevice).toBeNull();
    expect(useStore.getState().viewMode).toBe('library');
  });

  it('keeps the current view when another device is ejected', () => {
    const walkman = device('/Volumes/WALKMAN');
    useStore.getState().setDevices([walkman, device('/Volumes/SD_CARD')]);
    useStore.getState().setActiveDevice(walkman);

    useStore.getState().removeDevice('/Volumes/SD_CARD');

    expect(useStore.getState().activeDevice?.mountPath).toBe('/Volumes/WALKMAN');
    expect(useStore.getState().viewMode).toBe('device');
  });

  it('is a no-op for an unknown mount path', () => {
    useStore.getState().setDevices([device('/Volumes/WALKMAN')]);

    useStore.getState().removeDevice('/Volumes/GONE');

    expect(useStore.getState().devices).toHaveLength(1);
  });
});

describe('setSelectedAlbumKey', () => {
  beforeEach(() => {
    useStore.setState({ selectedAlbumKey: null, viewMode: 'albums' });
  });

  it('stores only artist + name, never the track snapshot', () => {
    const album = {
      name: 'Kick',
      artist: 'Beck',
      year: 2020,
      coverArt: 'stune-cover:///old.jpg',
      tracks: [{ filePath: '/music/kick/1.flac' }],
    } as unknown as Album;

    useStore.getState().setSelectedAlbumKey(album);

    expect(useStore.getState().selectedAlbumKey).toEqual({
      artist: 'Beck',
      name: 'Kick',
    });
  });

  it('clears the selection with null', () => {
    useStore.getState().setSelectedAlbumKey({ artist: 'Beck', name: 'Kick' });
    useStore.getState().setSelectedAlbumKey(null);
    expect(useStore.getState().selectedAlbumKey).toBeNull();
  });

  it('is reset when the view changes', () => {
    useStore.getState().setSelectedAlbumKey({ artist: 'Beck', name: 'Kick' });
    useStore.getState().setViewMode('library');
    expect(useStore.getState().selectedAlbumKey).toBeNull();
  });
});
