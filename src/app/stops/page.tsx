import { WorkspacePage } from "@/features/shift-workspace/workspace-page";
import type { WorkspaceSearchParams } from "@/features/shift-workspace/workspace-page";

export default function StopsPage({ searchParams }: { searchParams: WorkspaceSearchParams }) {
  return <WorkspacePage view="journal" searchParams={searchParams} />;
}
