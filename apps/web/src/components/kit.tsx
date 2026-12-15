/**
 * Layout pieces shared by every page. Surfaces are black; structure comes from
 * hairlines and spacing. Colour is reserved for market direction (up/down).
 */
import type { ComponentProps, ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

/** The mark is a long call's payoff: flat at the loss, then rising (blue). */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-[17px] font-semibold tracking-[-0.03em]", className)}>
      <svg viewBox="0 0 22 16" className="h-4 w-[22px]" aria-hidden>
        <path d="M1 12.5 H10" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" />
        <path d="M10 12.5 L21 2" fill="none" stroke="var(--up)" strokeWidth="2.5" strokeLinecap="square" />
      </svg>
      Kairos
    </span>
  );
}

export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:mb-8 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="display text-4xl sm:text-5xl">{title}</h1>
        {children && <div className="mt-3 max-w-[64ch] text-sm leading-relaxed text-muted-foreground">{children}</div>}
      </div>
      {actions}
    </div>
  );
}

/** A hairline-bordered region with an optional header (title left, meta right). */
export function Panel({
  title,
  meta,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("min-w-0 overflow-hidden rounded-md border", className)}>
      {(title || meta) && (
        <header className="flex min-h-10 items-center justify-between gap-3 border-b px-4 py-2">
          <h2 className="truncate text-[13px] font-medium">{title}</h2>
          {meta && <div className="label shrink-0">{meta}</div>}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** Label/value row; `strong` makes it a totals line. */
export function KV({ label, children, strong, className }: { label: ReactNode; children: ReactNode; strong?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-1.5 text-[13px]", strong && "mt-1.5 border-t pt-3 text-sm font-medium", className)}>
      <span className={cn(!strong && "text-muted-foreground")}>{label}</span>
      <span className="num text-right">{children}</span>
    </div>
  );
}

export function Stat({ label, children, tone, className }: { label: ReactNode; children: ReactNode; tone?: "up" | "down"; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="label mb-1.5">{label}</div>
      <div className={cn("num truncate text-xl font-medium sm:text-2xl", tone === "up" && "text-up", tone === "down" && "text-down")}>{children}</div>
    </div>
  );
}

export function Empty({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("px-4 py-12 text-center text-sm text-muted-foreground", className)}>{children}</div>;
}

/**
 * Single-choice control. `box`: hairline box, the chosen item inverted (white).
 * `line`: text tabs with a white underline.
 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
  size = "default",
  variant = "box",
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; className?: string; disabled?: boolean; title?: string }[];
  className?: string;
  size?: "sm" | "default";
  variant?: "box" | "line";
}) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      className={cn(variant === "box" ? "w-full gap-0 rounded-md border p-0.5" : "w-full justify-start gap-5 border-b", className)}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          title={o.title}
          className={cn(
            "border-0 font-medium text-muted-foreground hover:bg-transparent hover:text-foreground disabled:text-faint",
            variant === "box"
              ? "flex-1 rounded-[3px]! data-[state=on]:bg-foreground data-[state=on]:text-background"
              : "-mb-px h-auto! min-w-0 flex-none rounded-none! border-b border-transparent px-0! pb-2.5 data-[state=on]:border-foreground data-[state=on]:bg-transparent data-[state=on]:text-foreground",
            variant === "box" && (size === "sm" ? "h-7 text-xs" : "h-8 text-[13px]"),
            variant === "line" && "text-[13px]",
            o.className,
          )}
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Label row (name left, hint right) above a control. */
export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <Label className="label text-[11px] font-normal">{label}</Label>
        {hint && <span className="label truncate">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

export function Hint({ className, ...props }: ComponentProps<"p">) {
  return <p className={cn("text-xs leading-relaxed text-muted-foreground", className)} {...props} />;
}

/** Signed number with up/down colour. */
export function Signed({ value, children }: { value: number; children: ReactNode }) {
  return <span className={cn("num", value > 0 && "text-up", value < 0 && "text-down")}>{children}</span>;
}
