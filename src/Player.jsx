import { useEffect, useRef, useState } from "react";
import { timecode } from "./timecode.js";
import { t } from "./i18n.js";

const HIDE_AFTER = 2200;

// Video player: tap to play/pause, scrubbable progress, time, sound, fullscreen.
// Controls fade out while playing and come back on any touch or mouse move.
export function Player({ src, onMissing }) {
  const boxRef = useRef(null);
  const videoRef = useRef(null);
  const barRef = useRef(null);
  const hideTimer = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shown, setShown] = useState(true);
  const [scrubbing, setScrubbing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [autoMuted, setAutoMuted] = useState(false); // the browser refused sound on autoplay

  // Start with sound if the browser allows it, muted otherwise.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.play().catch(() => {
      video.muted = true;
      setAutoMuted(true);
      video.play().catch(() => {});
    });
  }, [src]);

  // Smooth progress: clips are seconds long, timeupdate alone is too coarse.
  useEffect(() => {
    if (!playing) return undefined;
    let frame = 0;
    const tick = () => {
      if (videoRef.current) setTime(videoRef.current.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  useEffect(() => () => clearTimeout(hideTimer.current), []);

  function poke() {
    setShown(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setShown(false);
    }, HIDE_AFTER);
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
    poke();
  }

  function toggleMute(event) {
    event.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    if (!video.muted) video.volume = 1;
    setAutoMuted(false);
    poke();
  }

  // After a muted autoplay the first tap anywhere turns the sound on.
  function unmute() {
    const video = videoRef.current;
    if (!video) return;
    video.muted = false;
    video.volume = 1;
    setAutoMuted(false);
    if (video.paused) video.play().catch(() => {});
    poke();
  }

  function toggleFullscreen(event) {
    event.stopPropagation();
    const box = boxRef.current;
    const video = videoRef.current;
    if (document.fullscreenElement) document.exitFullscreen();
    else if (box?.requestFullscreen) box.requestFullscreen().catch(() => {});
    else if (video?.webkitEnterFullscreen) {
      // iPhone: the system player has no way to unmute, so bring the sound back before entering it.
      video.muted = false;
      setAutoMuted(false);
      video.webkitEnterFullscreen();
    }
  }

  function seekTo(clientX) {
    const bar = barRef.current;
    const video = videoRef.current;
    if (!bar || !video || !duration) return;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    video.currentTime = ratio * duration;
    setTime(video.currentTime);
  }

  function startScrub(event) {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setScrubbing(true);
    seekTo(event.clientX);
    poke();
  }

  function keys(event) {
    const video = videoRef.current;
    if (!video) return;
    if (event.key === " " || event.key === "k") { event.preventDefault(); togglePlay(); }
    else if (event.key === "m") toggleMute(event);
    else if (event.key === "f") toggleFullscreen(event);
    else if (event.key === "ArrowLeft") { video.currentTime = Math.max(0, video.currentTime - 1); poke(); }
    else if (event.key === "ArrowRight") { video.currentTime = Math.min(duration, video.currentTime + 1); poke(); }
  }

  const progress = duration ? (time / duration) * 100 : 0;
  const visible = shown || !playing || scrubbing;

  return (
    <div
      ref={boxRef}
      className={"player" + (visible ? " controls-on" : "") + (loaded ? "" : " skeleton")}
      tabIndex={0}
      onKeyDown={keys}
      onPointerMove={(event) => { if (event.pointerType === "mouse") poke(); }}
      onPointerLeave={(event) => { if (event.pointerType === "mouse" && playing) setShown(false); }}
      onClick={() => {
        if (autoMuted) unmute();
        // On touch the first tap only reveals the controls, like YouTube.
        else if (!visible && matchMedia("(pointer: coarse)").matches) poke();
        else togglePlay();
      }}
    >
      <video
        ref={videoRef}
        src={src}
        playsInline
        webkit-playsinline="true"
        loop
        preload="auto"
        onLoadedData={() => setLoaded(true)}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || 0)}
        onPlay={() => { setPlaying(true); poke(); }}
        onPause={() => { setPlaying(false); setShown(true); }}
        onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
        onTimeUpdate={(event) => { if (!playing) setTime(event.currentTarget.currentTime); }}
        onError={onMissing}
      />

      {autoMuted && (
        <button type="button" className="player-unmute" onClick={(event) => { event.stopPropagation(); unmute(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" /><path d="m16 9.5 5 5M21 9.5l-5 5" /></svg>
          {t("Tap for sound", "Включить звук")}
        </button>
      )}

      {loaded && !playing && (
        <span className="player-big" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" /></svg>
        </span>
      )}

      <div className="player-bar" onClick={(event) => event.stopPropagation()}>
        <div
          ref={barRef}
          className={"player-track" + (scrubbing ? " active" : "")}
          role="slider"
          aria-label={t("Seek", "Перемотка")}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration * 10) / 10}
          aria-valuenow={Math.round(time * 10) / 10}
          onPointerDown={startScrub}
          onPointerMove={(event) => { if (scrubbing) seekTo(event.clientX); }}
          onPointerUp={() => setScrubbing(false)}
          onPointerCancel={() => setScrubbing(false)}
        >
          <div className="player-rail"><div className="player-fill" style={{ width: progress + "%" }} /></div>
          <div className="player-knob" style={{ left: progress + "%" }} />
        </div>
        <div className="player-row">
          <button type="button" className="player-btn" onClick={(event) => { event.stopPropagation(); togglePlay(); }} aria-label={playing ? t("Pause", "Пауза") : t("Play", "Смотреть")}>
            <svg viewBox="0 0 24 24" className="fill">
              {playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 5.5v13l10.5-6.5z" />}
            </svg>
          </button>
          <button type="button" className="player-btn" onClick={toggleMute} aria-label={muted ? t("Unmute", "Включить звук") : t("Mute", "Выключить звук")}>
            <svg viewBox="0 0 24 24">
              <path className="fill-path" d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" />
              {muted ? <path d="m16 9.5 5 5M21 9.5l-5 5" /> : <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />}
            </svg>
          </button>
          <span className="player-time">{timecode(time)} / {timecode(duration)}</span>
          <button type="button" className="player-btn player-full" onClick={toggleFullscreen} aria-label={t("Full screen", "На весь экран")}>
            <svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></svg>
          </button>
        </div>
      </div>
    </div>
  );
}
