// What the person's agent remembers about them (Settings → Memory, ORY-399).
// Every route maps 404 not_configured → NotAvailable via hub().
import { isCode } from "./auth.ts";
import { hub } from "./hub.ts";

export type MemoryItem = {
  id: string;
  content: string;
  createdAt: string;
};

/** What the hub lists: up to 200, and whether there are more. */
export type Memories = { memories: readonly MemoryItem[]; more?: boolean };

/** The person's saved memories, newest first. Throws NotAvailable when memory is unconfigured. */
export const listMemories = () => hub<Memories>("GET", "memories");

/** Saves a new memory (used by Settings Undo after deleting one). */
export async function saveMemory(content: string): Promise<MemoryItem> {
  const { memory } = await hub<{ ok: true; memory: MemoryItem }>("POST", "memories", { content });
  return memory;
}

/** Updates one memory's text in place. */
export async function updateMemory(id: string, content: string): Promise<MemoryItem> {
  const { memory } = await hub<{ ok: true; memory: MemoryItem }>(
    "PATCH",
    `memories/${encodeURIComponent(id)}`,
    { content },
  );
  return memory;
}

/** Deletes one memory; 404 memory_not_found means it is already gone. */
export async function deleteMemory(id: string): Promise<void> {
  try {
    await hub<{ ok: true }>("DELETE", `memories/${encodeURIComponent(id)}`);
  } catch (error) {
    if (isCode(error, "memory_not_found")) return;
    throw error;
  }
}

/** Deletes every saved memory for the signed-in person. */
export async function clearMemories(): Promise<number> {
  const { deleted } = await hub<{ ok: true; deleted: number }>("DELETE", "memories");
  return deleted;
}
