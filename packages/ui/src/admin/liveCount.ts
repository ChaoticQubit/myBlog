"use client";

import { useEffect, useSyncExternalStore } from "react";

export const COUNT_QUIET_MS = 250;
const COUNT_TIMEOUT_MS = 10_000;

const settled = new Set<() => void>();

export function onSettled(listener: () => void): () => void {
  settled.add(listener);
  return () => {
    settled.delete(listener);
  };
}

/** Something that was sent has come back or been lost, so the number waiting may have moved. */
export function changeSettled(): void {
  for (const listener of settled) listener();
}

/**
 * Reads the count once things have been quiet for a moment, one read at a time. A read that
 * started before the latest ask is thrown away and made again.
 */
export function countReader({
  read,
  apply,
  setTimer = (run, ms) => setTimeout(run, ms),
  clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}: {
  read: () => Promise<number | null>;
  apply: (count: number | null) => void;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}) {
  let timer: unknown;
  let reading = false;
  let outdated = false;
  const schedule = () => {
    clearTimer(timer);
    timer = setTimer(run, COUNT_QUIET_MS);
  };
  async function run(): Promise<void> {
    reading = true;
    outdated = false;
    const count = await read();
    reading = false;
    if (outdated) schedule();
    else apply(count);
  }
  return {
    ask: () => {
      if (reading) outdated = true;
      else schedule();
    },
  };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The number of changes waiting, or null when the review cannot say. Never zero by mistake. */
export async function readWaiting(
  send: Fetch = (url, init) => fetch(url, init),
): Promise<number | null> {
  try {
    const response = await send("/live/review", {
      cache: "no-store",
      signal: AbortSignal.timeout(COUNT_TIMEOUT_MS),
    });
    const body = (await response.json()) as {
      status?: unknown;
      review?: { token?: unknown; changes?: unknown };
    } | null;
    const review = body?.status === "ok" ? body.review : undefined;
    if (typeof review?.token !== "string" || review.token === "") return null;
    return Array.isArray(review.changes) ? review.changes.length : null;
  } catch {
    return null;
  }
}

let waiting: number | null | undefined;
let outdated = false;
let following = false;
const listeners = new Set<() => void>();

function tellListeners(): void {
  for (const listener of listeners) listener();
}

function publish(count: number | null): void {
  waiting = count;
  outdated = false;
  tellListeners();
}

function subscribe(listener: () => void): () => void {
  if (!following) {
    following = true;
    const reader = countReader({ read: () => readWaiting(), apply: publish });
    onSettled(() => {
      outdated = true;
      tellListeners();
      reader.ask();
    });
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The count the page was drawn with, then whatever has been read since something settled. */
export function useWaiting(drawn: number | null): number | null {
  useEffect(() => publish(drawn), [drawn]);
  return useSyncExternalStore(
    subscribe,
    () => (waiting === undefined ? drawn : waiting),
    () => drawn,
  );
}

/** The count only while it is known to be current. */
export function useKnownWaiting(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => (outdated ? null : (waiting ?? null)),
    () => null,
  );
}
