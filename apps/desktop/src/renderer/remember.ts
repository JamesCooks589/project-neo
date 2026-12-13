/** What was open last, so the app comes back where it was left. */
type Key = 'project' | 'agent' | `environment:${string}` | `workflow:${string}`;

export function recall(key: Key): string | undefined {
  try {
    return localStorage.getItem('neo.' + key) ?? undefined;
  } catch {
    return undefined;
  }
}

export function remember(key: Key, value: string | undefined) {
  try {
    if (value === undefined) localStorage.removeItem('neo.' + key);
    else localStorage.setItem('neo.' + key, value);
  } catch {
    // Forgetting where the user was is harmless.
  }
}
