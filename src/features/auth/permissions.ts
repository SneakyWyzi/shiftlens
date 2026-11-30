export const ROLES = ["master", "manager", "admin"] as const;
export type Role = typeof ROLES[number];
export type Permission = "read" | "analyze" | "decide" | "manageUsers" | "controlReplay" | "viewAnalytics" | "viewImports" | "importShifts";

export interface UserIdentity {
  id: string;
  displayName: string;
  role: Role;
}

export const ROLE_LABELS: Record<Role, string> = {
  master: "Мастер", manager: "Руководитель", admin: "Администратор",
};

const grants: Record<Role, readonly Permission[]> = {
  master: ["read", "analyze", "decide", "controlReplay", "viewImports", "importShifts"],
  manager: ["read", "analyze", "viewAnalytics", "viewImports"],
  admin: ["read", "manageUsers"],
};

export function can(role: Role, permission: Permission) {
  return grants[role]?.includes(permission) === true;
}
