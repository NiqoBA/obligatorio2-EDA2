"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  Activity,
  ClipboardCheck,
  Dna,
  FileCheck2,
  GraduationCap,
  House,
  KeyRound,
  LayoutDashboard,
  Library,
  LineChart,
  ListChecks,
  LogOut,
  Menu,
  MessageCircleQuestion,
  Search,
  Settings,
  Sparkles,
  SlidersHorizontal,
  Theater,
  Users,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * App shell adapted from the Lovable mockup. Navigation items are computed on
 * the SERVER from the authenticated user's real role/permissions (and optional
 * UI-view preview for supervisors). This component only renders them.
 */

const ICONS = {
  home: House,
  diagnostic: ClipboardCheck,
  training: GraduationCap,
  roleplays: Theater,
  progress: LineChart,
  dashboard: LayoutDashboard,
  reps: Users,
  knowledge: Library,
  cards: FileCheck2,
  scenarios: SlidersHorizontal,
  evaluations: ListChecks,
  search: Search,
  admin: Settings,
  activity: Activity,
  assistant: Sparkles,
  coach: MessageCircleQuestion,
} as const;
export type NavIcon = keyof typeof ICONS;

export interface NavItem {
  href: string;
  label: string;
  icon: NavIcon;
  /** Shown with a small marker: screen is a preview without backend yet. */
  preview?: boolean;
  exact?: boolean;
}
export interface NavSection {
  title?: string;
  items: NavItem[];
}

export interface ShellUser {
  name: string;
  roleLabel: string;
  scopeLabel: string | null;
}

/** Brand resolved on the server (account setting); white-label brands are text only. */
export interface ShellBrand {
  key: string;
  name: string;
  tagline: string;
  logo: boolean;
  /** Organization logo (public URL). When set it is shown whole on a light box and the name is only its alt text. */
  logoUrl?: string | null;
}

/** Organization logo on a light rounded box (logos are designed for light backgrounds). */
function OrgLogo({ src, alt, size }: { src: string; alt: string; size: "sidebar" | "header" }) {
  return (
    <div
      className={cn("inline-flex max-w-full items-center bg-white", size === "sidebar" ? "rounded-xl px-3 py-2" : "rounded-lg px-2 py-1")}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- remote public logo; next/image would need remotePatterns */}
      <img src={src} alt={alt} className={cn("block w-auto max-w-full object-contain", size === "sidebar" ? "h-10" : "h-7")} />
    </div>
  );
}

function Brand({ brand }: { brand: ShellBrand }) {
  if (brand.logoUrl) {
    return (
      <div className="px-2" data-brand={brand.key} data-brand-logo>
        <OrgLogo src={brand.logoUrl} alt={brand.name} size="sidebar" />
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2.5 px-2" data-brand={brand.key}>
      {brand.logo && (
        <div className="bg-sidebar-primary text-sidebar-primary-foreground grid size-9 place-items-center rounded-xl">
          <Dna className="size-5" />
        </div>
      )}
      <div className="leading-tight">
        <div className="font-display text-sidebar-accent-foreground text-[15px] font-semibold" data-brand-name>
          {brand.name}
        </div>
        <div className="text-sidebar-foreground/70 text-[11px]">{brand.tagline}</div>
      </div>
    </div>
  );
}

function SidebarContent({
  brand,
  sections,
  user,
  scopeSwitcher,
  logout,
  onNav,
}: {
  brand: ShellBrand;
  sections: NavSection[];
  user: ShellUser;
  scopeSwitcher?: ReactNode;
  logout: ReactNode;
  onNav?: () => void;
}) {
  const path = usePathname();
  const isActive = (i: NavItem) => (i.exact ? path === i.href : path === i.href || path.startsWith(`${i.href}/`));
  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-4">
      <Brand brand={brand} />
      {scopeSwitcher}
      <nav className="flex flex-col gap-4" aria-label="Navegación principal">
        {sections.map((section, si) => (
          <div key={si} className="flex flex-col gap-1">
            {section.title && (
              <div className="text-sidebar-foreground/60 px-3 pb-1 text-[10px] font-semibold tracking-wider uppercase">
                {section.title}
              </div>
            )}
            {section.items.map((item) => {
              const Icon = ICONS[item.icon];
              const active = isActive(item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNav}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition",
                    active
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                  )}
                >
                  <Icon className={cn("size-4", active && "text-sidebar-primary")} />
                  <span className="flex-1">{item.label}</span>
                  {item.preview && (
                    <span className="text-sidebar-foreground/60 rounded border border-current px-1 text-[9px] font-semibold tracking-wide uppercase">
                      En desarrollo
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="mt-auto space-y-3">
        <div className="border-sidebar-border text-sidebar-foreground rounded-xl border p-3 text-xs">
          <div className="text-sidebar-accent-foreground font-semibold">{user.name}</div>
          <div>
            {user.roleLabel}
            {user.scopeLabel ? ` · ${user.scopeLabel}` : ""}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 px-1">
          <Link
            href="/account/password"
            onClick={onNav}
            className="text-sidebar-foreground/70 hover:text-sidebar-accent-foreground flex items-center gap-1.5 text-xs"
          >
            <KeyRound className="size-3.5" /> Contraseña
          </Link>
          {logout}
        </div>
      </div>
    </div>
  );
}

export function AppShell({
  brand,
  sections,
  user,
  scopeSwitcher,
  logoutAction,
  children,
}: {
  brand: ShellBrand;
  sections: NavSection[];
  user: ShellUser;
  scopeSwitcher?: ReactNode;
  logoutAction: () => Promise<void>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const logout = (
    <form action={logoutAction}>
      <button
        type="submit"
        className="text-sidebar-foreground/70 hover:text-sidebar-accent-foreground flex cursor-pointer items-center gap-1.5 text-xs"
      >
        <LogOut className="size-3.5" /> Salir
      </button>
    </form>
  );
  const content = (onNav?: () => void) => (
    <SidebarContent brand={brand} sections={sections} user={user} scopeSwitcher={scopeSwitcher} logout={logout} onNav={onNav} />
  );
  return (
    <div className="bg-background min-h-screen w-full">
      <aside className="bg-sidebar fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">{content()}</aside>
      <div className="bg-sidebar sticky top-0 z-30 flex items-center justify-between border-b px-4 py-3 lg:hidden">
        {brand.logoUrl ? (
          <div className="flex min-w-0 items-center" data-brand-mobile={brand.key} data-brand-logo>
            <OrgLogo src={brand.logoUrl} alt={brand.name} size="header" />
          </div>
        ) : (
          <div className="text-sidebar-accent-foreground flex items-center gap-2" data-brand-mobile={brand.key}>
            {brand.logo && <Dna className="text-sidebar-primary size-5" />}
            <span className="font-display font-semibold">{brand.name}</span>
          </div>
        )}
        <button aria-label="Abrir menú" onClick={() => setOpen(true)} className="text-sidebar-accent-foreground cursor-pointer">
          <Menu />
        </button>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="bg-foreground/40 absolute inset-0" onClick={() => setOpen(false)} />
          <div className="bg-sidebar animate-in slide-in-from-left absolute inset-y-0 left-0 w-72">
            <button
              aria-label="Cerrar menú"
              onClick={() => setOpen(false)}
              className="text-sidebar-foreground absolute top-4 right-3 cursor-pointer"
            >
              <X className="size-5" />
            </button>
            {content(() => setOpen(false))}
          </div>
        </div>
      )}
      <main className="lg:pl-64">{children}</main>
    </div>
  );
}
