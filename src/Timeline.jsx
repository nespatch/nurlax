import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

const RULER = 32;

export const Timeline = forwardRef(function Timeline({
  editorData,
  scaleWidth,
  startLeft,
  rowHeight,
  onActionMoveStart,
  onActionMoving,
  onActionResizing,
  onActionResizeStart,
  onActionResizeEnd,
  onChange,
  onScroll,
  onClickTimeArea,
  onClickRow,
  onClickActionOnly,
  getActionRender,
}, ref) {
  const rows = editorData || [];
  const rowsRef = useRef(rows);
  const scrollerRef = useRef(null);
  const sheetRef = useRef(null);
  const playheadRef = useRef(null);
  const rulerHeadRef = useRef(null);
  const timeRef = useRef(0);
  const playingRef = useRef(false);
  const frameRef = useRef(0);
  const listeners = useRef({});
  const [time, setTimeState] = useState(0);
  const [magnet, setMagnet] = useState(null);
  const magnetKey = useRef("");
  const [scrollLeft, setScrollLeftState] = useState(0);
  rowsRef.current = rows;

  function emit(name, payload) {
    (listeners.current[name] || []).forEach((fn) => fn(payload));
  }

  function placePlayhead(value) {
    const left = startLeft + value * scaleWidth;
    if (playheadRef.current) playheadRef.current.style.left = left + "px";
    if (rulerHeadRef.current) rulerHeadRef.current.style.left = left + "px";
  }

  function seek(value, eventName) {
    const next = Math.max(0, value);
    timeRef.current = next;
    setTimeState(next);
    placePlayhead(next);
    emit(eventName, { time: next });
  }

  function stop() {
    playingRef.current = false;
    cancelAnimationFrame(frameRef.current);
  }

  useImperativeHandle(ref, () => ({
    getTime: () => timeRef.current,
    setTime: (value) => seek(value, "afterSetTime"),
    setScrollLeft: (value) => {
      if (scrollerRef.current) scrollerRef.current.scrollLeft = Math.max(0, value);
    },
    play() {
      if (playingRef.current) return;
      playingRef.current = true;
      emit("play", {});
      const origin = timeRef.current;
      const started = performance.now();
      const loop = (now) => {
        if (!playingRef.current) return;
        seek(origin + (now - started) / 1000, "setTimeByTick");
        frameRef.current = requestAnimationFrame(loop);
      };
      frameRef.current = requestAnimationFrame(loop);
    },
    pause() {
      if (!playingRef.current) return;
      stop();
      emit("paused", {});
    },
    listener: {
      on(name, fn) {
        listeners.current[name] = listeners.current[name] || [];
        listeners.current[name].push(fn);
      },
      off(name, fn) {
        listeners.current[name] = (listeners.current[name] || []).filter((item) => item !== fn);
      },
    },
  }), [scaleWidth, startLeft]);

  useEffect(() => () => stop(), []);
  useEffect(() => { placePlayhead(timeRef.current); }, [scaleWidth, startLeft, time]);

  const end = rows.reduce((max, row) => row.actions.reduce((inner, action) => Math.max(inner, action.end || 0), max), 0);
  const seconds = Math.max(8, Math.ceil(end + 2));
  const width = startLeft + seconds * scaleWidth;

  function timeAt(clientX) {
    const sheet = sheetRef.current;
    if (!sheet) return 0;
    const x = clientX - sheet.getBoundingClientRect().left;
    return Math.max(0, (x - startLeft) / scaleWidth);
  }

  function onScrollerScroll(event) {
    const left = event.currentTarget.scrollLeft;
    const top = event.currentTarget.scrollTop;
    setScrollLeftState(left);
    onScroll?.({ scrollLeft: left, scrollTop: top });
  }

  function beginGesture(event, action, row, mode) {
    if (event.button !== 0) return;
    if (document.body.classList.contains("dropping") || document.querySelector(".media-drag-shield")) return;
    event.stopPropagation();
    event.preventDefault();
    const pointerId = event.pointerId;
    const originX = event.clientX;
    const originStart = action.start;
    const originEnd = action.end;
    const span = Math.max(0.1, originEnd - originStart);
    let moved = false;
    let lastStart = originStart;
    let lastEnd = originEnd;
    const node = event.currentTarget.closest(".timeline-editor-action");
    if (!node) return;
    try { node.setPointerCapture(pointerId); } catch { /* already captured */ }

    const apply = (start, end) => {
      lastStart = start;
      lastEnd = end;
      const left = startLeft + start * scaleWidth;
      const box = Math.max(8, (end - start) * scaleWidth);
      node.style.left = left + "px";
      node.style.width = box + "px";
      node.dataset.left = String(left);
      node.dataset.width = String(box);
    };

    const endGesture = () => {
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", up);
      node.removeEventListener("pointercancel", up);
      try { node.releasePointerCapture(pointerId); } catch { /* not captured */ }
    };

    const move = (ev) => {
      if (ev.pointerId !== pointerId) return;
      const delta = (ev.clientX - originX) / scaleWidth;
      if (!moved) {
        if (Math.abs(ev.clientX - originX) < 3) return;
        moved = true;
        if (mode === "move") onActionMoveStart?.({ action, row });
        else onActionResizeStart?.({ action, row, dir: mode });
      }
      let start = originStart;
      let end = originEnd;
      if (mode === "move") {
        start = Math.max(0, Math.round((originStart + delta) * 20) / 20);
        end = start + span;
      } else if (mode === "left") {
        start = Math.min(originEnd - 0.1, Math.max(0, Math.round((originStart + delta) * 20) / 20));
        end = originEnd;
      } else {
        start = originStart;
        end = Math.max(originStart + 0.1, Math.round((originEnd + delta) * 20) / 20);
      }
      const guard = mode === "move" ? onActionMoving : onActionResizing;
      const adjusted = guard?.({ action, row, start, end, dir: mode === "move" ? "move" : mode });
      if (adjusted === false) return;
      if (adjusted && typeof adjusted.start === "number") {
        start = adjusted.start;
        end = adjusted.end;
      }
      const nextMagnet = adjusted && adjusted.magnet;
      const key = nextMagnet ? (nextMagnet.id || "") + (nextMagnet.side || "") + nextMagnet.time : "";
      if (key !== magnetKey.current) {
        magnetKey.current = key;
        setMagnet(nextMagnet || null);
      }
      apply(start, end);
    };

    const up = (ev) => {
      if (ev.pointerId !== pointerId) return;
      endGesture();
      magnetKey.current = "";
      setMagnet(null);
      if (!moved) {
        onClickActionOnly?.(ev, { row, action });
        return;
      }
      if (mode !== "move") onActionResizeEnd?.({ action, row, start: lastStart, end: lastEnd, dir: mode });
      const next = rowsRef.current.map((item) => ({
        ...item,
        actions: item.actions.map((clip) => clip.id === action.id ? { ...clip, start: lastStart, end: lastEnd } : clip),
      }));
      onChange?.(next);
    };

    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", up);
    node.addEventListener("pointercancel", up);
  }

  const marks = [];
  for (let second = 0; second <= seconds; second += 1) marks.push(second);

  return (
    <div className="timeline-editor">
      <div className="timeline-editor-time-area" onPointerDown={(event) => onClickTimeArea?.(timeAt(event.clientX))}>
        <div className="timeline-ruler" style={{ width, transform: "translateX(" + (-scrollLeft) + "px)" }}>
          {marks.map((second) => (
            <span key={second} style={{ left: startLeft + second * scaleWidth }}>{second}</span>
          ))}
          <i className="timeline-ruler-head" ref={rulerHeadRef} />
        </div>
      </div>
      <div className="timeline-editor-edit-area" ref={scrollerRef} onScroll={onScrollerScroll}>
        <div className="timeline-sheet" ref={sheetRef} style={{ width, minHeight: "100%" }}>
          {rows.map((row) => (
            <div
              key={row.id}
              data-row={row.id}
              className={"timeline-editor-edit-row " + (row.id.startsWith("a") ? "lane-audio" : "lane-video")}
              style={{ height: rowHeight }}
              onPointerDown={(event) => {
                if (event.target.closest(".timeline-editor-action")) return;
                onClickRow?.(event, { row, time: timeAt(event.clientX) });
              }}
            >
              {row.actions.map((action) => {
                const left = startLeft + action.start * scaleWidth;
                const box = Math.max(8, (action.end - action.start) * scaleWidth);
                const snapped = magnet && magnet.id === action.id ? " snap-" + magnet.side : "";
                return (
                  <div
                    key={action.id}
                    className={"timeline-editor-action" + snapped}
                    data-left={left}
                    data-width={box}
                    style={{ left, width: box }}
                    onPointerDown={(event) => beginGesture(event, action, row, "move")}
                  >
                    {getActionRender?.(action, row)}
                    <i className="timeline-resize left" onPointerDown={(event) => { event.stopPropagation(); beginGesture(event, action, row, "left"); }} />
                    <i className="timeline-resize right" onPointerDown={(event) => { event.stopPropagation(); beginGesture(event, action, row, "right"); }} />
                  </div>
                );
              })}
            </div>
          ))}
          <div className="timeline-playhead" ref={playheadRef} />
          {magnet && <i className="snap-line" style={{ left: startLeft + magnet.time * scaleWidth }} />}
        </div>
      </div>
    </div>
  );
});
