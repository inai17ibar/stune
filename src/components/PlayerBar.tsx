import { useEffect, useRef, useState, useCallback } from 'react';
import { useStore } from '../stores/useStore';

export default function PlayerBar() {
  const {
    nowPlaying,
    isPaused,
    playNext,
    playPrev,
    setPaused,
    togglePause,
    stopPlayback,
  } = useStore();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // Keep stable refs so the listeners registered once stay up to date
  const playNextRef = useRef(playNext);
  playNextRef.current = playNext;
  const setPausedRef = useRef(setPaused);
  setPausedRef.current = setPaused;

  // Create audio element once
  useEffect(() => {
    const audio = new Audio();
    audioRef.current = audio;

    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const onDurationChange = () => setDuration(audio.duration || 0);
    // 最後の曲なら playNext が nowPlaying を保持したまま停止状態にする
    const onEnded = () => playNextRef.current();
    const onPlay = () => setPausedRef.current(false);
    const onPause = () => setPausedRef.current(true);

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('durationchange', onDurationChange);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);

    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('durationchange', onDurationChange);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
    };
  }, []);

  // Update source when nowPlaying changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!nowPlaying) {
      audio.pause();
      audio.src = '';
      setCurrentTime(0);
      setDuration(0);
      return;
    }

    audio.src = `stune-audio://${encodeURIComponent(nowPlaying.filePath)}`;
    audio.play().catch(() => setPausedRef.current(true));
  }, [nowPlaying?.filePath]);

  // Reflect the store's play/pause state onto the audio element.
  // The element's own play/pause events write back through setPaused, so only
  // act when the two actually disagree.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !nowPlaying) return;
    if (isPaused) {
      if (!audio.paused) audio.pause();
    } else if (audio.paused) {
      // 最後まで再生し終わった曲を再開するときは先頭に戻す
      if (audio.ended) audio.currentTime = 0;
      audio.play().catch(() => setPausedRef.current(true));
    }
  }, [isPaused, nowPlaying?.filePath]);

  const stop = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.src = '';
    }
    setCurrentTime(0);
    setDuration(0);
    stopPlayback();
  }, [stopPlayback]);

  const seek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Number(e.target.value);
  }, []);

  if (!nowPlaying) return null;

  const fmt = (s: number) => {
    if (!s || !isFinite(s)) return '--:--';
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  return (
    <div className="global-player-bar">
      <div className="player-track-info">
        {nowPlaying.coverArt ? (
          <img className="player-cover" src={nowPlaying.coverArt} alt="" />
        ) : (
          <div className="player-cover placeholder">&#9835;</div>
        )}
        <div className="player-meta">
          <span className="player-title">{nowPlaying.title}</span>
          <span className="player-artist">{nowPlaying.artist}</span>
        </div>
      </div>
      <div className="player-controls">
        <button className="btn btn-icon" onClick={playPrev} title="Previous">
          &#9198;
        </button>
        <button
          className="btn btn-icon play-btn"
          onClick={togglePause}
          title={isPaused ? 'Play' : 'Pause'}
        >
          {isPaused ? '\u25B6' : '\u23F8'}
        </button>
        <button className="btn btn-icon" onClick={stop} title="Stop">
          &#9632;
        </button>
        <button className="btn btn-icon" onClick={playNext} title="Next">
          &#9197;
        </button>
      </div>
      <div className="player-seek">
        <span className="player-time">{fmt(currentTime)}</span>
        <input
          type="range"
          className="seek-bar"
          min={0}
          max={duration || 0}
          step={0.1}
          value={currentTime}
          onChange={seek}
        />
        <span className="player-time">{fmt(duration)}</span>
      </div>
    </div>
  );
}
