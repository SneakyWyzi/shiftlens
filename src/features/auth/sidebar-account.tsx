"use client";

import { LogOut } from "lucide-react";
import { useRef, useState } from "react";
import { ROLE_LABELS } from "./permissions";
import type { UserIdentity } from "./permissions";

export function SidebarAccount({ user }: { user: Pick<UserIdentity, "displayName" | "role"> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);

  async function logOut() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (response.ok) {
        window.location.replace("/login");
        return;
      }
      setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="sidebar-account">
      <div className="account-identity">
        <strong title={user.displayName}>{user.displayName}</strong>
        <span>{ROLE_LABELS[user.role]}</span>
      </div>
      <button type="button" className="icon-button" onClick={logOut} disabled={busy} aria-label="Выйти" title="Выйти">
        <LogOut size={16} aria-hidden="true" />
      </button>
      {failed && <p role="alert">Не удалось выйти. Повторите попытку.</p>}
    </div>
  );
}
