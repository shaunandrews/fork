// Instant taps (speed plan step 4): a tap shows on screen at once, as a local overlay on the live data.
// The overlay clears once the server has said yes and the live data agrees with it, so nothing flickers.
// If the server refuses, the tap flips back and the error shows.
// The mutations behind it say what they mean (setVote(id, on), setChecked(key, on), pickMeal(date, id)),
// and taps on the same thing are sent one after another, so the last tap is what the server ends up with.
import { useEffect, useState } from "preact/hooks";

type Entry = { value: unknown; settled: boolean };
const scopes = new Map<string, Map<string, Entry>>();
const chains = new Map<string, Promise<unknown>>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const scope = (s: string) => {
  let m = scopes.get(s);
  if (!m) scopes.set(s, (m = new Map()));
  return m;
};

/** Show `value` for `id` right away, then run the call (after any earlier call for the same id). Throws, after flipping back, if the server refuses. */
export async function tap<T>(s: string, id: string, value: unknown, call: () => Promise<T>): Promise<T> {
  const m = scope(s);
  const e: Entry = { value, settled: false };
  m.set(id, e);
  emit();
  const key = `${s}:${id}`;
  const run = (chains.get(key) ?? Promise.resolve()).catch(() => {}).then(call);
  chains.set(key, run);
  try {
    const r = await run;
    e.settled = true;
    emit();
    // Normally live data agreeing clears it first; after this, live data wins whatever it says.
    setTimeout(() => {
      if (m.get(id) === e) (m.delete(id), emit());
    }, 10_000);
    return r;
  } catch (err) {
    if (m.get(id) === e) (m.delete(id), emit());
    throw err;
  } finally {
    if (chains.get(key) === run) chains.delete(key);
  }
}

/**
 * The taps still to show over `live` (the query the screen shows), by id. `actual(id)` reads what live
 * data says for an id: a tap is dropped once the server confirmed it and live data agrees.
 */
export function useInstant(s: string, live: unknown, actual: (id: string) => unknown): Map<string, unknown> {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    subs.add(f);
    return () => void subs.delete(f);
  }, []);
  const m = scope(s);
  if (live !== undefined) for (const [k, e] of m) if (e.settled && actual(k) === e.value) m.delete(k);
  return new Map([...m].map(([k, e]) => [k, e.value]));
}
