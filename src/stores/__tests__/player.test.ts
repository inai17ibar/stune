import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from '../useStore';
import type { TrackMetadata } from '../../types';

function track(filePath: string): TrackMetadata {
  return {
    filePath,
    fileName: filePath,
    title: filePath,
    artist: 'Artist',
    album: 'Album',
    coverArt: null,
    duration: 100,
  } as TrackMetadata;
}

const album = [track('/a/1.flac'), track('/a/2.flac'), track('/a/3.flac')];

beforeEach(() => {
  useStore.setState({ nowPlaying: null, playlist: [], isPaused: false });
});

describe('playAlbum', () => {
  it('starts playing the chosen track in a non-paused state', () => {
    useStore.getState().playAlbum(album, 1);

    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/2.flac');
    expect(useStore.getState().isPaused).toBe(false);
    expect(useStore.getState().playlist).toHaveLength(3);
  });

  it('resumes playback when re-starting a paused track', () => {
    useStore.getState().playAlbum(album, 0);
    useStore.getState().togglePause();
    expect(useStore.getState().isPaused).toBe(true);

    useStore.getState().playAlbum(album, 0);

    expect(useStore.getState().isPaused).toBe(false);
  });
});

describe('togglePause', () => {
  it('keeps nowPlaying and the playlist when pausing', () => {
    useStore.getState().playAlbum(album, 1);

    useStore.getState().togglePause();

    expect(useStore.getState().isPaused).toBe(true);
    // プレイヤーバーと再生キューは残る（行の ⏸ は「停止」ではない）
    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/2.flac');
    expect(useStore.getState().playlist).toHaveLength(3);
  });

  it('resumes on the second toggle', () => {
    useStore.getState().playAlbum(album, 1);

    useStore.getState().togglePause();
    useStore.getState().togglePause();

    expect(useStore.getState().isPaused).toBe(false);
    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/2.flac');
  });

  it('still allows playNext while paused', () => {
    useStore.getState().playAlbum(album, 0);
    useStore.getState().togglePause();

    useStore.getState().playNext();

    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/2.flac');
    expect(useStore.getState().isPaused).toBe(false);
  });

  it('is a no-op when nothing is playing', () => {
    useStore.getState().togglePause();

    expect(useStore.getState().nowPlaying).toBeNull();
    expect(useStore.getState().isPaused).toBe(false);
  });
});

describe('setPaused', () => {
  it('mirrors the audio element state while a track is loaded', () => {
    useStore.getState().playAlbum(album, 0);

    useStore.getState().setPaused(true);
    expect(useStore.getState().isPaused).toBe(true);

    useStore.getState().setPaused(false);
    expect(useStore.getState().isPaused).toBe(false);
  });

  it('ignores pause events once playback has been stopped', () => {
    useStore.getState().setPaused(true);

    expect(useStore.getState().isPaused).toBe(false);
  });
});

describe('playNext', () => {
  it('advances to the following track', () => {
    useStore.getState().playAlbum(album, 0);

    useStore.getState().playNext();

    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/2.flac');
    expect(useStore.getState().isPaused).toBe(false);
  });

  it('keeps the last track visible and stops after the album ends', () => {
    useStore.getState().playAlbum(album, 2);

    useStore.getState().playNext();

    // プレイヤーバーも再生中ハイライトも消えない
    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/3.flac');
    expect(useStore.getState().isPaused).toBe(true);
    expect(useStore.getState().playlist).toHaveLength(3);
  });

  it('restarts the last track when play is pressed after the album ended', () => {
    useStore.getState().playAlbum(album, 2);
    useStore.getState().playNext();

    useStore.getState().togglePause();

    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/3.flac');
    expect(useStore.getState().isPaused).toBe(false);
  });

  it('is a no-op with no playlist', () => {
    useStore.getState().playNext();

    expect(useStore.getState().nowPlaying).toBeNull();
  });
});

describe('playPrev', () => {
  it('goes back to the previous track and resumes playback', () => {
    useStore.getState().playAlbum(album, 1);
    useStore.getState().togglePause();

    useStore.getState().playPrev();

    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/1.flac');
    expect(useStore.getState().isPaused).toBe(false);
  });

  it('keeps the first track playing at the head of the playlist', () => {
    useStore.getState().playAlbum(album, 0);

    useStore.getState().playPrev();

    expect(useStore.getState().nowPlaying?.filePath).toBe('/a/1.flac');
    expect(useStore.getState().isPaused).toBe(false);
  });
});

describe('stopPlayback', () => {
  it('clears nowPlaying and the paused flag', () => {
    useStore.getState().playAlbum(album, 1);
    useStore.getState().togglePause();

    useStore.getState().stopPlayback();

    expect(useStore.getState().nowPlaying).toBeNull();
    expect(useStore.getState().isPaused).toBe(false);
  });
});
