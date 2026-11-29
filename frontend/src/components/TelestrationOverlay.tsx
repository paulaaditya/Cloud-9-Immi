"use client";

import React, { useEffect, useRef } from "react";
import { ArrowUpRight, Eraser, Pen, Trash2, Undo2 } from "lucide-react";

export type TelestrationTool = "off" | "pen" | "arrow" | "eraser";

export interface StrokePoint {
  x: number;
  y: number;
}

export interface TelestrationStroke {
  id: string;
  tool: "pen" | "arrow";
  color: string;
  points: StrokePoint[];
}

export const TELESTRATION_COLORS = ["#fa4454", "#14b8a6", "#facc15", "#38bdf8"] as const;

export interface TelestrationToolbarProps {
  tool: TelestrationTool;
  onToolChange: (tool: TelestrationTool) => void;
  color: string;
  onColorChange: (color: string) => void;
  canUndo: boolean;
  onUndo: () => void;
  canClear: boolean;
  onClear: () => void;
}

export function TelestrationToolbar({
  tool,
  onToolChange,
  color,
  onColorChange,
  canUndo,
  onUndo,
  canClear,
  onClear,
}: TelestrationToolbarProps) {
  const toggleTool = (next: "pen" | "arrow" | "eraser") => {
    onToolChange(tool === next ? "off" : next);
  };

  return (
    <div
      data-testid="telestration-toolbar"
      className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/90 px-2 py-1 text-xs"
    >
      <button
        type="button"
        data-testid="telestration-tool-pen"
        aria-pressed={tool === "pen"}
        onClick={() => toggleTool("pen")}
        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-semibold ${
          tool === "pen" ? "border-amber-400 bg-amber-500/20 text-amber-200" : "border-slate-700 bg-slate-950 text-slate-300"
        }`}
      >
        <Pen className="h-3 w-3" aria-hidden="true" />
        Pen
      </button>
      <button
        type="button"
        data-testid="telestration-tool-arrow"
        aria-pressed={tool === "arrow"}
        onClick={() => toggleTool("arrow")}
        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-semibold ${
          tool === "arrow" ? "border-amber-400 bg-amber-500/20 text-amber-200" : "border-slate-700 bg-slate-950 text-slate-300"
        }`}
      >
        <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
        Arrow
      </button>
      <button
        type="button"
        data-testid="telestration-tool-eraser"
        aria-pressed={tool === "eraser"}
        onClick={() => toggleTool("eraser")}
        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-semibold ${
          tool === "eraser" ? "border-amber-400 bg-amber-500/20 text-amber-200" : "border-slate-700 bg-slate-950 text-slate-300"
        }`}
      >
        <Eraser className="h-3 w-3" aria-hidden="true" />
        Eraser
      </button>

      <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-slate-700" />

      <div className="flex items-center gap-1" role="group" aria-label="Telestration colors">
        {TELESTRATION_COLORS.map((hex) => (
          <button
            key={hex}
            type="button"
            data-testid={`telestration-color-${hex}`}
            aria-label={`Select color ${hex}`}
            aria-pressed={color === hex}
            onClick={() => onColorChange(hex)}
            className={`h-4 w-4 rounded-full border ${
              color === hex ? "scale-110 border-white ring-1 ring-white" : "border-slate-600 opacity-80 hover:opacity-100"
            }`}
            style={{ backgroundColor: hex }}
          />
        ))}
      </div>

      <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-slate-700" />

      <button
        type="button"
        data-testid="telestration-undo"
        disabled={!canUndo}
        onClick={onUndo}
        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-semibold text-slate-300 disabled:opacity-40"
      >
        <Undo2 className="h-3 w-3" aria-hidden="true" />
        Undo
      </button>
      <button
        type="button"
        data-testid="telestration-clear"
        disabled={!canClear}
        onClick={onClear}
        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-semibold text-slate-300 disabled:opacity-40"
      >
        <Trash2 className="h-3 w-3" aria-hidden="true" />
        Clear
      </button>
    </div>
  );
}

export interface TelestrationOverlayProps {
  tool: TelestrationTool;
  color: string;
  strokes: TelestrationStroke[];
  onStrokesChange: React.Dispatch<React.SetStateAction<TelestrationStroke[]>>;
  width?: number;
  height?: number;
  className?: string;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function distToSegment(p: StrokePoint, a: StrokePoint, b: StrokePoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const proj = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + proj * dx), p.y - (a.y + proj * dy));
}

function strokeNearPoint(stroke: TelestrationStroke, pt: StrokePoint, radius: number): boolean {
  const pts = stroke.points;
  if (pts.length === 0) return false;
  if (pts.length === 1) return Math.hypot(pts[0].x - pt.x, pts[0].y - pt.y) <= radius;
  for (let i = 1; i < pts.length; i++) {
    if (distToSegment(pt, pts[i - 1], pts[i]) <= radius) return true;
  }
  return false;
}

function drawStroke(ctx: CanvasRenderingContext2D, stroke: TelestrationStroke, w: number, h: number) {
  const pts = stroke.points;
  if (pts.length === 0) return;

  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (stroke.tool === "pen") {
    ctx.beginPath();
    ctx.moveTo(pts[0].x * w, pts[0].y * h);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x * w, pts[i].y * h);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  const start = pts[0];
  const end = pts[pts.length - 1];
  const x1 = start.x * w;
  const y1 = start.y * h;
  const x2 = end.x * w;
  const y2 = end.y * h;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  const angle = Math.atan2(y2 - y1, x2 - x1);
  const headLen = 14;
  const wing = Math.PI / 7;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - headLen * Math.cos(angle - wing), y2 - headLen * Math.sin(angle - wing));
  ctx.lineTo(x2 - headLen * Math.cos(angle + wing), y2 - headLen * Math.sin(angle + wing));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function TelestrationOverlay({
  tool,
  color,
  strokes,
  onStrokesChange,
  width = 760,
  height = 760,
  className = "",
}: TelestrationOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draftRef = useRef<TelestrationStroke | null>(null);
  const activePointerRef = useRef<number | null>(null);

  const renderAll = (draft: TelestrationStroke | null) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, width, height);
    for (const s of strokes) drawStroke(ctx, s, width, height);
    if (draft) drawStroke(ctx, draft, width, height);
  };

  useEffect(() => {
    renderAll(draftRef.current);
  });

  const toNormPoint = (e: React.PointerEvent<HTMLCanvasElement>): StrokePoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rw = rect.width || width;
    const rh = rect.height || height;
    const clientX = Number.isFinite(e.clientX) ? e.clientX : 0;
    const clientY = Number.isFinite(e.clientY) ? e.clientY : 0;
    return {
      x: clamp01((clientX - rect.left) / rw),
      y: clamp01((clientY - rect.top) / rh),
    };
  };

  const eraseAt = (pt: StrokePoint) => {
    onStrokesChange((prev) => prev.filter((s) => !strokeNearPoint(s, pt, 0.04)));
  };

  const finishDraft = () => {
    const draft = draftRef.current;
    draftRef.current = null;
    activePointerRef.current = null;
    if (!draft) return;
    if (draft.tool === "arrow" && draft.points.length >= 2) {
      const a = draft.points[0];
      const b = draft.points[draft.points.length - 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.005) {
        renderAll(null);
        return;
      }
    }
    onStrokesChange((prev) => [...prev, draft]);
  };

  const interactive = tool !== "off";

  return (
    <canvas
      ref={canvasRef}
      data-testid="telestration-canvas"
      width={width}
      height={height}
      aria-label="Telestration drawing overlay"
      onPointerDown={(e) => {
        if (!interactive) return;
        e.preventDefault();
        activePointerRef.current = e.pointerId;
        const pt = toNormPoint(e);
        if (tool === "eraser") {
          eraseAt(pt);
          return;
        }
        const draft: TelestrationStroke = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          tool,
          color,
          points: tool === "arrow" ? [pt, pt] : [pt],
        };
        draftRef.current = draft;
        renderAll(draft);
      }}
      onPointerMove={(e) => {
        if (!interactive || activePointerRef.current !== e.pointerId) return;
        const pt = toNormPoint(e);
        if (tool === "eraser") {
          eraseAt(pt);
          return;
        }
        const draft = draftRef.current;
        if (!draft) return;
        if (draft.tool === "arrow") {
          draft.points = [draft.points[0], pt];
        } else {
          draft.points = [...draft.points, pt];
        }
        renderAll(draft);
      }}
      onPointerUp={(e) => {
        if (activePointerRef.current !== e.pointerId) return;
        if (tool === "eraser") {
          activePointerRef.current = null;
          return;
        }
        finishDraft();
      }}
      onPointerCancel={() => {
        draftRef.current = null;
        activePointerRef.current = null;
        renderAll(null);
      }}
      className={`absolute inset-0 z-20 h-full w-full touch-none ${
        interactive ? "pointer-events-auto cursor-crosshair" : "pointer-events-none"
      } ${className}`}
    />
  );
}
