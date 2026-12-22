// Remembered data: every query's last result is kept on the device, so reopening Fork shows last
// time's data at once and swaps in live data when it arrives (speed plan step 5). Zero's own cache
// starts empty on every open and can't be pre-filled, so this wraps its query hook.
// Keyed by user; cleared on sign-out, when a different person signs in, or when the family changes.
import { useAuth } from "@spacefast/zero/client";
import { useEffect } from "preact/hooks";

const PREFIX = "fork:q:";
const USER = "fork:user";
const FAMILY = "fork:family";
const mem = new Map<string, unknown>();

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function read(k: string): unknown {
  if (mem.has(k)) return mem.get(k);
  let v: unknown;
  try {
    const s = store()?.getItem(k);
    v = s ? JSON.parse(s) : undefined;
  } catch {
    v = undefined;
  }
  mem.set(k, v);
  return v;
}

function write(k: string, v: unknown) {
  mem.set(k, v);
  try {
    store()?.setItem(k, JSON.stringify(v));
  } catch {
    // Full or blocked storage: this open still works, the next one just starts from nothing.
  }
}

const keyOf = (user: string, name: string, args: unknown[]) => `${PREFIX}${user}:${name}:${JSON.stringify(args)}`;

/** The person whose data is remembered on this device, if any. */
export function rememberedUser(): string | null {
  return store()?.getItem(USER) ?? null;
}

/** Forget everything remembered (sign-out, a different person, a family switch). */
export function forgetRemembered() {
  mem.clear();
  const s = store();
  if (!s) return;
  for (const k of Object.keys(s)) if (k.startsWith(PREFIX) || k === USER || k === FAMILY) s.removeItem(k);
}

/** Call once sign-in is known: anything remembered for someone else (or for nobody) is dropped. */
export function settleUser(userId: string | null) {
  const s = store();
  if (!s) return;
  if (!userId) return forgetRemembered();
  if (s.getItem(USER) === userId) return;
  const mine = `${PREFIX}${userId}:`;
  for (const k of [...mem.keys()]) if (!k.startsWith(mine)) mem.delete(k);
  for (const k of Object.keys(s)) if ((k.startsWith(PREFIX) && !k.startsWith(mine)) || k === FAMILY) s.removeItem(k);
  s.setItem(USER, userId);
}

/** Call when live "me" arrives: a different family than last time drops what was remembered for the old one. */
export function settleFamily(familyId: string | null, me: unknown) {
  const s = store();
  const user = rememberedUser();
  if (!s || !user) return;
  const was = s.getItem(FAMILY);
  if (was !== null && was !== (familyId ?? "")) {
    mem.clear();
    for (const k of Object.keys(s)) if (k.startsWith(PREFIX)) s.removeItem(k);
    write(keyOf(user, "me", []), me);
  }
  s.setItem(FAMILY, familyId ?? "");
}

/** Is there remembered data to open on, before sign-in has even answered? */
export function hasRemembered(): boolean {
  const user = rememberedUser();
  if (!user) return false;
  const me = read(keyOf(user, "me", [])) as { family?: unknown } | undefined;
  return !!me?.family;
}

/** Wraps a query hook so it returns the remembered result until live data arrives. */
export function remembering<F extends (name: any, ...args: any[]) => any>(useQuery: F): F {
  return ((name: string, ...args: unknown[]) => {
    const auth = useAuth() as { isLoading?: boolean; userId?: string | null };
    const user = auth.isLoading ? rememberedUser() : auth.userId ?? null;
    const live = useQuery(name, ...args);
    const k = user ? keyOf(user, name, args) : null;
    useEffect(() => {
      if (!k || live === undefined) return;
      if (name === "me") {
        // The invite link is a key to the family: never kept on the device.
        const me = live as any;
        const safe = me?.family ? { ...me, family: { ...me.family, inviteCode: "" } } : me;
        settleFamily(me?.family?.id ?? null, safe);
        write(k, safe);
      } else write(k, live);
    }, [k, live]);
    if (live !== undefined) return live;
    return k ? read(k) : undefined;
  }) as F;
}
