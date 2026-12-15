/**
 * Small layout pieces shared by every app page, built on the shadcn primitives.
 * Keep pages declarative: a page is a header plus panels of rows and stats.
 */
import type { ComponentProps, ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("font-display inline-flex items-center gap-2 text-lg", className)}>
      {/* A long call's payoff: flat, then up. */}
      <svg viewBox="0 0 22 20" className="h-5 w-[22px] text-curve" aria-hidden>
        <path d="M1.5 15.5 H10 L20.5 3" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="square" strokeLinejoin="miter" />
      </svg>
      Kairos
    </span>
  );
}

export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-3xl">
        <h1 className="font-display text-3xl sm:text-[2.75rem]">{title}</h1>
        {children && <div className="mt-3 max-w-[68ch] text-sm leading-relaxed text-muted-foreground">{children}</div>}
      </div>
      {actions}
    </div>
  );
}

/** A bordered surface with an optional header row (title left, meta right). */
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
    <section className={cn("min-w-0 overflow-hidden rounded-md bg-card text-card-foreground", className)}>
      {(title || meta) && (
        <header className="flex min-h-11 items-center justify-between gap-3 border-b border-border/70 px-4 py-2.5">
          <h2 className="truncate text-sm font-semibold">{title}</h2>
          {meta && <div className="shrink-0 text-xs text-muted-foreground">{meta}</div>}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** Label/value row; `strong` makes it a totals line. */
export function KV({ label, children, strong, className }: { label: ReactNode; children: ReactNode; strong?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-1.5 text-sm", strong && "mt-1 border-t pt-2.5 font-semibold", className)}>
      <span className={cn(!strong && "text-muted-foreground")}>{label}</span>
      <span className="num text-right">{children}</span>
    </div>
  );
}

export function Stat({ label, children, tone, className }: { label: ReactNode; children: ReactNode; tone?: "up" | "down"; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="eyebrow mb-1">{label}</div>
      <div className={cn("num truncate text-lg font-semibold sm:text-xl", tone === "up" && "text-up", tone === "down" && "text-down")}>{children}</div>
    </div>
  );
}

export function Empty({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("px-4 py-10 text-center text-sm text-muted-foreground", className)}>{children}</div>;
}

/** Single-choice segmented control. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
  size = "default",
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; className?: string; disabled?: boolean; title?: string }[];
  className?: string;
  size?: "sm" | "default";
}) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      className={cn("w-full rounded-md bg-muted p-0.5", className)}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          title={o.title}
          className={cn(
            "flex-1 rounded-[4px]! border-0 font-medium text-muted-foreground data-[state=on]:bg-accent data-[state=on]:text-foreground",
            size === "sm" ? "h-7 text-xs" : "h-8 text-sm",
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
        <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
        {hint && <span className="num truncate text-xs text-muted-foreground">{hint}</span>}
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
