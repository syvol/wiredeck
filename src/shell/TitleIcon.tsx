import { Canvas, colorScheme, Path2D } from "nsh";

// Small monochrome strokes share a 24-point grid. The brand uses its own 32×26 grid.
const paths = {
  chevron: "M6 9l6 6 6-6",
  folder: "M2 6a2 2 0 0 1 2-2h4.5a2 2 0 0 1 1.5.7l2 2.3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20",
  reload: "M21 10a9 9 0 1 0-1.5 7M21 4v6h-6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5",
  key: "M10.3 10.2a6 6 0 1 1 3.5 3.5L11 16.5H8V20H5.5L4 21.5H2V18zM17 7h.1",
  transfer: "M3 7h18l-4-4M21 17H3l4 4",
  moon: "M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  quick: "M14 2 4 14h7l-1 8 10-12h-7z",
  home: "M3 10 12 3l9 7v10h-6v-7H9v7H3z",
  check: "M5 12l4 4L19 6",
  close: "M6 6l12 12M6 18 18 6",
  plus: "M5 12h14M12 5v14",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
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
