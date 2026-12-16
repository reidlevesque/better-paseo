import type { PaseoApi } from "@getpaseo/client";

/**
 * After task `agentId` is archived: archive its workspace when the task was
 * the only agent it ever held, as Paseo's own "Archive workspace" does. Paseo
 * never archives a workspace when its last agent goes, so a finished task's
 * workspace would otherwise stay in the sidebar. Resolves true when the
 * workspace was archived, false when it was kept, and rejects when the daemon
 * refused the archive.
 *
 * The workspace is kept when:
 * - it is a worktree: archiving one deletes the worktree directory;
 * - it is pinned, a background workspace, or already archiving;
 * - it has a terminal: archiving kills it;
 * - it holds another agent, archived or not. Archiving a workspace archives
 *   its unarchived agents, and restoring one (Unarchive does) brings back
 *   every agent archived in the minute before it, not only the task asked for.
 *
 * The daemon does not list an agent whose provider is no longer registered,
 * so such an agent does not keep the workspace; restoring it brings the agent
 * back. The agents are read last, right before the archive, so one started in
 * the workspace during the other reads keeps it.
 */
export async function archiveEmptiedWorkspace(paseo: PaseoApi, workspaceId: string, agentId: string): Promise<boolean> {
  const handle = paseo.workspaces.ref(workspaceId);
  const workspace = await handle.refresh();
  if (!workspace || workspace.archivingAt || workspace.pinnedAt || workspace.background) return false;
  if (workspace.workspaceKind === "worktree") return false;
  const terminals = await handle.terminals.list();
  if (terminals.entries.some((terminal) => terminal.workspaceId === workspaceId)) return false;
  if (await occupied(paseo, workspaceId, agentId)) return false;
  const result = await handle.archive();
  if (result.error) throw new Error(result.error);
  return true;
}

/** Whether the workspace holds an agent other than the archived task: any other agent, or the task itself unarchived again. */
async function occupied(paseo: PaseoApi, workspaceId: string, agentId: string): Promise<boolean> {
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({
      filter: { includeBackground: true, includeArchived: true },
      sort: [{ key: "created_at", direction: "asc" }],
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    if (page.entries.some(({ agent }) => agent.workspaceId === workspaceId && (agent.id !== agentId || !agent.archivedAt))) return true;
    if (page.pageInfo.hasMore && !page.pageInfo.nextCursor) throw new Error("Agent list returned an incomplete page.");
    cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
  } while (cursor);
  return false;
}
