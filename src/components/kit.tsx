import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/* Visual primitives adapted from the Lovable mockup (kit.tsx). Server-safe: no hooks. */

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("animate-fade-up mx-auto w-full max-w-7xl px-4 py-6 sm:px-8 sm:py-8", className)}>{children}</div>;
}

export function PageHeader({
  eyebrow,
  title,
  desc,
  actions,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  desc?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <div className="text-teal mb-1 text-xs font-semibold tracking-wider uppercase">{eyebrow}</div>}
        <h1 className="text-2xl font-semibold sm:text-3xl">{title}</h1>
        {desc && <p className="text-muted-foreground mt-1.5 max-w-2xl text-sm">{desc}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({ children, className, ...rest }: { children: ReactNode; className?: string } & Omit<React.ComponentProps<"div">, "className" | "children">) {
  return (
    <div className={cn("bg-card shadow-card rounded-2xl border p-5", className)} {...rest}>
      {children}
    </div>
  );
}

export function PanelTitle({ children, icon, action }: { children: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        {icon}
        {children}
      </h3>
      {action}
    </div>
  );
}

export function Stat({ label, value, hint, icon }: { label: ReactNode; value: ReactNode; hint?: ReactNode; icon?: ReactNode }) {
  return (
    <Panel className="p-4">
      <div className="text-muted-foreground flex items-center justify-between text-xs font-medium">
        {label}
        {icon}
      </div>
      <div className="font-display mt-2 text-2xl font-semibold">{value}</div>
      {hint && <div className="text-muted-foreground mt-0.5 text-xs">{hint}</div>}
    </Panel>
  );
}

const tones = {
  teal: "bg-teal-soft text-teal",
  navy: "bg-navy-soft text-navy",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-destructive-soft text-destructive",
  info: "bg-info-soft text-info",
  muted: "bg-muted text-muted-foreground",
} as const;
export type Tone = keyof typeof tones;

export function Pill({ tone = "muted", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Bar({
  value,
  tone = "teal",
  className,
}: {
  value: number;
  tone?: "teal" | "navy" | "warning" | "success";
  className?: string;
}) {
  const c = { teal: "bg-teal", navy: "bg-navy", warning: "bg-warning", success: "bg-success" }[tone];
  return (
    <div className={cn("bg-muted h-2 w-full overflow-hidden rounded-full", className)}>
      <div className={cn("h-full rounded-full transition-all duration-700", c)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function Ring({ value, size = 96, label }: { value: number; size?: number; label?: string }) {
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} strokeWidth={8} className="stroke-muted fill-none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={8}
          strokeLinecap="round"
          className="stroke-teal fill-none transition-all duration-700"
          strokeDasharray={c}
          strokeDashoffset={c - (c * value) / 100}
        />
      </svg>
      <div className="absolute text-center">
        <div className="font-display text-xl font-semibold">{value}%</div>
        {label && <div className="text-muted-foreground text-[10px]">{label}</div>}
      </div>
    </div>
  );
}

export function Empty({ icon, title, desc, action }: { icon: ReactNode; title: ReactNode; desc: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed p-8 text-center">
      <div className="bg-teal-soft text-teal mb-3 grid size-11 place-items-center rounded-full">{icon}</div>
      <div className="font-semibold">{title}</div>
      <p className="text-muted-foreground mt-1 max-w-sm text-sm">{desc}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function scoreTone(v: number | null): Tone {
  if (v == null) return "muted";
  return v >= 80 ? "success" : v >= 60 ? "teal" : "warning";
}

export function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-5 text-sm">
      <div className="text-muted-foreground mb-2 text-xs font-semibold tracking-wider uppercase">{title}</div>
      {children}
    </div>
  );
}
