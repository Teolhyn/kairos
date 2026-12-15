import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Design-review tool: flips <html data-palette> between the candidate
 * palettes and remembers the choice. Remove once a palette is picked.
 */
const PALETTES = [
  { id: "wisteria", name: "Wisteria", swatch: ["#000000", "#7f95d1", "#ff82a9"] },
  { id: "rose", name: "Rose", swatch: ["#fcefef", "#846a6a", "#353b3c"] },
  { id: "original", name: "Original", swatch: ["#f1efe8", "#ff4f00", "#121212"] },
  { id: "starlight", name: "Starlight", swatch: ["#e9edf0", "#f4c542", "#0d1626"] },
] as const;
type Palette = (typeof PALETTES)[number]["id"];
const KEY = "kairos.palette";

function stored(): Palette {
  const v = localStorage.getItem(KEY);
  return PALETTES.some((p) => p.id === v) ? (v as Palette) : "wisteria";
}

/** Set the palette on <html>; always-dark palettes also turn on dark mode outside the app. */
function apply(id: Palette) {
  const html = document.documentElement;
  html.dataset.palette = id;
  const inApp = location.pathname.startsWith("/app");
  html.classList.toggle("dark", id === "wisteria" || inApp);
}

export function applyStoredPalette() {
  apply(stored());
}

export function PaletteSwitcher() {
  const [current, setCurrent] = useState<Palette>(stored);
  const [open, setOpen] = useState(false);
  const pick = (id: Palette) => {
    localStorage.setItem(KEY, id);
    apply(id);
    setCurrent(id);
    setOpen(false);
  };
  const now = PALETTES.find((p) => p.id === current)!;
  const swatch = (colors: readonly string[]) => (
    <span className="flex overflow-hidden rounded-[3px] ring-1 ring-black/10">
      {colors.map((c) => (
        <i key={c} className="size-3.5" style={{ background: c }} />
      ))}
    </span>
  );
  const pos = "fixed right-3 bottom-[calc(env(safe-area-inset-bottom)+9.5rem)] z-50 md:right-auto md:bottom-4 md:left-4";
  if (!open)
    return (
      <button
        onClick={() => setOpen(true)}
        aria-label={`Palette: ${now.name}. Change`}
        className={cn(pos, "flex items-center gap-2 rounded-md border bg-popover p-1.5 text-xs text-popover-foreground shadow-lg")}
      >
        {swatch(now.swatch)}
        <span className="hidden md:inline">{now.name}</span>
      </button>
    );
  return (
    <div
      role="radiogroup"
      aria-label="Palette"
      className={cn(pos, "flex flex-col gap-1 rounded-md border bg-popover p-1 text-popover-foreground shadow-lg")}
    >
      {PALETTES.map((p) => (
        <button
          key={p.id}
          role="radio"
          aria-checked={current === p.id}
          title={p.name}
          onClick={() => pick(p.id)}
          className={cn("flex items-center gap-2 rounded-[4px] px-1.5 py-1 text-xs", current === p.id ? "bg-accent font-semibold" : "text-muted-foreground hover:text-foreground")}
        >
          {swatch(p.swatch)}
          <span>{p.name}</span>
        </button>
      ))}
    </div>
  );
}
