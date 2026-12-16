import { describe, expect, it, vi } from "vitest";
import type { PaseoApi } from "@getpaseo/client";
import { archiveEmptiedWorkspace } from "../../client/tasks/actions/archive-workspace";

interface Agent { id: string; workspaceId: string; archivedAt?: string | null }

const WORKSPACE = { id: "ws", workspaceKind: "local_checkout", archivingAt: null, pinnedAt: null, background: false };

const TASK: Agent = { id: "task", workspaceId: "ws", archivedAt: "now" };

/** A host with one workspace, its terminals, and the agents it lists, archived ones included (one page each). */
function host(options: {
  workspace?: Record<string, unknown> | null;
  terminals?: { id: string; workspaceId: string }[];
  pages?: Agent[][];
  archived?: { error: string | null };
} = {}) {
  const calls: string[] = [];
  const pages = options.pages ?? [[TASK]];
  const refresh = vi.fn(async () => { calls.push("refresh"); return options.workspace === undefined ? WORKSPACE : options.workspace; });
  const terminals = vi.fn(async () => { calls.push("terminals"); return { entries: options.terminals ?? [], requestId: "t" }; });
  const archive = vi.fn(async () => { calls.push("archive"); return { requestId: "a", workspaceId: "ws", archivedAt: options.archived?.error ? null : "now", error: options.archived?.error ?? null }; });
  const list = vi.fn(async (request: { page: { cursor?: string } }) => {
    calls.push("agents");
    const index = request.page.cursor ? Number(request.page.cursor) : 0;
    const last = index >= pages.length - 1;
    return { entries: (pages[index] ?? []).map((agent) => ({ agent })), pageInfo: { hasMore: !last, nextCursor: last ? null : String(index + 1) } };
  });
  const ref = vi.fn((_id: string) => ({ refresh, archive, terminals: { list: terminals } }));
  const paseo = { agents: { list }, workspaces: { ref } } as unknown as PaseoApi;
  return { paseo, calls, ref, list, archive };
}

describe("archiving the workspace a task leaves empty", () => {
  it("archives a non-worktree workspace with no terminal and no agent but the archived task, reading the agents last", async () => {
    const empty = host();
    await expect(archiveEmptiedWorkspace(empty.paseo, "ws", "task")).resolves.toBe(true);
    expect(empty.ref).toHaveBeenCalledWith("ws");
    expect(empty.calls).toEqual(["refresh", "terminals", "agents", "archive"]);
    expect(empty.list).toHaveBeenCalledWith(expect.objectContaining({ filter: { includeBackground: true, includeArchived: true } }));
    for (const workspaceKind of ["checkout", "directory"]) {
      const other = host({ workspace: { ...WORKSPACE, workspaceKind } });
      await expect(archiveEmptiedWorkspace(other.paseo, "ws", "task")).resolves.toBe(true);
    }
  });

  it("keeps a worktree: archiving it would delete the worktree directory", async () => {
    const worktree = host({ workspace: { ...WORKSPACE, workspaceKind: "worktree" } });
    await expect(archiveEmptiedWorkspace(worktree.paseo, "ws", "task")).resolves.toBe(false);
    expect(worktree.calls).toEqual(["refresh"]);
  });

  it("keeps a workspace that is gone, archiving, pinned or in the background", async () => {
    for (const workspace of [null, { ...WORKSPACE, archivingAt: "now" }, { ...WORKSPACE, pinnedAt: "now" }, { ...WORKSPACE, background: true }]) {
      const kept = host({ workspace });
      await expect(archiveEmptiedWorkspace(kept.paseo, "ws", "task")).resolves.toBe(false);
      expect(kept.archive).not.toHaveBeenCalled();
    }
  });

  it("keeps a workspace with a terminal of its own", async () => {
    const busy = host({ terminals: [{ id: "t1", workspaceId: "ws" }] });
    await expect(archiveEmptiedWorkspace(busy.paseo, "ws", "task")).resolves.toBe(false);
    expect(busy.archive).not.toHaveBeenCalled();
    // A terminal of another workspace in the same directory does not count.
    const shared = host({ terminals: [{ id: "t1", workspaceId: "sibling" }] });
    await expect(archiveEmptiedWorkspace(shared.paseo, "ws", "task")).resolves.toBe(true);
  });

  it("keeps a workspace that holds another agent, archived or not, on any page", async () => {
    for (const sibling of [{ id: "sibling", workspaceId: "ws" }, { id: "sibling", workspaceId: "ws", archivedAt: "last week" }]) {
      const occupied = host({ pages: [[TASK, { id: "elsewhere", workspaceId: "other" }], [sibling]] });
      await expect(archiveEmptiedWorkspace(occupied.paseo, "ws", "task")).resolves.toBe(false);
      expect(occupied.list).toHaveBeenCalledTimes(2);
      expect(occupied.archive).not.toHaveBeenCalled();
    }
    // Agents of other workspaces do not hold it.
    const alone = host({ pages: [[TASK], [{ id: "elsewhere", workspaceId: "other" }]] });
    await expect(archiveEmptiedWorkspace(alone.paseo, "ws", "task")).resolves.toBe(true);
  });

  it("keeps the workspace of a task unarchived again since the press", async () => {
    const back = host({ pages: [[{ ...TASK, archivedAt: null }]] });
    await expect(archiveEmptiedWorkspace(back.paseo, "ws", "task")).resolves.toBe(false);
    expect(back.archive).not.toHaveBeenCalled();
  });

  it("rejects with the daemon's error when the archive is refused", async () => {
    const refused = host({ archived: { error: "workspace is busy" } });
    await expect(archiveEmptiedWorkspace(refused.paseo, "ws", "task")).rejects.toThrow("workspace is busy");
  });

  it("archives nothing when the agent list is incomplete", async () => {
    const broken = host();
    broken.list.mockResolvedValueOnce({ entries: [], pageInfo: { hasMore: true, nextCursor: null } });
    await expect(archiveEmptiedWorkspace(broken.paseo, "ws", "task")).rejects.toThrow("incomplete page");
    expect(broken.archive).not.toHaveBeenCalled();
  });
});
