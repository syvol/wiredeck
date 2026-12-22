import { Canvas, colorScheme, Path2D } from "nsh";

// Small monochrome strokes share a 24-point grid. The brand uses its own 32×26 grid.
const paths = {
  chevron: "M6 9l6 6 6-6",
  folder: "M2 6a2 2 0 0 1 2-2h4.5a2 2 0 0 1 1.5.7l2 2.3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20",
  folderPlus: "M2 6a2 2 0 0 1 2-2h4.5a2 2 0 0 1 1.5.7l2 2.3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM12 11v6M9 14h6",
  layers: "m12 3 9 4.5-9 4.5-9-4.5ZM3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5",
  play: "M6 4l14 8-14 8V4Z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
  reload: "M21 10a9 9 0 1 0-1.5 7M21 4v6h-6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5",
  key: "M10.3 10.2a6 6 0 1 1 3.5 3.5L11 16.5H8V20H5.5L4 21.5H2V18zM17 7h.1",
  transfer: "M3 7h18l-4-4M21 17H3l4 4",
  import: "M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  moon: "M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  quick: "M14 2 4 14h7l-1 8 10-12h-7z",
  home: "M3 10 12 3l9 7v10h-6v-7H9v7H3z",
  check: "M5 12l4 4L19 6",
  close: "M6 6l12 12M6 18 18 6",
  plus: "M5 12h14M12 5v14",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 0 0 0 18M12 3a14.5 14.5 0 0 1 0 18",
  language: "M4 5h7M7.5 3v2M5.5 5c0 4.2 2.5 7.5 6 9M9.5 8.5c-.8 2.3-2.6 4.4-5.5 5.5M13 19l4-9 4 9M14.4 16h5.2",
  sliders: "M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M11 16v4",
  shield: "M12 3l7 3v6c0 4.8-3 7.9-7 9-4-1.1-7-4.2-7-9V6l7-3Zm-2.5 9 1.8 1.8 3.5-3.6",
  keyboard: "M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm3 4h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6",
  monitor: "M3 4h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm5 16h8M12 16v4",
};

export type TitleIconName = keyof typeof paths | "brand";

export function TitleIcon(props: { name: TitleIconName; size?: number; color?: string }) {
  const size = props.size ?? 16;
  return (
    <Canvas
      class="shrink-0 pointer-events-none"
      style={{ width: size, height: size }}
      draw={(ctx) => {
        const dark = colorScheme() === "dark";
        const name = props.name;
        if (name === "brand") {
          ctx.scale(size / 32, size / 32);
          ctx.translate(0, 3);
          ctx.fillStyle = dark ? "#659aff" : "#2563eb";
          ctx.fill(new Path2D("M.7 3h6.1l4.6 13.2L16.4 3h5.7l-7.6 19a2 2 0 0 1-1.9 1.3H10a2 2 0 0 1-1.9-1.3z"));
          ctx.globalAlpha = 0.78;
          ctx.fill(new Path2D("M17.15 17.1 20 10l2 6.1L26.8 3h5l-7.2 19a2 2 0 0 1-1.9 1.3h-2.1a2 2 0 0 1-1.9-1.3z"));
        } else {
          ctx.scale(size / 24, size / 24);
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.lineWidth = name === "chevron" || name === "check" ? 2.1 : 1.85;
          const path = new Path2D(paths[name]);
          const ink = props.color ?? (dark ? "#afbed1" : "#57687e");
          if (name === "folder") {
            ctx.fillStyle = ink;
            ctx.globalAlpha = 0.12;
            ctx.fill(path);
            ctx.globalAlpha = 1;
          }
          ctx.strokeStyle = ink;
          ctx.stroke(path);
        }
      }}
    />
  );
}
