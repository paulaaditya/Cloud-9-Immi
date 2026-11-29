import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  TELESTRATION_COLORS,
  TelestrationOverlay,
  TelestrationToolbar,
  type TelestrationStroke,
  type TelestrationTool,
} from "./TelestrationOverlay";

function Harness({ initialTool = "off" as TelestrationTool }) {
  const [tool, setTool] = useState<TelestrationTool>(initialTool);
  const [color, setColor] = useState<string>(TELESTRATION_COLORS[0]);
  const [strokes, setStrokes] = useState<TelestrationStroke[]>([]);

  return (
    <div>
      <TelestrationToolbar
        tool={tool}
        onToolChange={setTool}
        color={color}
        onColorChange={setColor}
        canUndo={strokes.length > 0}
        onUndo={() => setStrokes((s) => s.slice(0, -1))}
        canClear={strokes.length > 0}
        onClear={() => setStrokes([])}
      />
      <div className="relative h-64 w-64">
        <TelestrationOverlay
          tool={tool}
          color={color}
          strokes={strokes}
          onStrokesChange={setStrokes}
          width={256}
          height={256}
        />
      </div>
      <div data-testid="stroke-count">{strokes.length}</div>
      <div data-testid="stroke-tools">{strokes.map((s) => `${s.tool}:${s.color}`).join(",")}</div>
    </div>
  );
}

describe("TelestrationOverlay", () => {
  const origPointerEvent = window.PointerEvent;

  beforeAll(() => {
    class MockPointerEvent extends MouseEvent {
      pointerId: number;
      constructor(type: string, props: PointerEventInit = {}) {
        super(type, props);
        this.pointerId = props.pointerId ?? 1;
      }
    }
    window.PointerEvent = MockPointerEvent as unknown as typeof PointerEvent;
  });

  afterAll(() => {
    window.PointerEvent = origPointerEvent;
  });

  it("disables pointer events when tool is off and enables them for pen/arrow/eraser", () => {
    render(<Harness />);
    const canvas = screen.getByTestId("telestration-canvas");
    expect(canvas).toHaveClass("pointer-events-none");

    fireEvent.click(screen.getByTestId("telestration-tool-pen"));
    expect(canvas).toHaveClass("pointer-events-auto");

    fireEvent.click(screen.getByTestId("telestration-tool-pen"));
    expect(canvas).toHaveClass("pointer-events-none");
  });

  it("records pen strokes, straight arrows, erases nearby strokes, and supports Undo and Clear", () => {
    render(<Harness initialTool="pen" />);
    const canvas = screen.getByTestId("telestration-canvas");

    fireEvent.pointerDown(canvas, { clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 60, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 60, clientY: 60, pointerId: 1 });
    expect(screen.getByTestId("stroke-count")).toHaveTextContent("1");

    fireEvent.click(screen.getByTestId("telestration-color-#14b8a6"));
    fireEvent.click(screen.getByTestId("telestration-tool-arrow"));
    fireEvent.pointerDown(canvas, { clientX: 180, clientY: 180, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 220, clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 220, clientY: 220, pointerId: 1 });
    expect(screen.getByTestId("stroke-count")).toHaveTextContent("2");
    expect(screen.getByTestId("stroke-tools")).toHaveTextContent("pen:#fa4454,arrow:#14b8a6");

    fireEvent.click(screen.getByTestId("telestration-tool-eraser"));
    fireEvent.pointerDown(canvas, { clientX: 40, clientY: 40, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 40, clientY: 40, pointerId: 1 });
    expect(screen.getByTestId("stroke-count")).toHaveTextContent("1");
    expect(screen.getByTestId("stroke-tools")).toHaveTextContent("arrow:#14b8a6");

    fireEvent.click(screen.getByTestId("telestration-undo"));
    expect(screen.getByTestId("stroke-count")).toHaveTextContent("0");

    fireEvent.click(screen.getByTestId("telestration-tool-pen"));
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 140, clientY: 140, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 140, clientY: 140, pointerId: 1 });
    expect(screen.getByTestId("stroke-count")).toHaveTextContent("1");

    fireEvent.click(screen.getByTestId("telestration-clear"));
    expect(screen.getByTestId("stroke-count")).toHaveTextContent("0");
  });
});
