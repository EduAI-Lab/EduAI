import { useEffect, useRef, useState } from "react";
import { IconDownload, IconTable, IconChartLine } from "@tabler/icons-react";
import { ChartGraphic, DrawingGraphic } from "./visual-graphic";
import type { StaticVisual, Visual } from "./visual";
import { InteractiveLesson } from "./interactive-lesson";

// Export only the local renderer's SVG, including axis names and a title.
// Never serialize the surrounding transcript or send course data off-site.
function saveImage(graphic: SVGSVGElement, spec: StaticVisual) {
  const svg = graphic.cloneNode(true);
  if (!(svg instanceof SVGSVGElement)) return;
  svg.querySelector("[data-pointer]")?.remove();
  for (const attribute of Array.from(svg.attributes)) {
    if (!["viewBox", "fontSize", "font-size", "font-weight", "fill"].includes(attribute.name))
      svg.removeAttribute(attribute.name);
  }
  const { width, height } = graphic.viewBox.baseVal;
  const needsAxes = spec.type !== "drawing";
  svg.setAttribute("viewBox", "-12 -60 " + (width + 24) + " " + (height + 100));
  svg.setAttribute("width", String(width + 24));
  svg.setAttribute("height", String(height + 100));
  svg.setAttribute("color", "#162437");
  svg.setAttribute("font-family", "Arial, sans-serif");
  const background = document.createElementNS(svg.namespaceURI, "rect");
  for (const [key, val] of Object.entries({
    x: -12,
    y: -60,
    width: width + 24,
    height: height + 100,
    fill: "white",
  }))
    background.setAttribute(key, String(val));
  svg.prepend(background);
  const label = (text: string, y: number, size: number) => {
    const node = document.createElementNS(svg.namespaceURI, "text");
    node.setAttribute("x", "0");
    node.setAttribute("y", String(y));
    node.setAttribute("font-size", String(size));
    if (text.length * size * 0.6 > width) {
      node.setAttribute("textLength", String(width));
      node.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
    node.textContent = text;
    svg.append(node);
  };
  label(spec.title, -33, 18);
  if (needsAxes) {
    label(spec.y, -8, 13);
    label(spec.x, height + 24, 13);
  }
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "eduai-" + spec.type + ".svg";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const actionClass =
  "inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary";

export function ChatVisual({ spec }: { spec: Visual }) {
  if ("mode" in spec) return <InteractiveLesson key={JSON.stringify(spec)} spec={spec} />;
  return <StaticFigure spec={spec} />;
}

function StaticFigure({ spec }: { spec: StaticVisual }) {
  const [table, setTable] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [width, setWidth] = useState(580);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el || !window.ResizeObserver) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setWidth(Math.max(260, Math.round(entry.contentRect.width)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <figure className="my-2 w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <strong className="min-w-0 flex-1 basis-48 text-base leading-snug [overflow-wrap:anywhere]">
          {spec.title}
        </strong>
        <div className="flex items-center gap-1">
          {spec.type === "drawing" && width < 520 && (
            <button type="button" className={actionClass} onClick={() => setZoom(!zoom)}>
              {zoom ? "Fit" : "Enlarge"}
            </button>
          )}
          {spec.type !== "drawing" && (
            <button type="button" className={actionClass} onClick={() => setTable(!table)}>
              {table ? <IconChartLine size={16} /> : <IconTable size={16} />}
              {table ? "Chart" : "Data"}
            </button>
          )}
          <button
            type="button"
            className={actionClass}
            aria-label="Download SVG image"
            title="Download SVG image"
            onClick={() => {
              const svg = host.current?.querySelector("svg");
              if (svg) saveImage(svg, spec);
            }}
          >
            <IconDownload size={17} />
          </button>
        </div>
      </figcaption>
      <div className="p-4">
        <div ref={host} hidden={table} className="overflow-x-auto">
          {spec.type === "drawing" ? (
            <div className={zoom && width < 520 ? "min-w-[540px]" : undefined}>
              <DrawingGraphic spec={spec} />
            </div>
          ) : (
            <ChartGraphic spec={spec} width={width} />
          )}
        </div>
        {spec.type === "drawing" ? (
          <p className="mt-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
            {spec.description}
          </p>
        ) : (
          table && (
            <div className="max-h-80 overflow-auto">
              <table
                aria-label={spec.title}
                className="w-full text-sm tabular-nums [overflow-wrap:anywhere]"
              >
                <thead className="sticky top-0 bg-card">
                  <tr>
                    <th scope="col" className="py-2 text-left">
                      {spec.x}
                    </th>
                    <th scope="col" className="py-2 text-right">
                      {spec.y}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {spec.data.map(([x, y], i) => (
                    <tr key={i} className="border-t border-border">
                      <td className="py-2">{x}</td>
                      <td className="py-2 text-right">{y}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>
    </figure>
  );
}
