import { WorkspacePage } from "@/features/shift-workspace/workspace-page";
import type { WorkspaceSearchParams } from "@/features/shift-workspace/workspace-page";

export default function Home({ searchParams }: { searchParams: WorkspaceSearchParams }) {
  return <WorkspacePage view="overview" searchParams={searchParams} />;
}
