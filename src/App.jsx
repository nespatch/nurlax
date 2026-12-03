import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Timeline } from "./Timeline.jsx";
import { loadProject, saveProject } from "./db.js";
import { fitClips, frameSize, mediaHasSound, mediaLength, renderMp4 } from "./export.js";
import { supabase } from "./supabase.js";
import { trimVideo } from "./trim.js";
import { TrimSheet, measureVideo } from "./TrimSheet.jsx";
import { drawFrame, mediaInto, motionAt, objectRect, projectDuration, TRANSITION_DURATION, visualLayers } from "./frame.js";

const TELEGRAM_URL = "https://t.me/+TLvXD9rJTKNkNDJi";
const ZOOMS = [24, 36, 48, 72, 108, 144, 216];
const START_LEFT = 20;
const ROW_HEIGHT = 56;
const CLIP_HEIGHT = ROW_HEIGHT - 12;

const icons = {
  play: <><path d="M8 5.5v13l11-6.5z" /></>,
  pause: <><path d="M9 5v14" /><path d="M15 5v14" /></>,
  undo: <><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H12" /></>,
  redo: <><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H12" /></>,
  trash: <><path d="M4 7h16" /><path d="M9 7V5h6v2" /><path d="M6 7l1 13h10l1-13" /><path d="M10 11v6" /><path d="M14 11v6" /></>,
  split: <><rect x="3.5" y="7.5" width="6.5" height="9" rx="1.6" /><rect x="14" y="7.5" width="6.5" height="9" rx="1.6" /><path d="M12 4.5v15" /></>,
  zoomOut: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /><path d="M8 11h6" /></>,
  zoomIn: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /><path d="M11 8v6" /><path d="M8 11h6" /></>,
  volume: <><path d="M11 5 6 9H3v6h3l5 4z" /><path d="M16 9a5 5 0 0 1 0 6" /><path d="M18.5 6.5a8 8 0 0 1 0 11" /></>,
  volumeOff: <><path d="M11 5 6 9H3v6h3l5 4z" /><path d="m22 9-6 6" /><path d="m16 9 6 6" /></>,
  media: <><rect x="3.5" y="5" width="17" height="14" rx="2" /><circle cx="8.5" cy="10" r="1.3" /><path d="m20.5 16.2-4-4-7.2 6.3" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  upload: <><path d="M12 15V5" /><path d="m8.5 8.5 3.5-3.5 3.5 3.5" /><path d="M5 15.5V19h14v-3.5" /></>,
  plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  seam: <><rect x="2.5" y="6" width="7" height="12" rx="1.8" /><rect x="14.5" y="6" width="7" height="12" rx="1.8" /><path d="M12 9.2 13.15 12 12 14.8 10.85 12Z" /></>,
};

function Icon({ name }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {icons[name]}
    </svg>
  );
}

function withLane(row) {
  return { ...row, classNames: [row.id.startsWith("a") ? "lane-audio" : "lane-video"] };
}

let serial = Date.now() % 100000000;

function kindOf(file) {
  const type = (file.type || "").toLowerCase();
  const name = (file.name || "").toLowerCase();
  if (type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/.test(name)) return "image";
  if (type.startsWith("video/") || type === "application/mp4" || /\.(mp4|m4v|mov|webm|mkv|avi|mpeg|mpg|wmv|3gp|ts|qt)$/.test(name)) return "video";
  if (type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|ogg|flac|opus|wma)$/.test(name)) return "audio";
  return "";
}

function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(total / 60);
  return String(minutes).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
}

function nextId(prefix) {
  serial += 1;
  return prefix + serial.toString(36) + Math.random().toString(36).slice(2, 7);
}

function rememberId(id) {
  const number = Number(String(id).replace(/\D/g, ""));
  if (number >= serial) serial = number + 1;
}

function repairIds(list) {
  const seen = new Set();
  let changed = false;
  const next = list.map((row) => ({
    ...row,
    actions: row.actions.map((action) => {
      if (!seen.has(action.id)) {
        seen.add(action.id);
        rememberId(action.id);
        return action;
      }
      changed = true;
      const id = nextId("c");
      seen.add(id);
      return { ...action, id };
    }),
  }));
  return changed ? next : list;
}

function elementDuration(kind, url) {
  const el = document.createElement(kind === "video" ? "video" : "audio");
  el.preload = "metadata";
  el.src = url;
  return new Promise((resolve) => {
    el.onloadedmetadata = () => resolve(Number.isFinite(el.duration) && el.duration > 0.1 ? el.duration : 0);
    el.onerror = () => resolve(0);
  });
}

async function measure(kind, url, blob) {
  if (kind === "image" || kind === "text") return 5;
  const [packets, element] = await Promise.all([
    mediaLength(kind, blob),
    elementDuration(kind, url),
  ]);
  const found = [packets, element].filter((value) => value > 0.05);
  return found.length ? Math.min(...found) : 5;
}

function fileUrl(file) {
  if (file.url) return file.url;
  if (file.blob) return URL.createObjectURL(file.blob);
  return file.remote || "";
}

function linkRows(rows, files) {
  const urls = {};
  files.forEach((file) => { urls[file.id] = file.url; });
  return rows.map((row) => ({
    ...row,
    actions: row.actions.map((action) => ({
      ...action,
      url: urls[action.fileId] || action.url || "",
    })),
  }));
}

function holdFrame(node, into, playing) {
  node.dataset.target = String(into);
  node.dataset.playing = playing ? "1" : "";
  if (playing) {
    if (node.paused) node.play().catch(() => {});
    if (!node.seeking && Math.abs(node.currentTime - into) > 0.3) {
      try { node.currentTime = into; } catch { /* the file is not ready yet */ }
    }
    return;
  }
  if (!node.paused) node.pause();
  if (node.seeking || node.dataset.seeking === "1") return;
  if (Math.abs(node.currentTime - into) < 0.2) return;
  node.dataset.seeking = "1";
  try { node.currentTime = into; } catch { node.dataset.seeking = ""; }
}

function watchSeek(node) {
  if (node.dataset.bound) return;
  node.dataset.bound = "1";
  node.addEventListener("seeked", () => {
    node.dataset.seeking = "";
    const target = Number(node.dataset.target);
    if (node.dataset.playing === "1" || !Number.isFinite(target)) return;
    if (node.dataset.caught === node.dataset.target) return;
    if (Math.abs(node.currentTime - target) > 0.08) {
      node.dataset.caught = node.dataset.target;
      node.dataset.seeking = "1";
      try { node.currentTime = target; } catch { node.dataset.seeking = ""; }
    }
  });
}

function Preview({ rowsRef, timeRef, playingRef, mutedRef, playersRef, previewOwnsTime }) {
  const canvasRef = useRef(null);
  const videos = useRef(new Map());
  const images = useRef(new Map());
  const audios = useRef(new Map());

  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      const pixelWidth = Math.max(1, Math.round(rect.width * ratio));
      const pixelHeight = Math.max(1, Math.round(rect.height * ratio));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const ctx = canvas.getContext("2d");
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const width = rect.width;
      const height = rect.height;
      const time = timeRef.current;
      const playing = playingRef.current;
      const muted = mutedRef.current;
      const rows = rowsRef.current;
      const layers = visualLayers(rows, time);
      const drawn = layers.flatMap((layer) => layer.bridge ? [layer.bridge.from, layer.bridge.to] : [layer]);
      const seen = new Set();
      drawn.forEach((layer) => {
        seen.add(layer.id);
        if (layer.kind === "image" && layer.url && !images.current.has(layer.url)) {
          const image = new Image();
          image.src = layer.url;
          images.current.set(layer.url, image);
        }
        if (layer.kind === "video" && layer.url && !videos.current.has(layer.id)) {
          const video = document.createElement("video");
          video.preload = "auto";
          video.playsInline = true;
          video.src = layer.url;
          watchSeek(video);
          videos.current.set(layer.id, video);
          playersRef.current.add(video);
        }
        if (layer.kind === "video") {
          const video = videos.current.get(layer.id);
          if (video) {
            video.muted = !!muted[layer.rowId];
            const into = mediaInto(layer, time);
            if (previewOwnsTime.current) {
              if (!video.dataset.previewing) {
                video.dataset.previewing = "1";
                try { video.currentTime = into; } catch { /* not ready */ }
                video.play().catch(() => {});
              }
            } else if (video.dataset.previewing) {
              video.dataset.previewing = "";
              video.dataset.hold = "1";
              video.pause();
            } else {
              holdFrame(video, into, playing);
            }
            try { video.volume = motionAt(layer, time).opacity; } catch { /* not ready */ }
          }
        }
      });
      drawFrame(ctx, width, height, layers, images.current, videos.current, time);
      const heard = new Set();
      rows.forEach((row) => {
        if (!row.id.startsWith("a") || muted[row.id]) return;
        row.actions.forEach((action) => {
          if (action.kind !== "audio" || time < action.start || time >= action.end || !action.url) return;
          heard.add(action.id);
          let audio = audios.current.get(action.id);
          if (!audio) {
            audio = new Audio(action.url);
            audio.preload = "auto";
            watchSeek(audio);
            audios.current.set(action.id, audio);
            playersRef.current.add(audio);
          }
          const into = mediaInto(action, time);
          if (previewOwnsTime.current) {
            if (!audio.dataset.previewing) {
              audio.dataset.previewing = "1";
              try { audio.currentTime = into; } catch { /* not ready */ }
              audio.play().catch(() => {});
            }
          } else if (audio.dataset.previewing) {
            audio.dataset.previewing = "";
            audio.dataset.hold = "1";
            audio.pause();
          } else {
            holdFrame(audio, into, playing);
          }
          audio.volume = motionAt(action, time).opacity;
        });
      });
      videos.current.forEach((video, id) => {
        if (seen.has(id)) return;
        if (!video.paused) video.pause();
      });
      audios.current.forEach((audio, id) => {
        if (heard.has(id)) return;
        if (!audio.paused) audio.pause();
      });
      const alive = new Set();
      rows.forEach((row) => row.actions.forEach((action) => alive.add(action.id)));
      videos.current.forEach((video, id) => {
        if (alive.has(id)) return;
        video.pause();
        playersRef.current.delete(video);
        videos.current.delete(id);
      });
      audios.current.forEach((audio, id) => {
        if (alive.has(id)) return;
        audio.pause();
        playersRef.current.delete(audio);
        audios.current.delete(id);
      });
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [rowsRef, timeRef, playingRef, mutedRef, playersRef, previewOwnsTime]);

  return <canvas ref={canvasRef} />;
}

export default function App() {
  const timelineRef = useRef(null);
  const headsRef = useRef(null);
  const dockRef = useRef(null);
  const ready = useRef(false);
  const [panel, setPanel] = useState("media");
  const [searchText, setSearchText] = useState("");
  const [account, setAccount] = useState(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [clipDraft, setClipDraft] = useState(null);
  const [publicClips, setPublicClips] = useState([]);
  const [files, setFiles] = useState([]);
  const [rows, setRows] = useState([]);
  const [scaleWidth, setScaleWidth] = useState(72);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [ratio, setRatio] = useState("16:9");
  const [spoken, setSpoken] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportName, setExportName] = useState("Untitled");
  const [exportResolution, setExportResolution] = useState("1080");
  const [exportQuality, setExportQuality] = useState("recommended");
  const [exportFps, setExportFps] = useState("30");
  const [exportFormat, setExportFormat] = useState("mp4");
  const rowsRef = useRef(rows);
  const filesRef = useRef(files);
  const dragRef = useRef(null);
  const dropKey = useRef("");
  const ghostEl = useRef(null);
  const skipClick = useRef(false);
  const [drop, setDrop] = useState(null);
  const [ghost, setGhost] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [muted, setMuted] = useState({});
  const scaleWidthRef = useRef(72);
  const scrollRef = useRef(0);
  const playingRef = useRef(false);
  const selectedRef = useRef(null);
  const editRef = useRef(null);
  const pastRef = useRef([]);
  const futureRef = useRef([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const monitorRef = useRef(null);
  const transformRef = useRef(null);
  const [frameSizes, setFrameSizes] = useState({});
  const [motionMenu, setMotionMenu] = useState(null);
  const previewTimer = useRef(0);
  const previewOwnsTime = useRef(false);
  const playersRef = useRef(new Set());
  const toggleRef = useRef(() => {});
  const pointerRef = useRef(0);
  const carryRef = useRef(null);
  const liftRef = useRef(null);
  const menuRef = useRef(null);
  const draggedTile = useRef(false);
  const timeRef = useRef(0);
  const clockRef = useRef(null);
  const mutedRef = useRef({});
  rowsRef.current = rows;
  filesRef.current = files;
  scaleWidthRef.current = scaleWidth;
  scrollRef.current = scrollLeft;
  playingRef.current = playing;
  selectedRef.current = selectedId;
  mutedRef.current = muted;

  useEffect(() => {
    const fixed = repairIds(rows);
    if (fixed !== rows) setRows(fixed);
  }, [rows]);

  useEffect(() => {
    loadProject().then(async (record) => {
      if (record) {
        const restored = (record.files || []).map((file) => {
          rememberId(file.id);
          const url = file.blob ? URL.createObjectURL(file.blob) : (file.remote || "");
          return { ...file, url, duration: file.duration || (file.kind === "image" ? 5 : 0) };
        });
        const lengths = {};
        await Promise.all(restored.map(async (file) => {
          if (file.kind === "audio") file.sound = true;
          if (file.kind === "video" && file.sound == null) file.sound = await mediaHasSound(file.kind, file.blob, file.url);
          const actual = await mediaLength(file.kind, file.blob);
          if (!actual) return;
          file.duration = file.duration ? Math.min(file.duration, actual) : actual;
          lengths[file.id] = file.duration;
        }));
        const nextRows = repairIds(fitClips((record.rows || []).map(withLane), lengths).filter((row) => row.actions.length));
        if (record.scaleWidth) setScaleWidth(record.scaleWidth);
        nextRows.forEach((row) => row.actions.forEach((action) => rememberId(action.id)));
        setFiles(restored);
        setRows(linkRows(nextRows, restored));
        if (record.ratio) setRatio(record.ratio);
        if (record.spoken) setSpoken(record.spoken);
        if (record.muted) setMuted(record.muted);
      }
      ready.current = true;
    }).catch(() => { ready.current = true; });
  }, []);

  useEffect(() => {
    if (!ready.current) return;
    const timer = setTimeout(() => {
      saveProject({
        files: files.map(({ id, name, kind, type, blob, remote, duration, sound }) => ({ id, name, kind, type, blob: blob || null, remote: remote || "", duration: duration || 0, sound: !!sound })),
        rows: rows.map((row) => ({
          id: row.id,
          actions: row.actions.map(({ url, ...action }) => action),
        })),
        ratio,
        spoken,
        muted,
        scaleWidth,
      }).catch(() => {});
    }, 400);
    return () => clearTimeout(timer);
  }, [files, rows, ratio, spoken, muted, scaleWidth]);

  useEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    let painted = 0;
    const apply = (time, immediate) => {
      if (previewOwnsTime.current) return;
      timeRef.current = time;
      const label = clock(time);
      if (clockRef.current && clockRef.current.textContent !== label) clockRef.current.textContent = label;
      const stamp = performance.now();
      if (immediate || stamp - painted > 200) {
        painted = stamp;
        setNow(time);
      }
    };
    const tick = ({ time }) => {
      const end = projectDuration(rowsRef.current);
      if (playingRef.current && end > 0.05 && time >= end - 0.02) {
        timeline.pause();
        apply(end, true);
        return;
      }
      apply(time, false);
    };
    const onPlay = () => setPlaying(true);
    const onPaused = () => setPlaying(false);
    const onEnded = () => setPlaying(false);
    const onAfter = ({ time }) => apply(time, true);
    timeline.listener.on("setTimeByTick", tick);
    timeline.listener.on("afterSetTime", onAfter);
    timeline.listener.on("play", onPlay);
    timeline.listener.on("paused", onPaused);
    timeline.listener.on("ended", onEnded);
    return () => {
      timeline.listener.off("setTimeByTick", tick);
      timeline.listener.off("afterSetTime", onAfter);
      timeline.listener.off("play", onPlay);
      timeline.listener.off("paused", onPaused);
      timeline.listener.off("ended", onEnded);
    };
  }, []);

  function mediaNodes() {
    return [...playersRef.current];
  }

  function togglePlay() {
    const timeline = timelineRef.current;
    if (!timeline) return;
    if (playingRef.current) {
      timeline.pause();
      mediaNodes().forEach((node) => node.pause());
      return;
    }
    timeline.play({ autoEnd: true });
    mediaNodes().forEach((node) => node.play().catch(() => {}));
  }
  toggleRef.current = togglePlay;

  function cloneRows(list) {
    return list.map((row) => ({
      id: row.id,
      classNames: [...(row.classNames || [])],
      actions: row.actions.map(({ url, ...action }) => ({ ...action })),
    }));
  }

  useEffect(() => {
    const down = (event) => {
      pointerRef.current = event.clientY;
      if (!event.target.closest || !event.target.closest(".timeline-editor")) return;
      const hit = [...document.querySelectorAll(".clip-motion")].find((button) => {
        const box = button.getBoundingClientRect();
        return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
      });
      if (!hit || hit === event.target || hit.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      hit.click();
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, []);

  function laneNodes() {
    return [...document.querySelectorAll(".timeline-editor-edit-row")].filter((el) => el.classList.contains("lane-video") || el.classList.contains("lane-audio"));
  }

  function clipsOverlap(row, id, start, end) {
    return row.actions.some((other) => other.id !== id && start < other.end - 0.001 && end > other.start + 0.001);
  }

  function placeWithoutOverlap(actions, clip, start) {
    const span = Math.max(0.1, clip.end - clip.start);
    let at = start;
    for (let pass = 0; pass < 12; pass += 1) {
      const hit = actions.find((other) => other.id !== clip.id && at < other.end - 0.001 && at + span > other.start + 0.001);
      if (!hit) break;
      const before = hit.start - span;
      const after = hit.end;
      const useBefore = before >= -0.001 && Math.abs(before - start) <= Math.abs(after - start);
      at = useBefore ? Math.max(0, before) : after;
    }
    return { start: at, end: at + span };
  }

  function seatMove(action, start) {
    const span = Math.max(0.1, action.end - action.start);
    const reach = 14 / (scaleWidthRef.current || 72);
    const playhead = timelineRef.current ? timelineRef.current.getTime() : 0;
    const marks = [
      { at: 0, time: 0 },
      { at: playhead, time: playhead },
      { at: playhead - span, time: playhead },
    ];
    rowsRef.current.forEach((row) => {
      row.actions.forEach((other) => {
        if (other.id === action.id) return;
        marks.push(
          { at: other.start, time: other.start, id: other.id, side: "start" },
          { at: other.end, time: other.end, id: other.id, side: "end" },
          { at: other.start - span, time: other.start, id: other.id, side: "start" },
          { at: other.end - span, time: other.end, id: other.id, side: "end" },
        );
      });
    });
    let at = start;
    let best = reach;
    let magnet = null;
    marks.forEach((mark) => {
      const dist = Math.abs(start - mark.at);
      if (dist < best) {
        best = dist;
        at = Math.max(0, mark.at);
        magnet = mark.id ? { id: mark.id, side: mark.side, time: mark.time } : { time: mark.time };
      }
    });
    const row = rowsRef.current.find((item) => item.actions.some((clip) => clip.id === action.id));
    const seated = row ? placeWithoutOverlap(row.actions, action, at) : { start: at, end: at + span };
    return { ...seated, magnet };
  }

  function seatResize(action, start, end, dir) {
    const row = rowsRef.current.find((item) => item.actions.some((clip) => clip.id === action.id));
    if (!row) return { start, end };
    let left = start;
    let right = end;
    row.actions.forEach((other) => {
      if (other.id === action.id) return;
      if (dir === "left" && left < other.end - 0.001 && left < right && right > other.start + 0.001 && left < other.end) {
        left = Math.min(right - 0.1, Math.max(left, other.end));
      }
      if (dir === "right" && right > other.start + 0.001 && right > left && left < other.end - 0.001 && right > other.start) {
        right = Math.max(left + 0.1, Math.min(right, other.start));
      }
    });
    if (right - left < 0.1) return false;
    return { start: left, end: right };
  }

  function freshRow(list, kind, index) {
    const prefix = kind === "audio" ? "a" : "v";
    const rowId = prefix + (list.reduce((max, row) => (
      row.id.startsWith(prefix) ? Math.max(max, Number(row.id.slice(prefix.length)) || 0) : max
    ), 0) + 1);
    const row = { id: rowId, classNames: [kind === "audio" ? "lane-audio" : "lane-video"], actions: [] };
    const next = list.slice();
    next.splice(Math.max(0, Math.min(index, next.length)), 0, row);
    return { next, rowId };
  }

  function trackIndex(list, kind, besideId) {
    if (besideId) {
      const at = list.findIndex((row) => row.id === besideId);
      if (at >= 0) return kind === "audio" ? at + 1 : at;
    }
    const audioAt = list.findIndex((row) => row.id.startsWith("a"));
    return kind === "audio" ? list.length : (audioAt === -1 ? list.length : audioAt);
  }

  function relocateClip(list, id, targetId) {
    let clip = null;
    const next = list.map((row) => ({
      ...row,
      actions: row.actions.filter((item) => {
        if (item.id !== id) return true;
        clip = item;
        return false;
      }),
    }));
    if (!clip) return list;
    const target = next.find((row) => row.id === targetId);
    if (!target) return list;
    const seated = placeWithoutOverlap(target.actions, clip, clip.start);
    clip.start = seated.start;
    clip.end = seated.end;
    target.actions = [...target.actions, clip];
    return next.filter((row) => row.actions.length > 0);
  }

  function clearLift() {
    const lift = liftRef.current;
    if (!lift) return;
    lift.node?.classList.remove("is-carried");
    laneNodes().forEach((el) => el.classList.remove("lane-aim"));
    if (carryRef.current) carryRef.current.hidden = true;
    window.removeEventListener("pointermove", lift.move);
    window.removeEventListener("pointerup", lift.up);
    window.removeEventListener("pointercancel", lift.up);
    liftRef.current = null;
  }

  function beginLift(action, row) {
    clearLift();
    const face = document.querySelector("[data-clip=\"" + action.id + "\"]");
    const node = face && face.closest(".timeline-editor-action");
    if (!node) return;
    const move = (event) => {
      const lift = liftRef.current;
      if (!lift) return;
      const dy = event.clientY - lift.y;
      if (!lift.shown && Math.abs(dy) < 8) return;
      if (!lift.shown) {
        lift.shown = true;
        const carry = carryRef.current;
        if (carry) {
          carry.classList.toggle("audio", action.kind === "audio");
          carry.style.backgroundImage = action.kind === "image" && action.url ? "url(\"" + action.url + "\")" : "";
          carry.textContent = action.name || "";
        }
      }
      const rect = node.getBoundingClientRect();
      const carry = carryRef.current;
      if (carry) {
        carry.hidden = false;
        carry.style.left = rect.left + "px";
        carry.style.top = rect.top + dy + "px";
        carry.style.width = rect.width + "px";
        carry.style.height = rect.height + "px";
      }
      node.classList.add("is-carried");
      const rows = rowsRef.current;
      let targetId = null;
      laneNodes().forEach((el, index) => {
        el.classList.remove("lane-aim");
        const lane = rows[index];
        if (!lane || lane.id === row.id) return;
        if (lane.id.startsWith("a") !== (action.kind === "audio")) return;
        const box = el.getBoundingClientRect();
        if (event.clientY < box.top || event.clientY > box.bottom) return;
        targetId = lane.id;
        el.classList.add("lane-aim");
      });
      lift.targetId = targetId;
    };
    const up = () => clearLift();
    liftRef.current = { id: action.id, y: pointerRef.current, node, shown: false, targetId: null, move, up };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  function remember() {
    pastRef.current.push(cloneRows(rowsRef.current));
    if (pastRef.current.length > 80) pastRef.current.shift();
    futureRef.current = [];
    setHistoryVersion((version) => version + 1);
  }

  function showRows(copy) {
    setRows(linkRows(copy.map(withLane), filesRef.current));
    setHistoryVersion((version) => version + 1);
  }

  function undo() {
    const previous = pastRef.current.pop();
    if (!previous) return;
    futureRef.current.push(cloneRows(rowsRef.current));
    showRows(previous);
  }

  function redo() {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(cloneRows(rowsRef.current));
    showRows(next);
  }

  function updateAction(id, patch) {
    setRows((current) => current.map((row) => ({
      ...row,
      actions: row.actions.map((action) => action.id === id ? { ...action, ...patch } : action),
    })));
  }

  function splitAtPlayhead() {
    const time = timelineRef.current ? timelineRef.current.getTime() : 0;
    const picked = selectedRef.current;
    let rightId = null;
    let changed = false;
    const next = rowsRef.current.map((row) => {
      const actions = [];
      row.actions.forEach((action) => {
        const chosen = !picked || action.id === picked;
        const inside = time > action.start + 0.05 && time < action.end - 0.05;
        if (!chosen || !inside) {
          actions.push(action);
          return;
        }
        const offset = action.offset || 0;
        const right = { ...action, id: nextId("c"), start: time, offset: offset + (time - action.start) };
        actions.push({ ...action, end: time, offset }, right);
        if (action.id === picked) rightId = right.id;
        changed = true;
      });
      return { ...row, actions };
    });
    if (!changed) return;
    remember();
    setRows(next);
    setSelectedId(rightId);
  }

  function removeSelected() {
    if (!selectedId) return;
    remember();
    const current = rowsRef.current;
    const removed = [];
    const next = current.flatMap((row) => {
      if (!row.actions.some((action) => action.id === selectedId)) return [row];
      const actions = row.actions.filter((action) => action.id !== selectedId);
      if (actions.length) return [{ ...row, actions }];
      removed.push(row.id);
      return [];
    });
    setRows(next);
    if (removed.length) {
      setMuted((map) => {
        const copy = { ...map };
        removed.forEach((id) => { delete copy[id]; });
        return copy;
      });
    }
    setSelectedId(null);
  }

  useEffect(() => {
    function onKey(event) {
      if (event.target instanceof Element && event.target.closest("input, textarea, select")) return;
      if (event.repeat) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === " " || event.code === "Space") {
        event.preventDefault();
        toggleRef.current();
        return;
      }
      if (event.key.toLowerCase() === "b") {
        event.preventDefault();
        splitAtPlayhead();
        return;
      }
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      event.preventDefault();
      if (!selectedRef.current) return;
      const removed = [];
      const next = rowsRef.current.flatMap((row) => {
        if (!row.actions.some((action) => action.id === selectedRef.current)) return [row];
        const actions = row.actions.filter((action) => action.id !== selectedRef.current);
        if (actions.length) return [{ ...row, actions }];
        removed.push(row.id);
        return [];
      });
      setRows(next);
      if (removed.length) {
        setMuted((map) => {
          const copy = { ...map };
          removed.forEach((id) => { delete copy[id]; });
          return copy;
        });
      }
      setSelectedId(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openTrimForSelected = () => {
    const selectedClip = rows
      .flatMap((row) => row.actions || [])
      .find((action) => action.id === selectedId);
  
    if (!selectedClip) return;
  
    const sourceFile = files.find((f) => f.id === selectedClip.fileId);
  
    setClipDraft({
      file: sourceFile?.blob ?? null,
      url: selectedClip.url,
      duration: sourceFile?.duration ?? selectedClip.end - selectedClip.start,
    });
  };
  
  
  

  async function addFiles(list) {
    const picked = [...list];
    const next = [];
    for (const file of picked) {
      const kind = kindOf(file);
      if (!kind) continue;
      const url = URL.createObjectURL(file);
      const item = {
        id: nextId("f"),
        name: file.name,
        kind,
        type: file.type || "",
        blob: file,
        remote: "",
        url,
        duration: kind === "image" ? 5 : 5,
        sound: kind !== "image",
      };
      next.push(item);
      measure(kind, url, file).then((duration) => {
        if (!duration) return;
        setFiles((current) => current.map((entry) => entry.id === item.id ? { ...entry, duration } : entry));
      });
      mediaHasSound(kind, file, url).then((sound) => {
        setFiles((current) => current.map((entry) => entry.id === item.id ? { ...entry, sound } : entry));
      });
    }
    if (next.length) setFiles((current) => [...next, ...current]);
    return next;
  }

  async function placeFile(file, target, start) {
    remember();
    const duration = Number(file.duration) > 0.05 ? Number(file.duration) : ((await measure(file.kind, file.url, file.blob)) || 5);
    const action = {
      id: nextId("c"),
      start,
      end: start + duration,
      effectId: "clip",
      flexible: true,
      movable: true,
      name: file.name,
      fileId: file.id,
      url: file.url,
      kind: file.kind,
      offset: 0,
      sound: file.kind === "video" || file.kind === "audio" || !!file.sound,
    };
    setRows((current) => {
      const kind = action.kind === "audio" ? "audio" : "video";
      let next = current.slice();
      const fits = (row) => row && !clipsOverlap(row, action.id, action.start, action.end);
      let rowId = target.rowId || null;
      let row = rowId ? next.find((item) => item.id === rowId) : null;
      if (row && !fits(row)) row = null;
      if (!row && target.preferFree) {
        const same = next.filter((item) => item.id.startsWith(kind === "audio" ? "a" : "v"));
        const main = kind === "video" ? same[same.length - 1] : same.find((item) => fits(item));
        if (fits(main)) row = main;
      }
      if (row) rowId = row.id;
      else {
        const index = Number.isInteger(target.index)
          ? target.index
          : (kind === "video" ? 0 : next.length);
        const created = freshRow(next, kind, index);
        next = created.next;
        rowId = created.rowId;
      }
      return next.map((item) => (item.id === rowId ? { ...item, actions: [...item.actions, action] } : item));
    });
    setSelectedId(action.id);
  }

  function addTrack(kind) {
    setRows((current) => {
      const prefix = kind === "video" ? "v" : "a";
      const count = current.filter((row) => row.id.startsWith(prefix)).length + 1;
      const row = { id: prefix + count, classNames: [kind === "audio" ? "lane-audio" : "lane-video"], actions: [] };
      if (kind === "video") return [row, ...current];
      return [...current, row];
    });
  }

  function dropPlan(event, file) {
    const slot = document.querySelector(".timeline-slot");
    const timeline = document.querySelector(".timeline-editor");
    const area = document.querySelector(".timeline-editor-edit-area");
    const dock = dockRef.current;
    if (!slot || !timeline || !area || !dock) return null;
    const slotBox = slot.getBoundingClientRect();
    if (event.clientX < slotBox.left || event.clientX > slotBox.right) return null;
    if (event.clientY < slotBox.top || event.clientY > slotBox.bottom) return null;
    const timelineBox = timeline.getBoundingClientRect();
    const areaBox = area.getBoundingClientRect();
    const px = scaleWidthRef.current || 72;
    const x = event.clientX - timelineBox.left + scrollRef.current;
    const time = Math.max(0, ((x - START_LEFT) / px) * SCALE);
    const dockBox = dock.getBoundingClientRect();
    const width = Math.max(18, (file.duration || 5) * (px / SCALE));
    const left = timelineBox.left - dockBox.left + START_LEFT + time * (px / SCALE) - scrollRef.current;
    const lanes = [...document.querySelectorAll(".timeline-editor-edit-row[data-row]")];
    const list = rowsRef.current;
    const seam = 14;
    const audio = file.kind === "audio";
    const kind = audio ? "audio" : "video";
    const prefix = audio ? "a" : "v";
    const seated = (rect) => rect.top - dockBox.top + (rect.height - CLIP_HEIGHT) / 2;
    const mine = [];
    lanes.forEach((el) => {
      const row = list.find((item) => item.id === el.dataset.row);
      if (row && row.id.startsWith(prefix)) mine.push({ el, index: list.indexOf(row), row });
    });
    const freshAt = (index, line, above) => {
      const areaTop = areaBox.top - dockBox.top;
      let top = above ? line - CLIP_HEIGHT - 4 : line + (ROW_HEIGHT - CLIP_HEIGHT) / 2;
      if (above) top = Math.max(areaTop, top);
      return {
        fresh: true,
        kind,
        index,
        time,
        line: lanes.length ? line : null,
        box: { left, top, width, height: CLIP_HEIGHT },
      };
    };
    if (!mine.length) {
      const audioAt = list.findIndex((row) => row.id.startsWith("a"));
      const at = audio ? list.length : (audioAt === -1 ? list.length : audioAt);
      let line = areaBox.top - dockBox.top;
      if (lanes.length) {
        line = at === 0
          ? lanes[0].getBoundingClientRect().top - dockBox.top
          : (lanes[at] ? lanes[at].getBoundingClientRect().top : lanes[lanes.length - 1].getBoundingClientRect().bottom) - dockBox.top;
      }
      return freshAt(lanes.length ? at : 0, line, !audio && at === 0 && lanes.length > 0);
    }
    const first = mine[0].el.getBoundingClientRect();
    const last = mine[mine.length - 1].el.getBoundingClientRect();
    if (event.clientY < first.top + seam) {
      const index = mine[0].index;
      return freshAt(index, first.top - dockBox.top, index === 0);
    }
    if (event.clientY > last.bottom - seam) {
      const index = mine[mine.length - 1].index + 1;
      return freshAt(index, last.bottom - dockBox.top, false);
    }
    for (let item = 0; item < mine.length - 1; item += 1) {
      const boundary = mine[item].el.getBoundingClientRect().bottom;
      if (Math.abs(event.clientY - boundary) <= seam) {
        const index = mine[item + 1].index;
        return freshAt(index, boundary - dockBox.top, false);
      }
    }
    for (const item of mine) {
      const rect = item.el.getBoundingClientRect();
      if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
        return {
          fresh: false,
          row: item.row,
          time,
          line: null,
          box: { left, top: seated(rect), width, height: CLIP_HEIGHT },
        };
      }
    }
    if (audio) {
      const rect = mine[0].el.getBoundingClientRect();
      return {
        fresh: false,
        row: mine[0].row,
        time,
        line: null,
        box: { left, top: seated(rect), width, height: CLIP_HEIGHT },
      };
    }
    const index = mine[mine.length - 1].index + 1;
    return freshAt(index, last.bottom - dockBox.top, false);
  }

  function addToTimeline(file) {
    const kind = file.kind === "audio" ? "audio" : "video";
    const time = timelineRef.current ? timelineRef.current.getTime() : now;
    if (file.remote) setFiles((current) => current.some((item) => item.id === file.id) ? current : [file, ...current]);
    placeFile(file, { kind }, time);
  }

  function removeMedia(file) {
    remember();
    const selected = rowsRef.current.flatMap((row) => row.actions).find((action) => action.id === selectedRef.current);
    if (selected && selected.fileId === file.id) setSelectedId(null);
    if (file.url && String(file.url).startsWith("blob:")) URL.revokeObjectURL(file.url);
    setFiles((current) => current.filter((item) => item.id !== file.id));
    setRows((current) => current.flatMap((row) => {
      const actions = row.actions.filter((action) => action.fileId !== file.id);
      return actions.length ? [{ ...row, actions }] : [];
    }));
  }

  function onDragOver(event) {
    if (event.preventDefault) event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    document.body.classList.add("dropping");
    const file = dragRef.current;
    if (!file || !dockRef.current) return;
    const plan = dropPlan(event, file);
    const key = plan ? (plan.fresh ? "new:" + plan.index : "row:" + plan.row.id) + ":" + Math.round(plan.time * 2) : "";
    if (key !== dropKey.current) {
      dropKey.current = key;
      setDrop(plan);
    }
    if (!ghostEl.current || !ghostEl.current.isConnected) {
      setGhost({ x: event.clientX, y: event.clientY, name: file.name, url: file.url, kind: file.kind });
      return;
    }
    ghostEl.current.style.left = (event.clientX + 16) + "px";
    ghostEl.current.style.top = (event.clientY + 16) + "px";
  }

  async function onDrop(event) {
    event.preventDefault();
    document.body.classList.remove("dropping");
    dropKey.current = "";
    const point = { clientX: event.clientX, clientY: event.clientY };
    let file = dragRef.current;
    setDrop(null);
    setGhost(null);
    if (!file && event.dataTransfer.files && event.dataTransfer.files.length) {
      const added = await addFiles(event.dataTransfer.files);
      file = added[0] || null;
    }
    dragRef.current = null;
    if (!file) return;
    const plan = dropPlan(point, file);
    if (!plan) return;
    if (file.remote) {
      setFiles((current) => current.some((item) => item.id === file.id) ? current : [file, ...current]);
      if (file.kind === "video" && file.sound == null) {
        mediaHasSound("video", file.blob, file.url).then((sound) => {
          setFiles((current) => current.map((item) => item.id === file.id ? { ...item, sound } : item));
        });
      }
    }
    if (plan.fresh) placeFile(file, { kind: plan.kind, index: plan.index }, plan.time);
    else placeFile(file, { rowId: plan.row.id }, plan.time);
  }

  const canSplit = rows.some((row) => row.actions.some((action) => {
    const inside = now > action.start + 0.05 && now < action.end - 0.05;
    return inside && (!selectedId || action.id === selectedId);
  }));
  const hasAudio = files.some((file) => file.kind === "audio");
  const hasTimeline = rows.some((row) => row.actions.length);
  const exportPixels = frameSize(ratio, exportResolution);

  function openExport() {
    const source = hasAudio ? files.find((file) => file.kind === "audio").name : "Untitled";
    const bare = source.replace(/\.[^.]+$/, "") || "Untitled";
    setExportName(bare);
    setExportProgress(0);
    setExportOpen(true);
  }

  async function exportVideo() {
    if (exporting || !hasTimeline) return;
    setExporting(true);
    setExportProgress(0);
    const extension = exportFormat === "mov" ? ".mov" : ".mp4";
    const clean = (exportName || "Untitled").replace(/[\\/:*?"<>|]/g, "").trim() || "Untitled";
    const downloadName = clean.replace(/\.(mp4|mov)$/i, "") + extension;
    try {
      const blob = await renderMp4({
        rows: rowsRef.current,
        files: filesRef.current,
        muted: mutedRef.current,
        ratio,
        resolution: Number(exportResolution),
        fps: Number(exportFps),
        quality: exportQuality,
        format: exportFormat,
        onProgress: setExportProgress,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = downloadName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      setExportProgress(1);
      setExportOpen(false);
    } catch {
      setExportProgress(-1);
    } finally {
      setExporting(false);
    }
  }

  function zoomBy(step) {
    const current = scaleWidthRef.current;
    const index = ZOOMS.reduce((best, value, item) => (Math.abs(value - current) < Math.abs(ZOOMS[best] - current) ? item : best), 0);
    const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, index + step))];
    if (next === current) return;
    const time = timelineRef.current ? timelineRef.current.getTime() : 0;
    const screen = START_LEFT + time * current - scrollRef.current;
    setScaleWidth(next);
    requestAnimationFrame(() => timelineRef.current?.setScrollLeft(Math.max(0, START_LEFT + time * next - screen)));
  }

  useEffect(() => {
    if (!supabase) return undefined;
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (alive) setAccount(data.session?.user ?? null);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setAccount(session?.user ?? null);
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    function onWheel(event) {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? 1 : -1);
    }
    dock.addEventListener("wheel", onWheel, { passive: false });
    return () => dock.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    if (!motionMenu) return;
    const close = () => setMotionMenu(null);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [motionMenu]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!motionMenu?.anchor || !menu) return;
    const spot = placeMenu(motionMenu.anchor, menu.offsetWidth, menu.offsetHeight);
    if (Math.abs(spot.x - motionMenu.x) < 1 && Math.abs(spot.y - motionMenu.y) < 1) return;
    setMotionMenu((current) => current ? { ...current, x: spot.x, y: spot.y } : current);
  }, [motionMenu]);

  useEffect(() => {
    visualLayers(rows, now).forEach((layer) => {
      if (!layer.url || layer.kind === "text" || frameSizes[layer.url]) return;
      const el = document.createElement(layer.kind === "video" ? "video" : "img");
      const ready = () => {
        const w = el.videoWidth || el.naturalWidth;
        const h = el.videoHeight || el.naturalHeight;
        if (!w || !h) return;
        setFrameSizes((current) => current[layer.url] ? current : { ...current, [layer.url]: { w, h } });
      };
      if (layer.kind === "video") el.onloadedmetadata = ready;
      else el.onload = ready;
      el.src = layer.url;
    });
  }, [rows, now, frameSizes]);

  function neighborOf(action, side) {
    if (action.kind === "audio") return null;
    const row = rows.find((item) => item.actions.some((clip) => clip.id === action.id));
    if (!row) return null;
    const sorted = [...row.actions].sort((a, b) => a.start - b.start);
    const index = sorted.findIndex((clip) => clip.id === action.id);
    const other = side === "enter" ? sorted[index - 1] : sorted[index + 1];
    if (!other) return null;
    const gap = side === "enter" ? action.start - other.end : other.start - action.end;
    if (gap > 0.25 || gap < -0.05) return null;
    return other;
  }

  function placeMenu(anchor, width, height) {
    let x = anchor.left + anchor.width / 2 - width / 2;
    let y = anchor.top - height - 8;
    if (y < 8) y = anchor.bottom + 8;
    if (y + height > window.innerHeight - 8) y = Math.max(8, window.innerHeight - height - 8);
    x = Math.min(Math.max(8, x), window.innerWidth - width - 8);
    return { x, y };
  }

  function openEdge(event, action, side) {
    const neighbor = neighborOf(action, side);
    const rect = event.currentTarget.getBoundingClientRect();
    const anchor = { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
    const spot = placeMenu(anchor, 168, 220);
    setMotionMenu({
      id: action.id,
      side,
      x: spot.x,
      y: spot.y,
      anchor,
      pick: neighbor ? "transition" : "animation",
      ownerId: neighbor ? (side === "exit" ? action.id : neighbor.id) : null,
    });
  }

  function playMotion(id, side, name) {
    remember();
    const next = rowsRef.current.map((row) => ({
      ...row,
      actions: row.actions.map((action) => action.id === id ? { ...action, [side]: name } : action),
    }));
    rowsRef.current = next;
    setRows(next);
    setMotionMenu(null);
    if (!name) return;
    const action = next.flatMap((row) => row.actions).find((item) => item.id === id);
    const timeline = timelineRef.current;
    if (!action || !timeline) return;
    const span = Math.max(0.05, action.end - action.start);
    const fade = side === "transition" ? (TRANSITION_DURATION[name] || 0.35) : Math.min(0.6, span / 2);
    const from = side === "enter" ? action.start : Math.max(action.start, action.end - fade);
    const until = side === "enter" ? action.start + fade : action.end;
    timeline.pause();
    window.cancelAnimationFrame(previewTimer.current);
    previewOwnsTime.current = true;
    const started = performance.now();
    const run = (now) => {
      const progress = Math.min(1, (now - started) / (fade * 1000));
      const at = from + (until - from) * progress;
      timeRef.current = at;
      if (clockRef.current) clockRef.current.textContent = clock(at);
      if (progress < 1) {
        previewTimer.current = window.requestAnimationFrame(run);
        return;
      }
      const landed = Math.min(until, action.end - 0.001);
      previewOwnsTime.current = false;
      timeRef.current = landed;
      timeline.setTime(landed);
      timeRef.current = landed;
      setNow(landed);
    };
    timeRef.current = from;
    timeline.setTime(from);
    timeRef.current = from;
    previewTimer.current = window.requestAnimationFrame(run);
  }

  const canUndo = historyVersion >= 0 && pastRef.current.length > 0;
  const canRedo = futureRef.current.length > 0;
  const visible = visualLayers(rows, now).slice().reverse();
  const selectedLayer = visible.find((layer) => layer.id === selectedId) || null;

  function layerBox(layer, bounds) {
    if (!bounds) return null;
    return objectRect(layer, bounds.width, bounds.height, frameSizes[layer.url]);
  }

  function onStageDown(event) {
    const bounds = monitorRef.current.getBoundingClientRect();
    const px = event.clientX - bounds.left;
    const py = event.clientY - bounds.top;
    const corner = event.target.dataset.corner;
    let layer = selectedLayer;
    if (!corner) {
      layer = visible.find((item) => {
        const rect = layerBox(item, bounds);
        return rect && px >= rect.x && py >= rect.y && px <= rect.x + rect.width && py <= rect.y + rect.height;
      }) || null;
      setSelectedId(layer ? layer.id : null);
    }
    if (!layer) return;
    const rect = layerBox(layer, bounds);
    if (!rect) return;
    const opp = !corner ? null : corner === "se" ? { x: rect.x, y: rect.y }
      : corner === "sw" ? { x: rect.x + rect.width, y: rect.y }
      : corner === "ne" ? { x: rect.x, y: rect.y + rect.height }
      : { x: rect.x + rect.width, y: rect.y + rect.height };
    transformRef.current = {
      id: layer.id,
      corner: corner || "",
      pointerId: event.pointerId,
      px, py,
      scale: layer.scale || 1,
      rect,
      opp,
      changed: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onStageMove(event) {
    const drag = transformRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const bounds = monitorRef.current.getBoundingClientRect();
    const px = event.clientX - bounds.left;
    const py = event.clientY - bounds.top;
    if (!drag.changed) {
      if (Math.hypot(px - drag.px, py - drag.py) < 3) return;
      remember();
      drag.changed = true;
    }
    if (!drag.corner) {
      const cx = drag.rect.x + drag.rect.width / 2 + (px - drag.px);
      const cy = drag.rect.y + drag.rect.height / 2 + (py - drag.py);
      updateAction(drag.id, {
        x: (cx - bounds.width / 2) / bounds.width,
        y: (cy - bounds.height / 2) / bounds.height,
      });
      return;
    }
    const dist0 = Math.hypot(drag.px - drag.opp.x, drag.py - drag.opp.y) || 1;
    const factor = Math.min(8, Math.max(0.12, Math.hypot(px - drag.opp.x, py - drag.opp.y) / dist0));
    const width = drag.rect.width * factor;
    const height = drag.rect.height * factor;
    const left = drag.corner === "nw" || drag.corner === "sw" ? drag.opp.x - width : drag.opp.x;
    const top = drag.corner === "nw" || drag.corner === "ne" ? drag.opp.y - height : drag.opp.y;
    updateAction(drag.id, {
      scale: drag.scale * factor,
      x: (left + width / 2 - bounds.width / 2) / bounds.width,
      y: (top + height / 2 - bounds.height / 2) / bounds.height,
    });
  }

  function openPublicUpload() {
    setAuthError("");
    if (!supabase) {
      setAuthError("Sign-in is not connected yet.");
      setAuthOpen(true);
      return;
    }
    if (!account) {
      setAuthOpen(true);
      return;
    }
    document.getElementById("public-pick").click();
  }

  async function onPublicFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const measured = await measureVideo(file);
      setClipDraft({ file, url: measured.url, duration: measured.duration });
    } catch (err) {
      setAuthError(err.message || "This video could not be opened.");
      setAuthOpen(true);
    }
  }

  function closeClipDraft() {
    if (clipDraft) URL.revokeObjectURL(clipDraft.url);
    setClipDraft(null);
  }

  function libraryFile(clip, duration) {
    const length = Number(duration);
    return {
      id: "lib-" + clip.path,
      name: clip.name,
      kind: "video",
      type: "video/mp4",
      blob: null,
      remote: clip.url,
      url: clip.url,
      duration: length > 0.05 ? length : (clip.duration || 5),
    };
  }

  function publicClipFrom(path, title) {
    const { data } = supabase.storage.from("public-media").getPublicUrl(path);
    return { path, url: data.publicUrl, name: title };
  }

  useEffect(() => {
    if (panel !== "search" || !account || !supabase) return undefined;
    let cancel = false;
    const term = searchText.trim().replace(/[%_]/g, "");
    const handle = setTimeout(async () => {
      let request = supabase.from("videos").select("id, title, path").order("created_at", { ascending: false }).limit(100);
      if (term) request = request.ilike("title", "%" + term + "%");
      const { data } = await request;
      if (cancel) return;
      setPublicClips((data || []).map((item) => publicClipFrom(item.path, item.title)));
    }, term ? 200 : 0);
    return () => {
      cancel = true;
      clearTimeout(handle);
    };
  }, [panel, account, searchText]);

  async function sendPublicClip({ file, start, end, name }) {
    const clip = await trimVideo(file, start, Math.min(end, start + 5));
    if (!supabase || !account) throw new Error("Sign in before sending.");
    const safe = name.replace(/[^\w\-]+/g, " ").trim().slice(0, 60) || "clip";
    const path = account.id + "/" + Date.now() + "-" + safe + ".mp4";
    const { error } = await supabase.storage.from("public-media").upload(path, clip, {
      contentType: "video/mp4",
      upsert: false,
    });
    if (error) throw new Error(error.message);
    const { error: rowError } = await supabase.from("videos").insert({
      user_id: account.id,
      title: name,
      path,
    });
    if (rowError) throw new Error(rowError.message);
    setPublicClips((current) => [publicClipFrom(path, name), ...current.filter((item) => item.path !== path)]);
    closeClipDraft();
  }

  async function continueWithGoogle() {
    if (!supabase) {
      setAuthError("Sign-in is not connected yet.");
      return;
    }
    setAuthBusy(true);
    setAuthError("");
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin },
    });
    if (error) {
      setAuthBusy(false);
      setAuthError(error.message);
    }
  }

  const selectedBox = selectedLayer ? layerBox(selectedLayer, monitorRef.current ? monitorRef.current.getBoundingClientRect() : null) : null;

  return (
    <div className="app">
      <header className="top">
        <div>{hasAudio ? files.find((file) => file.kind === "audio").name : "Untitled"}</div>
        <div className="top-actions">
        <a className="contact" href={TELEGRAM_URL || undefined} target="_blank" rel="noreferrer" aria-label="Telegram" title="Telegram" onClick={(event) => {
      if (!TELEGRAM_URL) event.preventDefault();
    }}
  >
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  </a>
          <button className="export" type="button" disabled={!hasTimeline} onClick={openExport}>Export</button>
        </div>
      </header>
      <nav className="rail">
        <button type="button" className={panel === "media" ? "on" : ""} aria-current={panel === "media" ? "page" : undefined} onClick={() => setPanel("media")}>
          <Icon name="media" />
          Media
        </button>
        <button type="button" className={panel === "search" ? "on" : ""} aria-current={panel === "search" ? "page" : undefined} onClick={() => setPanel("search")}>
          <Icon name="search" />
          Search
        </button>
      </nav>
      <section className="panel">
        {panel === "media" && (
          <>
            <div className="panel-bar">
              <h2>Media</h2>
              <input id="pick" type="file" multiple hidden onChange={(event) => {
                const picked = [...(event.target.files || [])];
                event.target.value = "";
                addFiles(picked);
              }} />
              <button className="import" type="button" onClick={() => document.getElementById("pick").click()}>
                <Icon name="plus" />
                Import
              </button>
            </div>
            <div className="panel-scroll">
              {files.length === 0 && <p>Imported files stay in this browser.</p>}
              <div className="files">
                {files.map((file) => (
                  <div key={file.id} className="file">
                    <div className="thumb">
                      {file.kind === "image" && <img src={file.url} alt="" draggable={false} onLoad={(event) => {
                        const node = event.currentTarget;
                        if (node.naturalWidth && node.naturalHeight) node.style.aspectRatio = node.naturalWidth + " / " + node.naturalHeight;
                      }} />}
                      {file.kind === "video" && <video src={file.url} muted draggable={false} onLoadedMetadata={(event) => {
                        const node = event.currentTarget;
                        if (node.videoWidth && node.videoHeight) node.style.aspectRatio = node.videoWidth + " / " + node.videoHeight;
                      }} />}
                      {file.kind === "audio" && <i />}
                      {(file.kind === "video" || file.kind === "audio") && file.duration > 0 && <span className="tile-time">{clock(file.duration)}</span>}
                      <button className="tile-plus" type="button" aria-label="Add to timeline" onClick={() => addToTimeline(file)}>
                        <Icon name="plus" />
                      </button>
                      <button className="tile-delete" type="button" aria-label="Delete" onClick={() => removeMedia(file)}>
                        <Icon name="trash" />
                      </button>
                    </div>
                    <b>{file.name}</b>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
        {panel === "search" && (
          <div className="search-panel">
            <div className="panel-bar">
              <h2>Search</h2>
              <label className="search-field">
                <Icon name="search" />
                <input aria-label="Search" placeholder="Search" value={searchText} onChange={(event) => setSearchText(event.target.value)} />
              </label>
            </div>
            <div className="panel-scroll">
              <div className="pin-grid">
                {publicClips.length === 0 && searchText.trim() && <p>Nothing matches.</p>}
                {publicClips.map((clip) => (
                  <div key={clip.path} className="pin-card">
                    <div className="thumb">
                      <video
                        src={clip.url}
                        playsInline
                        preload="metadata"
                        draggable={false}
                        onLoadedMetadata={(event) => {
                          const node = event.currentTarget;
                          if (node.videoWidth && node.videoHeight) node.style.aspectRatio = node.videoWidth + " / " + node.videoHeight;
                          const mark = node.parentElement.querySelector(".tile-time");
                          if (mark && node.duration) mark.textContent = clock(node.duration);
                        }}
                        onClick={(event) => {
                          const node = event.currentTarget;
                          if (node.paused) node.play();
                          else node.pause();
                        }}
                      />
                      <span className="tile-time" />
                      <button
                        className="tile-plus"
                        type="button"
                        aria-label="Add to timeline"
                        onClick={(event) => {
                          event.stopPropagation();
                          const video = event.currentTarget.parentElement.querySelector("video");
                          addToTimeline(libraryFile(clip, video && video.duration));
                        }}
                      >
                        <Icon name="plus" />
                      </button>
                    </div>
                    <b>{clip.name}</b>
                  </div>
                ))}
              </div>
            </div>
            <input id="public-pick" type="file" accept="video/*" hidden onChange={onPublicFile} />
            <button className="corner-upload" type="button" onClick={openPublicUpload}>
              <Icon name="upload" />
              Upload
            </button>
          </div>
        )}
      </section>
      <section className="stage">
          <div className={"monitor r-" + ratio.replace(":", "-")}>
            <Preview rowsRef={rowsRef} timeRef={timeRef} playingRef={playingRef} mutedRef={mutedRef} playersRef={playersRef} previewOwnsTime={previewOwnsTime} />
            <div
              className="stage-hit"
              ref={monitorRef}
              onPointerDown={onStageDown}
              onPointerMove={onStageMove}
              onPointerUp={() => { transformRef.current = null; }}
            >
              {selectedBox && (
                <div className="object-box" style={{ left: selectedBox.x, top: selectedBox.y, width: selectedBox.width, height: selectedBox.height }}>
                  {["nw", "ne", "sw", "se"].map((corner) => <i key={corner} data-corner={corner} className={corner} />)}
                </div>
              )}
            </div>
          </div>
          <div className="ratios">
            {["16:9", "1:1", "9:16"].map((item) => (
              <button key={item} type="button" className={ratio === item ? "on" : ""} onClick={() => setRatio(item)}>{item}</button>
            ))}
          </div>
      </section>
      <section className="dock" ref={dockRef}>
        <div className="transport">
          <button className="play" type="button" aria-label={playing ? "Pause" : "Play"} onClick={togglePlay}>
            <Icon name={playing ? "pause" : "play"} />
          </button>
          <span className="clock" ref={clockRef}>{clock(now)}</span>
          <button type="button" aria-label="Undo" title="Undo" disabled={!canUndo} onClick={undo}><Icon name="undo" /></button>
          <button type="button" aria-label="Redo" title="Redo" disabled={!canRedo} onClick={redo}><Icon name="redo" /></button>
          <button type="button" aria-label="Delete" title="Delete" disabled={!selectedId} onClick={removeSelected}><Icon name="trash" /></button>
          
          <button type="button" aria-label="Upload" title="Upload" disabled={!selectedId} onClick={openTrimForSelected}><Icon name="upload" /></button>
          <button type="button" aria-label="Split" title="Split" disabled={!canSplit} onClick={splitAtPlayhead}><Icon name="split" /></button>
          {/* <button type="button" onClick={() => addTrack("video")}>Video track</button>
          <button type="button" onClick={() => addTrack("audio")}>Audio track</button> */}
          <div className="zoom">
            <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomBy(-1)}><Icon name="zoomOut" /></button>
            <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomBy(1)}><Icon name="zoomIn" /></button>
          </div>
        </div>
        <div className="timeline-wrap">
          <div className="heads">
            <div className="head-gap" />
            <div className="head-list" ref={headsRef}>
            {rows.map((row) => {
              const audible = row.actions.some((action) => action.kind === "video" || action.kind === "audio" || action.sound);
              if (!audible) return <div key={row.id} className="head" />;
              return (
                <button
                  key={row.id}
                  type="button"
                  className={"head" + (row.id.startsWith("a") ? " audio" : "") + (muted[row.id] ? " off" : "")}
                  aria-label={muted[row.id] ? "Unmute track" : "Mute track"}
                  aria-pressed={!!muted[row.id]}
                  onClick={() => setMuted((current) => ({ ...current, [row.id]: !current[row.id] }))}
                >
                  <Icon name={muted[row.id] ? "volumeOff" : "volume"} />
                </button>
              );
            })}
            </div>
          </div>
          <div className="timeline-slot">
        <Timeline
          ref={timelineRef}
          editorData={rows}
          scaleWidth={scaleWidth}
          startLeft={START_LEFT}
          rowHeight={ROW_HEIGHT}
          onActionMoveStart={({ action, row }) => {
            remember();
            beginLift(action, row);
          }}
          onActionMoving={({ action, start }) => seatMove(action, start)}
          onActionResizing={({ action, start, end, dir }) => seatResize(action, start, end, dir)}
          onActionResizeStart={({ action }) => {
            remember();
            editRef.current = { id: action.id, start: action.start, offset: action.offset || 0 };
          }}
          onActionResizeEnd={({ action, start, dir }) => {
            const snap = editRef.current;
            if (!snap || snap.id !== action.id || dir !== "left") return;
            action.offset = Math.max(0, snap.offset + (start - snap.start));
          }}
          onChange={(next) => {
            const lift = liftRef.current;
            const base = next.map(withLane);
            const moved = lift && lift.shown && lift.targetId ? relocateClip(base, lift.id, lift.targetId) : base;
            setRows(moved.filter((row) => row.actions.length > 0));
          }}
          onScroll={({ scrollLeft: left, scrollTop }) => {
            setScrollLeft(left);
            if (headsRef.current) headsRef.current.scrollTop = scrollTop;
          }}
          onClickTimeArea={(time) => {
            timelineRef.current?.setTime(time);
            setNow(time);
          }}
          onClickRow={(event, { time }) => {
            if (event.target.closest(".timeline-editor-action")) return;
            setSelectedId(null);
            timelineRef.current?.setTime(time);
            setNow(time);
          }}
          onClickActionOnly={(_, { action }) => setSelectedId(action.id)}
          getActionRender={(action) => (
            <div
              data-clip={action.id}
              className={(action.kind === "audio" ? "clip-face audio" : "clip-face") + (action.id === selectedId ? " on" : "")}
              style={action.kind === "image" ? { backgroundImage: "url(\"" + action.url + "\")" } : undefined}
            >
              <span>{action.name}</span>
              {action.id === selectedId && ["enter", "exit"].map((side) => {
                const neighbor = neighborOf(action, side);
                const active = side === "enter"
                  ? action.enter || (neighbor && neighbor.transition)
                  : action.exit || action.transition;
                return (
                  <button
                    key={side}
                    type="button"
                    className={"clip-motion " + side + (neighbor ? " join" : "") + (active ? " on" : "")}
                    aria-label={neighbor ? "Transition" : (side === "enter" ? "Appear" : "Disappear")}
                    title={neighbor ? "Transition" : (side === "enter" ? "Appear" : "Disappear")}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      openEdge(event, action, side);
                    }}
                  >
                    <Icon name={neighbor ? "seam" : "plus"} />
                  </button>
                );
              })}
            </div>
          )}
        />
          </div>
        </div>
        <div className="clip-carry" ref={carryRef} hidden />
        {drop && drop.line != null && <div className="track-insert" style={{ top: drop.line, left: 52 }} />}
        {drop && drop.box && <div className={"drop-clip" + (dragRef.current && dragRef.current.kind === "audio" ? " audio" : "")} style={drop.box} />}
      </section>
      {motionMenu && (
        <div ref={menuRef} className="motion-menu" style={{ left: motionMenu.x, top: motionMenu.y }} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
          <b>{motionMenu.pick === "transition" ? "Transition" : (motionMenu.side === "enter" ? "Appear" : "Disappear")}</b>
          {[["", "None"]].concat(motionMenu.pick === "transition"
            ? [["focus-blur", "Focus blur"], ["strobe-grid", "White strobe"], ["torn-paper", "Torn paper"], ["black-snap", "Black snap"]]
            : motionMenu.side === "enter"
              ? [["fade-in", "Fade"], ["fade-in-fwd", "Forward"], ["fade-in-bck", "Back"], ["fade-in-top", "Top"], ["fade-in-right", "Right"], ["fade-in-bottom", "Bottom"], ["fade-in-left", "Left"]]
              : [["fade-out", "Fade"], ["fade-out-fwd", "Forward"], ["fade-out-bck", "Back"], ["fade-out-top", "Top"], ["fade-out-right", "Right"], ["fade-out-bottom", "Bottom"], ["fade-out-left", "Left"]]
          ).map(([id, label]) => {
            const targetId = motionMenu.pick === "transition" ? motionMenu.ownerId : motionMenu.id;
            const field = motionMenu.pick === "transition" ? "transition" : motionMenu.side;
            const current = rows.flatMap((row) => row.actions).find((action) => action.id === targetId);
            const chosen = current?.[field] || "";
            return (
              <button key={label} type="button" className={chosen === id ? "on" : ""} onClick={() => playMotion(targetId, field, id)}>{label}</button>
            );
          })}
        </div>
      )}
      {ghost && (
        <div
          ref={ghostEl}
          className={"drag-ghost" + (ghost.kind === "audio" ? " audio" : "")}
          style={{ left: ghost.x + 16, top: ghost.y + 16, backgroundImage: ghost.kind === "image" ? "url(\"" + ghost.url + "\")" : undefined }}
        >
          {ghost.name}
        </div>
      )}
      {clipDraft && (
        <TrimSheet
          file={clipDraft.file}
          url={clipDraft.url}
          duration={clipDraft.duration}
          onClose={closeClipDraft}
          onSend={sendPublicClip}
        />
      )}
      {authOpen && (
        <div className="export-sheet" role="presentation" onClick={() => { if (!authBusy) setAuthOpen(false); }}>
          <div className="export-card" onClick={(event) => event.stopPropagation()}>
            <h2>Create account</h2>
            <p>Use Google. The first time this creates your account.</p>
            {authError && <p className="export-error">{authError}</p>}
            <div className="export-actions">
              <button type="button" onClick={() => setAuthOpen(false)} disabled={authBusy}>Cancel</button>
              <button className="export" type="button" onClick={continueWithGoogle} disabled={authBusy || !supabase}>Continue with Google</button>
            </div>
          </div>
        </div>
      )}
      {exportOpen && (
        <div className="export-sheet" role="presentation" onClick={() => { if (!exporting) setExportOpen(false); }}>
          <form
            className="export-card"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => { event.preventDefault(); exportVideo(); }}
          >
            <h2>Export</h2>
            <label>
              Name
              <input value={exportName} onChange={(event) => setExportName(event.target.value)} disabled={exporting} />
            </label>
            <label>
              Resolution
              <select value={exportResolution} onChange={(event) => setExportResolution(event.target.value)} disabled={exporting}>
                <option value="480">480P</option>
                <option value="720">720P</option>
                <option value="1080">1080P</option>
              </select>
              <small>{exportPixels.width}×{exportPixels.height}</small>
            </label>
            <label>
              Quality
              <select value={exportQuality} onChange={(event) => setExportQuality(event.target.value)} disabled={exporting}>
                <option value="recommended">Recommended</option>
                <option value="high">High</option>
              </select>
            </label>
            <label>
              Frame rate
              <select value={exportFps} onChange={(event) => setExportFps(event.target.value)} disabled={exporting}>
                {[24, 25, 30, 50, 60].map((rate) => <option key={rate} value={rate}>{rate} fps</option>)}
              </select>
            </label>
            <label>
              Format
              <select value={exportFormat} onChange={(event) => setExportFormat(event.target.value)} disabled={exporting}>
                <option value="mp4">MP4</option>
                <option value="mov">MOV</option>
              </select>
            </label>
            {exporting && <div className="export-bar"><span style={{ width: Math.round(exportProgress * 100) + "%" }} /></div>}
            {exportProgress < 0 && <p className="export-error">Export failed.</p>}
            <div className="export-actions">
              <button type="button" disabled={exporting} onClick={() => setExportOpen(false)}>Cancel</button>
              <button className="export" type="submit" disabled={exporting}>{exporting ? "Exporting " + Math.round(exportProgress * 100) + "%" : "Export"}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
