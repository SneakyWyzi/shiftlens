import { Activity, ChartNoAxesCombined, ChevronRight, FileUp, LayoutDashboard, ListChecks, Radio } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { UserIdentity } from "../auth/permissions";
import { can } from "../auth/permissions";
import { SidebarAccount } from "../auth/sidebar-account";

const navigation = [
  { id: "overview", path: "/", label: "Обзор смены", icon: LayoutDashboard },
  { id: "journal", path: "/stops", label: "Журнал остановок", icon: ListChecks },
  { id: "monitoring", path: "/monitoring", label: "Мониторинг", icon: Radio },
  { id: "analytics", path: "/analytics", label: "Аналитика", icon: ChartNoAxesCombined },
  { id: "imports", path: "/imports", label: "Импорт смен", icon: FileUp },
] as const;

export type WorkspaceView = typeof navigation[number]["id"];

export function withContext(path: string, values: Record<string, string>) {
  const query = new URLSearchParams(Object.entries(values).filter(([, value]) => Boolean(value)));
  return query.size ? `${path}?${query}` : path;
}

export function WorkspaceShell({ user, view, context = {}, currentQuery = context, toolbar, children }: {
  user: Pick<UserIdentity, "displayName" | "role">;
  view: WorkspaceView;
  context?: Record<string, string>;
  currentQuery?: Record<string, string>;
  toolbar?: ReactNode;
  children: ReactNode;
}) {
  const section = navigation.find(({ id }) => id === view)!;
  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">К содержанию</a>
      <aside className="sidebar">
        <Link className="brand" href={withContext("/", context)} prefetch={false} aria-label="ShiftLens, обзор смены">
          <Activity className="brand-icon" size={21} strokeWidth={1.8} />
          <span>ShiftLens</span>
        </Link>
        <nav aria-label="Разделы рабочего пространства" className="sidebar-nav">
          {navigation.filter(({ id }) => (id !== "analytics" || can(user.role, "viewAnalytics")) && (id !== "imports" || can(user.role, "viewImports"))).map(({ id, path, label, icon: Icon }) => (
            <Link key={id} href={withContext(path, id === view ? currentQuery : id === "monitoring" || id === "imports" ? {} : id === "analytics" ? {
              machine: context.machine ?? "", detail: context.machine && context.shift ? JSON.stringify([context.machine, context.shift]) : "",
            } : context)}
              prefetch={false} title={label} aria-current={view === id ? "page" : undefined}>
              <Icon size={17} /><span>{label}</span>
            </Link>
          ))}
        </nav>
        <SidebarAccount user={user} />
      </aside>
      <div className="app-content">
        <header className="topbar">
          <div className="breadcrumbs"><span>Производство</span><ChevronRight size={13} aria-hidden="true" /><strong>{section.label}</strong></div>
          {toolbar}
        </header>
        <main id="main-content" className="workspace" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
