import { qrModules, qrRuns } from "@/lib/cards/codes";

/** The quiet edge a QR code needs around it, in modules. */
const EDGE = 4;

/** A QR code, always black on white so a phone reads it in the dark theme too. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const modules = qrModules(text);
  const size = modules.length + EDGE * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="w-full max-w-72 rounded-lg bg-white">
      <path
        fill="#000"
        d={qrRuns(modules)
          .map(({ row, col, length }) => `M${col + EDGE} ${row + EDGE}h${length}v1h-${length}z`)
          .join("")}
      />
    </svg>
  );
}
