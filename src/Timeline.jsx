import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { rulerStep, timecode } from "./timecode.js";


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
  onZoom,
  onRowHeight,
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
  const [viewport, setViewport] = useState(800);
  const viewportRef = useRef(800);
  const [viewportHeight, setViewportHeight] = useState(200);
  const [scrollTop, setScrollTopState] = useState(0);
  const hFreeze = useRef(null);
  const vFreeze = useRef(null);
  const scaleRef = useRef(scaleWidth);
  rowsRef.current = rows;
  viewportRef.current = viewport;
  scaleRef.current = scaleWidth;

  useLayoutEffect(() => {
    const node = scrollerRef.current;
    if (!node) return undefined;
    const measure = () => {
      setViewport(node.clientWidth || 800);
      setViewportHeight(node.clientHeight || 200);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  function emit(name, payload) {
    (listeners.current[name] || []).forEach((fn) => fn(payload));
  }

  function placePlayhead(value) {
    const left = startLeft + value * scaleRef.current;
    if (playheadRef.current) playheadRef.current.style.left = left + "px";
    if (rulerHeadRef.current) rulerHeadRef.current.style.left = left + "px";
  }

  function seek(value, eventName) {
    const next = Math.max(0, value);
    timeRef.current = next;
    setTimeState(next);
    placePlayhead(next);
    if (eventName === "setTimeByTick") follow(next);
    emit(eventName, { time: next });
  }

  // Keeps the playhead on screen during playback by paging the view forward.
  function follow(value) {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const x = startLeft + value * scaleRef.current;
    const view = scroller.clientWidth;
    if (x > scroller.scrollLeft + view - 24 || x < scroller.scrollLeft) {
      scroller.scrollLeft = Math.max(0, x - 48);
    }
  }

  function stop() {
    playingRef.current = false;
    cancelAnimationFrame(frameRef.current);
  }

  useImperativeHandle(ref, () => ({
    getTime: () => timeRef.current,
    setTime: (value, options) => {
      seek(value, "afterSetTime");
      if (options && options.reveal) follow(timeRef.current);
    },
    setScrollLeft: (value) => {
      if (scrollerRef.current) scrollerRef.current.scrollLeft = Math.max(0, value);
    },
    getViewportWidth: () => viewportRef.current,
    play(options = {}) {
      if (playingRef.current) return;
      playingRef.current = true;
      emit("play", {});
      let last = performance.now();
      const loop = (now) => {
        if (!playingRef.current) return;
        // Advance by real elapsed time, unless the preview asks to wait for a frame.
        const step = Math.min(0.25, (now - last) / 1000);
        last = now;
        if (!options.hold?.()) seek(timeRef.current + step, "setTimeByTick");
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
  // Leave half a screen of empty space after the last clip so there is room to drop/extend.
  const seconds = Math.max(8, end + Math.max(2, (viewport * 0.5) / scaleWidth));
  const width = Math.max(viewport, startLeft + seconds * scaleWidth);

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
    setScrollTopState(top);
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

  // Ruler: only the ticks that are on screen, with a step that keeps labels readable.
  const { major, minor } = rulerStep(scaleWidth);
  const minorStep = major / minor;
  const longLabels = seconds >= 3600;
  const fromTime = Math.max(0, (scrollLeft - startLeft) / scaleWidth);
  const toTime = (scrollLeft + viewport - startLeft) / scaleWidth;
  const ticks = [];
  const firstTick = Math.floor(fromTime / minorStep) - 1;
  const lastTick = Math.ceil(toTime / minorStep) + 1;
  for (let index = Math.max(0, firstTick); index <= lastTick; index += 1) {
    const at = index * minorStep;
    ticks.push({ at, major: index % minor === 0 });
  }

  function onRulerDown(event) {
    if (event.button !== 0) return;
    const area = event.currentTarget;
    const pointerId = event.pointerId;
    try { area.setPointerCapture(pointerId); } catch { /* ignore */ }
    onClickTimeArea?.(timeAt(event.clientX));
    const move = (ev) => {
      if (ev.pointerId === pointerId) onClickTimeArea?.(timeAt(ev.clientX));
    };
    const up = (ev) => {
      if (ev.pointerId !== pointerId) return;
      area.removeEventListener("pointermove", move);
      area.removeEventListener("pointerup", up);
      area.removeEventListener("pointercancel", up);
    };
    area.addEventListener("pointermove", move);
    area.addEventListener("pointerup", up);
    area.addEventListener("pointercancel", up);
  }

  // Horizontal zoom bar (Premiere-style): window = visible part of the project, round ends zoom.
  // Positions are measured in "sheet pixels / scale" so scroll maths stays exact.
  const hTotalLive = Math.max(width, scrollLeft + viewport) / scaleWidth;
  const hTotal = hFreeze.current ?? hTotalLive;
  const hFrom = scrollLeft / scaleWidth / hTotal;
  const hTo = (scrollLeft + viewport) / scaleWidth / hTotal;

  function onHorizontalBar(phase, from, to) {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (phase === "start") { hFreeze.current = hTotalLive; return; }
    if (phase === "end") { hFreeze.current = null; setScrollLeftState(scroller.scrollLeft); return; }
    const total = hFreeze.current ?? hTotalLive;
    if (phase === "pan") {
      scroller.scrollLeft = from * total * scaleRef.current;
      return;
    }
    const at = from * total;
    onZoom?.(viewport / Math.max(1e-6, (to - from) * total));
    requestAnimationFrame(() => {
      if (scrollerRef.current) scrollerRef.current.scrollLeft = at * scaleRef.current;
    });
  }

  // Vertical zoom bar: window = visible tracks, round ends change track height.
  const contentHeight = rows.length * rowHeight;
  const vTotalLive = Math.max(contentHeight, viewportHeight, 1);
  const vTotal = vFreeze.current ?? vTotalLive;
  const vFrom = scrollTop / vTotal;
  const vTo = Math.min(1, (scrollTop + viewportHeight) / vTotal);

  function onVerticalBar(phase, from, to) {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (phase === "start") { vFreeze.current = vTotalLive; return; }
    if (phase === "end") { vFreeze.current = null; setScrollTopState(scroller.scrollTop); return; }
    const total = vFreeze.current ?? vTotalLive;
    if (phase === "pan") {
      scroller.scrollTop = from * total;
      return;
    }
    if (!rows.length) return;
    const nextContent = viewportHeight / Math.max(0.02, to - from);
    const fraction = from;
    onRowHeight?.(nextContent / rows.length);
    requestAnimationFrame(() => {
      const node = scrollerRef.current;
      if (node) node.scrollTop = fraction * node.scrollHeight;
    });
  }

  return (
    <div className="timeline-editor">
      <div className="timeline-editor-time-area" onPointerDown={onRulerDown}>
        <div className="timeline-ruler" style={{ width, transform: "translateX(" + (-scrollLeft) + "px)" }}>
          {ticks.map((tick) => (
            <i
              key={tick.at}
              className={"timeline-tick" + (tick.major ? " major" : "")}
              style={{ left: startLeft + tick.at * scaleWidth }}
            />
          ))}
          {ticks.filter((tick) => tick.major).map((tick) => (
            <span key={"l" + tick.at} style={{ left: startLeft + tick.at * scaleWidth }}>
              {timecode(tick.at, { long: longLabels, tenths: major < 1 })}
            </span>
          ))}
          <i className="timeline-ruler-head" ref={rulerHeadRef} />
        </div>
      </div>
      <div className="timeline-body">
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
      <ZoomBar vertical from={vFrom} to={vTo} onGesture={onVerticalBar} title="Drag to scroll tracks, drag the round ends to change track height" />
      </div>
      <div className="timeline-hbar-row">
        <ZoomBar from={hFrom} to={hTo} onGesture={onHorizontalBar} title="Drag to scroll, drag the round ends to zoom">
          {rows.map((row, rowIndex) => row.actions.map((action) => (
            <i
              key={action.id}
              className={"zoombar-clip" + (row.id.startsWith("a") ? " audio" : "")}
              style={{
                left: ((startLeft / scaleWidth + action.start) / hTotal) * 100 + "%",
                width: Math.max(0.2, ((action.end - action.start) / hTotal) * 100) + "%",
                top: 3 + (rowIndex % 3) * 4,
              }}
            />
          )))}
          <i className="zoombar-head" style={{ left: ((startLeft / scaleWidth + time) / hTotal) * 100 + "%" }} />
        </ZoomBar>
        <div className="timeline-bar-corner" />
      </div>
    </div>
  );
});

const MIN_WINDOW = 0.004;

// Scrollbar with round handles on both ends, like Premiere Pro's zoom bars.
// `from`/`to` are fractions (0..1) of the track; onGesture(phase, from, to), phase: start | pan | zoom | end.
function ZoomBar({ vertical = false, from, to, onGesture, title, children }) {
  const trackRef = useRef(null);
  const start = Math.max(0, Math.min(1, from));
  const finish = Math.max(start, Math.min(1, to));

  function down(event) {
    if (event.button !== 0) return;
    const track = trackRef.current;
    if (!track) return;
    event.preventDefault();
    event.stopPropagation();
    const box = track.getBoundingClientRect();
    const size = Math.max(1, vertical ? box.height : box.width);
    const at = (ev) => ((vertical ? ev.clientY - box.top : ev.clientX - box.left) / size);
    const part = event.target.dataset?.part || "track";
    const length = finish - start;
    let current = { from: start, to: finish };
    let grab = at(event) - start;
    onGesture("start");
    if (part === "track") {
      const next = Math.max(0, Math.min(1 - length, at(event) - length / 2));
      current = { from: next, to: next + length };
      grab = at(event) - next;
      onGesture("pan", current.from, current.to);
    }
    const mode = part === "track" ? "thumb" : part;
    const pointerId = event.pointerId;
    try { track.setPointerCapture(pointerId); } catch { /* ignore */ }
    const anchor = { ...current };
    const move = (ev) => {
      if (ev.pointerId !== pointerId) return;
      const pos = at(ev);
      if (mode === "thumb") {
        const next = Math.max(0, Math.min(1 - length, pos - grab));
        onGesture("pan", next, next + length);
      } else if (mode === "start") {
        onGesture("zoom", Math.max(0, Math.min(anchor.to - MIN_WINDOW, pos)), anchor.to);
      } else if (mode === "end") {
        onGesture("zoom", anchor.from, Math.min(1, Math.max(anchor.from + MIN_WINDOW, pos)));
      }
    };
    const up = (ev) => {
      if (ev.pointerId !== pointerId) return;
      track.removeEventListener("pointermove", move);
      track.removeEventListener("pointerup", up);
      track.removeEventListener("pointercancel", up);
      onGesture("end");
    };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
    track.addEventListener("pointercancel", up);
  }

  const thumbStyle = vertical
    ? { top: start * 100 + "%", height: (finish - start) * 100 + "%" }
    : { left: start * 100 + "%", width: (finish - start) * 100 + "%" };

  return (
    <div className={"zoombar" + (vertical ? " vertical" : "")} ref={trackRef} onPointerDown={down} title={title}>
      {children}
      <div className="zoombar-thumb" data-part="thumb" style={thumbStyle}>
        <i className="zoombar-handle start" data-part="start" />
        <i className="zoombar-handle end" data-part="end" />
      </div>
    </div>
  );
}
