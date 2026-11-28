"use client";

import type { ComponentProps } from "react";
import { WorkspaceShell } from "../shift-workspace/workspace-shell";

export function AnalyticsShell(props: Omit<ComponentProps<typeof WorkspaceShell>, "view">) {
  return <WorkspaceShell {...props} view="analytics" />;
}
