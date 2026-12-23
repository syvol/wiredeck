import { effect, signal, type ViewRef } from "nsh";

// Keep manual scrolling free until the selection or the space available to tabs changes.
export function createTabStrip(activeId: () => string) {
  const width = signal(0);
  function track(id: string) {
    const view = signal<ViewRef | null>(null);
    effect(() => {
      if (activeId() === id && width() > 0) {
        view()?.reveal({ horizontal: "nearest", animated: false });
      }
    });
    return (ref: ViewRef) => view.set(ref);
  }
  return { width, track };
}
