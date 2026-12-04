import { useEffect, useRef, useState } from "react";

const MAX = 5;
const MIN = 0.3;

function stamp(seconds) {
  const total = Math.max(0, Math.round(seconds));
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

function useFrames(url, duration) {
  const [frames, setFrames] = useState([]);
  useEffect(() => {
    if (!url || !duration) return undefined;
    let cancel = false;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    const canvas = document.createElement("canvas");
    canvas.width = 54;
    canvas.height = 72;
    const ctx = canvas.getContext("2d");
    const count = 14;
    const shots = [];
    const grab = (index) => new Promise((resolve) => {
      const at = Math.min(duration - 0.05, (duration * (index + 0.5)) / count);
      video.onseeked = () => {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        shots[index] = canvas.toDataURL("image/jpeg", 0.62);
        resolve();
      };
      video.currentTime = Math.max(0, at);
    });
    video.onloadeddata = async () => {
      for (let index = 0; index < count; index += 1) {
        if (cancel) return;
        await grab(index);
      }
      if (!cancel) setFrames(shots.filter(Boolean));
    };
    return () => {
      cancel = true;
      video.src = "";
    };
  }, [url, duration]);
  return frames;
}

export function TrimSheet({ file, url, duration, onClose, onSend }) {
  const videoRef = useRef(null);
  const stripRef = useRef(null);
  const dragRef = useRef(null);
  const rangeRef = useRef({ start: 0, end: Math.min(duration, MAX) });
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(Math.min(duration, MAX));
  const [name, setName] = useState(file.name.replace(/\.[^.]+$/, ""));
  const [hashtags, setHashtags] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const wasPlaying = useRef(false);
  const frames = useFrames(url, duration);

  useEffect(() => {
    rangeRef.current = { start, end };
  }, [start, end]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const tick = () => {
      if (dragRef.current) return;
      const range = rangeRef.current;
      if (video.currentTime >= range.end - 0.04 || video.currentTime < range.start - 0.08) video.currentTime = range.start;
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    video.addEventListener("timeupdate", tick);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    // No autoplay: just park on the first frame of the selection.
    const begin = () => { video.currentTime = rangeRef.current.start; };
    if (video.readyState >= 1) begin();
    else video.onloadeddata = begin;
    return () => {
      video.removeEventListener("timeupdate", tick);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.pause();
    };
  }, [url]);

  function onDown(event, mode) {
    event.preventDefault();
    event.stopPropagation();
    const origin = { mode, x: event.clientX, start, end };
    dragRef.current = true;
    const video = videoRef.current;
    wasPlaying.current = !!(video && !video.paused);
    if (video) video.pause();
    const move = (ev) => {
      const rect = stripRef.current.getBoundingClientRect();
      const delta = ((ev.clientX - origin.x) / rect.width) * duration;
      if (mode === "move") {
        const length = origin.end - origin.start;
        const next = Math.max(0, Math.min(origin.start + delta, duration - length));
        setStart(next);
        setEnd(next + length);
        if (video) video.currentTime = next;
        return;
      }
      if (mode === "start") {
        let next = origin.start + delta;
        next = Math.max(0, Math.min(next, origin.end - MIN));
        if (origin.end - next > MAX) next = origin.end - MAX;
        setStart(next);
        if (video) video.currentTime = next;
        return;
      }
      let next = origin.end + delta;
      next = Math.min(duration, Math.max(next, origin.start + MIN));
      if (next - origin.start > MAX) next = origin.start + MAX;
      setEnd(next);
      if (video) video.currentTime = Math.max(origin.start, next - 0.05);
    };
    const up = () => {
      dragRef.current = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (wasPlaying.current) videoRef.current?.play().catch(() => {});
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  async function send() {
    const title = name.trim();
    const hashtagss = hashtags.trim();
    if (!title) {
      setError("Name the clip.");
      return;
    }
    if (!hashtags) {
      setError("Add hashtags for the clip.");
      return;
    }
    if (end - start > MAX + 0.02) {
      setError("Keep the clip within 5 seconds.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSend({ file, start, end, name: title, hashtags: hashtagss });
    } catch (err) {
      setError(err.message || "The clip could not be uploaded.");
      setBusy(false);
    }
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (!video.paused) {
      video.pause();
      return;
    }
    video.muted = false;
    video.volume = 1;
    const range = rangeRef.current;
    if (video.currentTime < range.start || video.currentTime >= range.end - 0.05) video.currentTime = range.start;
    video.play().catch(() => {});
  }

  // Space plays/pauses this preview instead of the timeline behind the sheet.
  useEffect(() => {
    const onKey = (event) => {
      if (event.code !== "Space" || event.target.closest?.("input, textarea, select, button")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) togglePlay();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const left = (start / duration) * 100;
  const width = ((end - start) / duration) * 100;

  return (
    <div className="trim-sheet" role="presentation">
      <div className="trim-card">
        <div className="trim-stage">
          <video ref={videoRef} className="trim-video" src={url} playsInline onClick={togglePlay} />
          <button
            className={"trim-play" + (playing ? " on" : "")}
            type="button"
            aria-label={playing ? "Pause" : "Play"}
            title={playing ? "Pause (Space)" : "Play (Space)"}
            onClick={togglePlay}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {playing ? <><path d="M9 5v14" /><path d="M15 5v14" /></> : <path d="M8 5.5v13l11-6.5z" />}
            </svg>
          </button>
        </div>
        <label className="trim-name">
          Desribe clip
          <input placeholder="стример орет в ответ на оскорбления" onChange={(event) => setName(event.target.value)} maxLength={80} disabled={busy} />
        </label>
        <label className="trim-hashtags">
          Hashtags for clip
          <input placeholder="#example #hashtags" onChange={(event) => setHashtags(event.target.value)} maxLength={120} disabled={busy} />
        </label>
        <div className="trim-strip" ref={stripRef}>
          <div className="trim-frames">
            {frames.map((frame, index) => <img key={index} src={frame} alt="" />)}
          </div>
          <div className="trim-window" style={{ left: left + "%", width: width + "%" }} onPointerDown={(event) => onDown(event, "move")}>
            <b>{stamp(end - start)}</b>
            <i className="trim-handle left" onPointerDown={(event) => onDown(event, "start")} />
            <i className="trim-handle right" onPointerDown={(event) => onDown(event, "end")} />
          </div>
        </div>
        <p className="trim-hint">Up to 5 seconds. Drag the edges or the clip itself.</p>
        {error && <p className="export-error">{error}</p>}
        <p className="trim-rights">By clicking Upload, you confirm that you own the rights to this clip and allow anyone on nurlax to use it in their own videos.</p>
        <div className="export-actions">
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="export" type="button" onClick={send} disabled={busy}>{busy ? "Uploading…" : "Upload"}</button>
        </div>
      </div>
    </div>
  );
}

export function measureVideo(file) {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0) {
        URL.revokeObjectURL(url);
        reject(new Error("This video has no length."));
        return;
      }
      resolve({ url, duration });
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This video could not be opened."));
    };
    video.src = url;
  });
}
