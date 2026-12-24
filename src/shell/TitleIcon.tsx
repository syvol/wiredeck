import { Canvas, colorScheme, Path2D } from "nsh";

// Small monochrome strokes share a 24-point grid. The brand icon uses the 832×832 A1 squircle grid (96..928).
const BRAND_SQUIRCLE =
  "M 512.00,96.00 L 695.04,96.00 C 809.86,96.00 867.26,96.00 897.63,126.37 C 928.00,156.74 928.00,214.14 928.00,328.96 L 928.00,695.04 C 928.00,809.86 928.00,867.26 897.63,897.63 C 867.26,928.00 809.86,928.00 695.04,928.00 L 328.96,928.00 C 214.14,928.00 156.74,928.00 126.37,897.63 C 96.00,867.26 96.00,809.86 96.00,695.04 L 96.00,328.96 C 96.00,214.14 96.00,156.74 126.37,126.37 C 156.74,96.00 214.14,96.00 328.96,96.00 Z";
const BRAND_LOWER =
  "M 406.00,490.00 C 406.00,479.12 411.12,474.00 422.00,474.00 L 682.00,474.00 C 701.04,474.00 704.35,480.96 692.36,495.74 L 468.38,771.81 C 457.24,785.54 453.36,783.79 456.24,766.35 L 489.39,565.79 C 491.17,555.05 486.88,550.00 476.00,550.00 L 422.00,550.00 C 411.12,550.00 406.00,544.88 406.00,534.00 Z";
const BRAND_UPPER =
  "M 567.76,257.65 C 570.64,240.21 566.76,238.46 555.62,252.19 L 331.64,528.26 C 319.65,543.04 322.96,550.00 342.00,550.00 L 556.00,550.00 C 569.60,550.00 577.78,543.85 581.56,530.79 L 593.55,489.37 C 596.58,478.92 592.88,474.00 582.00,474.00 L 548.00,474.00 C 537.12,474.00 532.83,468.95 534.61,458.21 Z";
const paths = {
  chevron: "M6 9l6 6 6-6",
  chevronRight: "M9 6l6 6-6 6",
  chevronUp: "M6 15l6-6 6 6",
  split: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 4v16",
  bookOpen: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5Q16 3 12 6v14",
  fileText: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M8 12h8M8 16h6",
  folder: "M2 6a2 2 0 0 1 2-2h4.5a2 2 0 0 1 1.5.7l2 2.3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20",
  folderPlus: "M2 6a2 2 0 0 1 2-2h4.5a2 2 0 0 1 1.5.7l2 2.3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM12 11v6M9 14h6",
  layers: "m12 3 9 4.5-9 4.5-9-4.5ZM3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5",
  play: "M6 4l14 8-14 8V4Z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
  reload: "M21 10a9 9 0 1 0-1.5 7M21 4v6h-6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5",
  key: "M10.3 10.2a6 6 0 1 1 3.5 3.5L11 16.5H8V20H5.5L4 21.5H2V18zM17 7h.1",
  export: "M12 15V3m-4 4 4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  import: "M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  moon: "M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  quick: "M14 2 4 14h7l-1 8 10-12h-7z",
  home: "M3 10 12 3l9 7v10h-6v-7H9v7H3z",
  check: "M5 12l4 4L19 6",
  close: "M6 6l12 12M6 18 18 6",
  plus: "M5 12h14M12 5v14",
  more: "M3.3 12a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0ZM10.3 12a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0ZM17.3 12a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0Z",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  arrowUpRight: "M6 18 18 6M6 6h12v12",
  externalWindow: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3",
  send: "m21 3-7 18-4-7-7-4zM10 14 21 3",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  stream: "M4 10v4m4-8v12m4-15v18m4-14v10m4-7v4",
  socket: "m8 4-5 5 5 5M3 9h12m1 1 5 5-5 5m5-5H9",
  plug: "m14 7 4-4m-1 7 4-4M9 7l8 8m-7-7-4 4a4.3 4.3 0 0 0 6 6l4-4M7 17l-4 4",
  network: "M9 3h6v6H9zM2 16h6v5H2zM16 16h6v5h-6zM12 9v4M5 16v-3h14v3",
  users: "M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM1.5 21v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M16 3.3a4 4 0 0 1 0 7.5M18 14a5 5 0 0 1 4.5 5v2",
  terminal: "m4 6 6 6-6 6m9 0h7",
  braces: "M9 3H7a2 2 0 0 0-2 2v4l-2 3 2 3v4a2 2 0 0 0 2 2h2M15 3h2a2 2 0 0 1 2 2v4l2 3-2 3v4a2 2 0 0 1-2 2h-2",
  tabs: "M3 7V5a2 2 0 0 1 2-2h12m-8 4h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM7 11h14",
  box: "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5",
  folderOpen: "M3 19 1.8 6a2 2 0 0 1 2-2h5l2.5 3H18a2 2 0 0 1 2 2v1M3 19l2.6-8H22l-2.5 8a1.5 1.5 0 0 1-1.5 1H4a1 1 0 0 1-1-1Z",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 0 0 0 18M12 3a14.5 14.5 0 0 1 0 18",
  language: "M4 5h7M7.5 3v2M5.5 5c0 4.2 2.5 7.5 6 9M9.5 8.5c-.8 2.3-2.6 4.4-5.5 5.5M13 19l4-9 4 9M14.4 16h5.2",
  sliders: "M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M11 16v4",
  shield: "M12 3l7 3v6c0 4.8-3 7.9-7 9-4-1.1-7-4.2-7-9V6l7-3Zm-2.5 9 1.8 1.8 3.5-3.6",
  keyboard: "M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm3 4h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6",
  monitor: "M3 4h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm5 16h8M12 16v4",
};

export type TitleIconName = keyof typeof paths | "brand";

export function TitleIcon(props: { name: TitleIconName; size?: number; color?: string; testID?: string }) {
  const size = props.size ?? 16;
  return (
    <Canvas
      testID={props.testID}
      class="shrink-0 pointer-events-none"
      style={{ width: size, height: size }}
      draw={(ctx) => {
        const dark = colorScheme() === "dark";
        const name = props.name;
        if (name === "brand") {
          const unit = 832 / size;
          ctx.save();
          ctx.scale(size / 832, size / 832);
          ctx.translate(-96, -96);

          const sq = new Path2D(BRAND_SQUIRCLE);
          const lower = new Path2D(BRAND_LOWER);
          const upper = new Path2D(BRAND_UPPER);
          ctx.clip(sq);

          // Vibrant multi-layer mint-emerald backdrop
          const bgDiag = ctx.createLinearGradient(120, 96, 904, 928);
          bgDiag.addColorStop(0, "#4ade80");
          bgDiag.addColorStop(0.5, "#10b981");
          bgDiag.addColorStop(1, "#0d9488");
          ctx.fillStyle = bgDiag;
          ctx.fillRect(96, 96, 832, 832);

          const sunGlow = ctx.createRadialGradient(250, 190, 0, 250, 190, 560);
          sunGlow.addColorStop(0, "rgba(167, 243, 208, 0.52)");
          sunGlow.addColorStop(0.48, "rgba(110, 231, 183, 0.16)");
          sunGlow.addColorStop(1, "rgba(110, 231, 183, 0)");
          ctx.fillStyle = sunGlow;
          ctx.fillRect(96, 96, 832, 832);

          const bottomDepth = ctx.createRadialGradient(810, 850, 0, 810, 850, 520);
          bottomDepth.addColorStop(0, "rgba(6, 95, 70, 0.34)");
          bottomDepth.addColorStop(0.6, "rgba(4, 120, 87, 0.10)");
          bottomDepth.addColorStop(1, "rgba(6, 95, 70, 0)");
          ctx.fillStyle = bottomDepth;
          ctx.fillRect(96, 96, 832, 832);

          // Soft deterministic dual-layer bolt drop shadows
          ctx.save();
          ctx.translate(0, 18);
          ctx.fillStyle = "rgba(2, 44, 34, 0.14)";
          ctx.fill(lower);
          ctx.fill(upper);
          ctx.restore();

          ctx.save();
          ctx.translate(0, 7);
          ctx.fillStyle = "rgba(6, 78, 59, 0.18)";
          ctx.fill(lower);
          ctx.fill(upper);
          ctx.restore();

          // Lower/Right frosted-crystal shard + waist cast shadow
          const frosted = ctx.createLinearGradient(420, 450, 700, 790);
          frosted.addColorStop(0, "rgba(255, 255, 255, 0.90)");
          frosted.addColorStop(0.5, "rgba(236, 253, 245, 0.84)");
          frosted.addColorStop(1, "rgba(209, 250, 229, 0.88)");
          ctx.fillStyle = frosted;
          ctx.fill(lower);

          ctx.save();
          ctx.clip(lower);
          ctx.save();
          ctx.translate(10, 14);
          ctx.fillStyle = "rgba(6, 78, 59, 0.20)";
          ctx.fill(upper);
          ctx.restore();
          ctx.save();
          ctx.translate(4, 6);
          ctx.fillStyle = "rgba(4, 120, 87, 0.18)";
          ctx.fill(upper);
          ctx.restore();
          ctx.restore();

          ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
          ctx.lineWidth = unit * 0.6;
          ctx.stroke(lower);

          // Upper/Left solid porcelain-white shard
          const porcelain = ctx.createLinearGradient(340, 220, 680, 790);
          porcelain.addColorStop(0, "#ffffff");
          porcelain.addColorStop(0.68, "#f8fffe");
          porcelain.addColorStop(1, "#dcfce7");
          ctx.fillStyle = porcelain;
          ctx.fill(upper);

          ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
          ctx.lineWidth = unit * 0.6;
          ctx.stroke(upper);

          // Apple Sequoia inner specular rim (clipped inside squircle -> 1pt inner border)
          const rim = ctx.createLinearGradient(200, 96, 824, 928);
          rim.addColorStop(0, "rgba(255, 255, 255, 0.48)");
          rim.addColorStop(0.4, "rgba(255, 255, 255, 0.16)");
          rim.addColorStop(1, "rgba(2, 44, 34, 0.22)");
          ctx.strokeStyle = rim;
          ctx.lineWidth = unit * 2;
          ctx.stroke(sq);

          ctx.restore();
        } else {
          ctx.scale(size / 24, size / 24);
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.lineWidth = name === "chevron" || name === "check" ? 2.1 : 1.85;
          const path = new Path2D(paths[name]);
          const ink = props.color ?? (dark ? "#afbed1" : "#57687e");
          if (name === "more") {
            ctx.fillStyle = ink;
            ctx.fill(path);
            return;
          }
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
