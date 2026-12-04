import { useEffect, useMemo, useRef, useState } from "react";
import { applyCuts, loadTranscript, pausesIn, transcribeFile } from "./transcript.js";
import { timecode } from "./timecode.js";

const LANGUAGES = [
  ["auto", "Auto"],
  ["russian", "Русский"],
  ["ukrainian", "Українська"],
  ["english", "English"],
  ["kazakh", "Қазақ"],
  ["german", "Deutsch"],
  ["spanish", "Español"],
  ["french", "Français"],
];

// Text-based editing for the track of the selected clip:
// transcribe, select words, delete them → the clips are cut and the track closes up.
export function TranscriptPanel({ rows, files, selectedId, now, onSeek, onApply, makeId, onClose }) {
  const [model, setModel] = useState(() => localStorage.getItem("tx-model") || "small");
  const [language, setLanguage] = useState(() => localStorage.getItem("tx-lang") || "auto");
  const [transcripts, setTranscripts] = useState({}); // fileId -> { words } | null
  const [job, setJob] = useState(null); // { fileId, stage, value, error }
  const [range, setRange] = useState(null); // [anchor, focus] token indexes
  const [pause, setPause] = useState(0.7);
  const jobRef = useRef(null);
  const dragging = useRef(false);
  const listRef = useRef(null);

  useEffect(() => { localStorage.setItem("tx-model", model); }, [model]);
  useEffect(() => { localStorage.setItem("tx-lang", language); }, [language]);

  const row = rows.find((item) => item.actions.some((action) => action.id === selectedId));
  const clips = useMemo(
    () => (row ? row.actions.filter((action) => action.kind === "audio" || action.kind === "video").sort((a, b) => a.start - b.start) : []),
    [row],
  );
  const fileOf = (clip) => files.find((file) => file.id === clip.fileId);

  // Load cached transcripts of the files on this track.
  useEffect(() => {
    clips.forEach((clip) => {
      const file = fileOf(clip);
      if (!file || file.id in transcripts) return;
      setTranscripts((current) => ({ ...current, [file.id]: undefined }));
      loadTranscript(file).then((record) => setTranscripts((current) => ({ ...current, [file.id]: record || null })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips, files]);

  // Words that are actually inside the clips, mapped to timeline time.
  const tokens = useMemo(() => {
    const list = [];
    clips.forEach((clip) => {
      const record = transcripts[clip.fileId];
      if (!record) return;
      const offset = clip.offset || 0;
      const end = offset + (clip.end - clip.start);
      record.words.forEach((word, index) => {
        const middle = (word.s + word.e) / 2;
        if (middle < offset || middle > end) return;
        list.push({
          key: clip.id + ":" + index,
          clip,
          s: Math.max(offset, word.s),
          e: Math.min(end, word.e),
          t: clip.start + (Math.max(offset, word.s) - offset),
          text: word.w,
        });
      });
    });
    return list;
  }, [clips, transcripts]);

  const selected = range ? [Math.min(range[0], range[1]), Math.max(range[0], range[1])] : null;
  const missing = clips.filter((clip) => transcripts[clip.fileId] === null);
  const uniqueMissing = [...new Map(missing.map((clip) => [clip.fileId, clip])).values()];

  async function transcribe(clip) {
    const file = fileOf(clip);
    if (!file || jobRef.current) return;
    setJob({ fileId: file.id, stage: "model", value: 0, error: "", device: "", started: Date.now() });
    const task = transcribeFile(file, {
      model,
      language,
      onProgress: (stage, value, device) => setJob((current) => current && {
        ...current,
        stage,
        value,
        device: device || current.device,
        textStarted: stage === "text" && !current.textStarted ? Date.now() : current.textStarted,
      }),
    });
    jobRef.current = task;
    try {
      const record = await task;
      setTranscripts((current) => ({ ...current, [file.id]: record }));
      setJob(null);
    } catch (error) {
      setJob(error.message === "cancelled" ? null : { fileId: file.id, error: error.message || "Transcription failed." });
    } finally {
      jobRef.current = null;
    }
  }

  function cutSelection() {
    if (!selected || !row) return;
    const removals = new Map();
    for (let index = selected[0]; index <= selected[1]; index += 1) {
      const token = tokens[index];
      const next = tokens[index + 1];
      // Remove the word plus the silence up to the next word when the next word is also removed.
      const until = index < selected[1] && next && next.clip.id === token.clip.id ? next.s : token.e;
      if (!removals.has(token.clip.id)) removals.set(token.clip.id, []);
      removals.get(token.clip.id).push([token.s, until]);
    }
    const resume = tokens[selected[0]]?.t;
    onApply(row.id, applyCuts(row.actions, removals, makeId));
    setRange(null);
    if (Number.isFinite(resume)) onSeek(resume);
  }

  function removePauses() {
    if (!row) return;
    const removals = new Map();
    clips.forEach((clip) => {
      const record = transcripts[clip.fileId];
      if (!record) return;
      const gaps = pausesIn(clip, record.words, pause);
      if (gaps.length) removals.set(clip.id, gaps);
    });
    if (!removals.size) return;
    onApply(row.id, applyCuts(row.actions, removals, makeId));
    setRange(null);
  }

  function onKeyDown(event) {
    if (event.target.closest("select, input, button")) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      event.stopPropagation();
      cutSelection();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      setRange(null);
    }
  }

  useEffect(() => {
    const up = () => { dragging.current = false; };
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, []);

  const playing = tokens.findIndex((token) => now >= token.t && now < token.t + (token.e - token.s) + 0.05);

  // Keep the spoken word in view.
  useEffect(() => {
    if (playing < 0 || dragging.current) return;
    const node = listRef.current?.querySelector('[data-i="' + playing + '"]');
    node?.scrollIntoView({ block: "nearest" });
  }, [playing]);

  const busy = !!(job && !job.error);
  const percent = job && !job.error ? Math.round((job.value || 0) * 100) : 0;

  // A ticking clock, so a slow step never looks frozen.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const elapsed = job && job.started ? (Date.now() - job.started) / 1000 : 0;
  let remaining = "";
  if (job && job.stage === "text" && job.value > 0.02 && job.textStarted) {
    const spent = (Date.now() - job.textStarted) / 1000;
    remaining = " · ~" + timecode(spent / job.value - spent) + " left";
  }

  return (
    <aside className="transcript" tabIndex={-1} onKeyDown={onKeyDown}>
      <header className="transcript-head">
        <strong>Text</strong>
        <button type="button" className="transcript-close" aria-label="Close" onClick={onClose}>×</button>
      </header>
      <div className="transcript-options">
        <select value={language} onChange={(event) => setLanguage(event.target.value)} disabled={busy} title="Language">
          {LANGUAGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <select value={model} onChange={(event) => setModel(event.target.value)} disabled={busy} title="Model">
          <option value="small">Accurate (~250–600 MB)</option>
          <option value="base">Fast (~80–200 MB)</option>
        </select>
      </div>

      {!row && <p className="transcript-hint">Select a clip with sound on the timeline.</p>}

      {row && job && !job.error && (
        <div className="transcript-job">
          <span>
            {job.stage === "model" ? "Loading model (first time: download)" : "Transcribing"}
            {job.device ? (job.device === "webgpu" ? " · GPU" : " · CPU") : ""} · {percent}% · {timecode(elapsed)}{remaining}
          </span>
          <div className="export-bar"><span style={{ width: Math.max(2, percent) + "%" }} /></div>
          {job.device === "wasm" && (
            <small className="transcript-hint">No WebGPU in this browser: running on the processor, this is slow. Chrome or Edge with WebGPU is many times faster; the “Fast” model also helps.</small>
          )}
          <button type="button" onClick={() => jobRef.current?.cancel()}>Stop</button>
        </div>
      )}
      {row && job && job.error && <p className="export-error">{job.error}</p>}

      {row && !busy && uniqueMissing.map((clip) => (
        <button key={clip.fileId} type="button" className="transcript-go" onClick={() => transcribe(clip)}>
          Transcribe “{clip.name}”
        </button>
      ))}

      {row && tokens.length > 0 && (
        <>
          <div className="transcript-tools">
            <button type="button" disabled={!selected} onClick={cutSelection} title="Delete / Backspace">Cut selected</button>
            <span className="transcript-pauses">
              <button type="button" onClick={removePauses}>Remove pauses</button>
              &gt;
              <select value={pause} onChange={(event) => setPause(Number(event.target.value))}>
                {[0.4, 0.7, 1, 1.5, 2].map((value) => <option key={value} value={value}>{value} s</option>)}
              </select>
            </span>
          </div>
          <div className="transcript-words" ref={listRef}>
            {tokens.map((token, index) => {
              const isSelected = selected && index >= selected[0] && index <= selected[1];
              const gap = index > 0 && token.t - (tokens[index - 1].t + tokens[index - 1].e - tokens[index - 1].s) > 1;
              return (
                <span
                  key={token.key}
                  data-i={index}
                  className={"tw" + (isSelected ? " on" : "") + (index === playing ? " now" : "") + (gap ? " gap" : "")}
                  title={timecode(token.t, { tenths: true })}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.currentTarget.closest(".transcript")?.focus();
                    dragging.current = true;
                    if (event.shiftKey && range) setRange([range[0], index]);
                    else setRange([index, index]);
                    onSeek(token.t);
                  }}
                  onPointerEnter={() => {
                    if (dragging.current) setRange((current) => current ? [current[0], index] : [index, index]);
                  }}
                >
                  {token.text}
                </span>
              );
            })}
          </div>
          <p className="transcript-foot">Click a word to jump · drag or Shift+click to select · Delete to cut</p>
        </>
      )}
    </aside>
  );
}
