// ponytail: in memory, which is enough while one hub serves everyone; a second would need a lock in the
// database.
const running = new Map<string, Promise<unknown>>();
/** Runs `next` once what runs under the same key is over. */
export async function oneAtATime<T>(key: string, next: () => Promise<T>): Promise<T> {
  const mine = (running.get(key) ?? Promise.resolve()).then(next, next);
  running.set(key, mine);
  try {
    return await mine;
  } finally {
    if (running.get(key) === mine) running.delete(key);
  }
}
