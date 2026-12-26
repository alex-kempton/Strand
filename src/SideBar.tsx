import { useState, type CSSProperties } from "react";

/** Below this width, sidebars lie over or under the page instead of beside it. As in styles.css. */
const isWide = () => window.innerWidth > 1000;

interface Limits {
  usual: number;
  min: number;
  max: number;
}

/** Whether a sidebar is open and how wide it is, remembered on this computer. */
export function useSideBar(name: string, limits: Limits) {
  const key = `sidebar-${name}`;
  const [state, setState] = useState(() => {
    let saved: { open?: unknown; width?: unknown } = {};
    try {
      saved = JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
    } catch {
      // Start afresh.
    }
    return {
      open: isWide() && saved.open !== false,
      width: typeof saved.width === "number" ? clamp(saved.width, limits) : limits.usual,
    };
  });
  const change = (next: Partial<typeof state>) => {
    const now = { ...state, ...next };
    setState(now);
    // Opening the list for a moment in a narrow window says nothing about wide ones.
    if (isWide()) localStorage.setItem(key, JSON.stringify(now));
  };
  const variable = `--${name}-width`;
  return {
    open: state.open,
    setOpen: (open: boolean) => change({ open }),
    /** Close it to make room, without remembering that. */
    tuck: () => setState((now) => ({ ...now, open: false })),
    style: { [variable]: `${state.width}px` } as CSSProperties,
    resizer: { variable, limits, width: state.width, onResize: (width: number) => change({ width }) },
  };
}
export type SideBar = ReturnType<typeof useSideBar>;

const clamp = (width: number, { min, max }: Limits) => Math.round(Math.max(min, Math.min(max, width)));

/** The edge of a sidebar: drag it, use the arrow keys, or double-click for the usual width. */
export function Resizer(props: SideBar["resizer"] & { side: "left" | "right"; label: string }) {
  const { side, variable, limits, width, onResize } = props;
  const wider = side === "left" ? 1 : -1;
  return (
    <div
      className={`resizer ${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuenow={width}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      tabIndex={0}
      // Or dragging would select text.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const handle = e.currentTarget;
        const from = e.clientX;
        let now = width;
        handle.setPointerCapture(e.pointerId);
        // Straight to the page while dragging: rendering everything at each step is slow.
        const show = (w: number) => handle.parentElement!.style.setProperty(variable, `${w}px`);
        const move = (m: PointerEvent) => show((now = clamp(width + (m.clientX - from) * wider, limits)));
        const stop = (end: Event) => {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", stop);
          handle.removeEventListener("pointercancel", stop);
          if (end.type === "pointercancel") show(width);
          else if (now !== width) onResize(now);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", stop);
        handle.addEventListener("pointercancel", stop);
      }}
      onDoubleClick={() => onResize(limits.usual)}
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" ? 20 : e.key === "ArrowLeft" ? -20 : 0;
        if (!step) return;
        e.preventDefault();
        onResize(clamp(width + step * wider, limits));
      }}
    />
  );
}

/** The usual button to show or hide a sidebar. */
export function SideBarToggle(props: {
  side: "left" | "right";
  open: boolean;
  /** What is in it, as in "Hide …". */
  what: string;
  controls: string;
  onToggle: (open: boolean) => void;
}) {
  const { side, open } = props;
  const label = `${open ? "Hide" : "Show"} ${props.what}`;
  return (
    <button
      className={`toggle ${side}`}
      title={label}
      aria-label={label}
      aria-expanded={open}
      aria-controls={props.controls}
      onClick={() => props.onToggle(!open)}
    >
      <svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <rect x="0.7" y="0.7" width="16.6" height="12.6" rx="2.5" />
        {open && <rect x={side === "left" ? 0.7 : 11.3} y="0.7" width="6" height="12.6" rx="2" fill="currentColor" fillOpacity="0.25" stroke="none" />}
        <path d={side === "left" ? "M6.7 1v12" : "M11.3 1v12"} />
      </svg>
    </button>
  );
}
