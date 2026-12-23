import { invariant } from "../lib/invariant";

export type Outcome = {
  readonly state: "added" | "there" | "refused" | "lost";
  readonly words: string;
  readonly id?: string;
};

export type Send = (
  file: File,
  progress: (share: number) => void,
  signal: AbortSignal,
) => Promise<Outcome>;

export type Upload = {
  readonly key: number;
  readonly name: string;
  readonly state: "waiting" | "sending" | "working" | "cancelled" | Outcome["state"];
  readonly share: number;
  readonly words: string;
  readonly id?: string;
};

export type Uploads = { readonly uploads: readonly Upload[]; readonly said: string };

export const LOST_UPLOAD =
  "The connection was lost. This picture may not have arrived. Add it again.";
const UNREADABLE = "The dashboard gave an answer that could not be read. Add the picture again.";
const REFUSED = "The dashboard refused this. Open it again from its start link.";

export const NO_UPLOADS: Uploads = { uploads: [], said: "" };

const TO_DO = ["waiting", "sending", "working"];

export const uploadsRunning = (uploads: readonly { state: string }[]): boolean =>
  uploads.some((each) => TO_DO.includes(each.state));

/** What one answer of the upload address means to the owner. */
export function outcomeOf(status: number, body: unknown): Outcome {
  const answer = (typeof body === "object" && body !== null ? body : {}) as {
    status?: unknown;
    id?: unknown;
    value?: { id?: unknown; duplicate?: unknown; note?: unknown };
    problems?: { reason?: unknown }[];
  };
  const { id, duplicate, note } = answer.value ?? {};
  if (answer.status === "saved" && typeof id === "string") {
    return duplicate === true
      ? { state: "there", words: String(note), id }
      : { state: "added", words: "Added.", id };
  }
  const reason = answer.problems?.[0]?.reason;
  if (answer.status === "invalid" && typeof reason === "string") {
    return { state: "refused", words: reason };
  }
  if (answer.status === "unexpected") {
    const words = `Something went wrong and this picture was not added. Reference: ${answer.id}`;
    return { state: "lost", words };
  }
  return { state: "lost", words: status === 403 ? REFUSED : UNREADABLE };
}

/** Sends the raw bytes of one file. `XMLHttpRequest` is what reports how much has left. */
export function sendPicture(url: string): Send {
  return (file, progress, signal) =>
    new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", url);
      request.setRequestHeader("content-type", "application/octet-stream");
      request.setRequestHeader("x-picture-name", encodeURIComponent(file.name.toWellFormed()));
      request.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) progress(event.loaded / event.total);
      };
      request.upload.onload = () => progress(1);
      request.onload = () => {
        let body: unknown = null;
        try {
          body = JSON.parse(request.responseText);
        } catch {}
        resolve(outcomeOf(request.status, body));
      };
      request.onerror = () => resolve({ state: "lost", words: LOST_UPLOAD });
      request.onabort = () => reject(signal.reason);
      signal.addEventListener("abort", () => request.abort());
      request.send(file);
    });
}

/**
 * Files waiting to be added, sent one after another because the dashboard holds every waiting
 * body in memory. `settled` runs after each file that was sent, however it ended.
 */
export function createUploadQueue(send: Send, settled: () => void) {
  let state = NO_UPLOADS;
  let keys = 0;
  let running = false;
  const files = new Map<number, File>();
  let stopSending: { key: number; abort: () => void } | null = null;
  const listeners = new Set<() => void>();

  const publish = (next: Uploads) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const change = (key: number, patch: Partial<Upload>, said = state.said) =>
    publish({
      said,
      uploads: state.uploads.map((each) => (each.key === key ? { ...each, ...patch } : each)),
    });
  const find = (key: number) => state.uploads.find((each) => each.key === key);

  async function sendOne(key: number, file: File) {
    const stop = new AbortController();
    stopSending = { key, abort: () => stop.abort() };
    change(key, { state: "sending" });
    const progress = (share: number) => {
      invariant(share >= 0 && share <= 1, "an upload's progress is a share of the file");
      if (find(key)?.state === "sending") {
        change(key, { share, state: share === 1 ? "working" : "sending" });
      }
    };
    const outcome = await send(file, progress, stop.signal).catch(
      (): Outcome => ({ state: "lost", words: LOST_UPLOAD }),
    );
    if (stop.signal.aborted) return;
    change(key, outcome, `${file.name}: ${outcome.words}`);
  }

  async function run() {
    if (running) return;
    running = true;
    for (;;) {
      const next = state.uploads.find((each) => each.state === "waiting");
      const file = next && files.get(next.key);
      if (!next || !file) break;
      await sendOne(next.key, file);
      files.delete(next.key);
      settled();
    }
    running = false;
  }

  function cancel(key: number) {
    const upload = find(key);
    invariant(upload, "the file to cancel is not in the list");
    if (upload.state !== "waiting" && upload.state !== "sending") return;
    change(key, { state: "cancelled", words: "Cancelled." }, `${upload.name}: Cancelled.`);
    if (stopSending?.key === key) stopSending.abort();
  }

  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    add: (chosen: readonly File[]) => {
      const added = chosen.map((file): Upload => {
        keys += 1;
        files.set(keys, file);
        return { key: keys, name: file.name, state: "waiting", share: 0, words: "Waiting." };
      });
      publish({ ...state, uploads: [...state.uploads, ...added] });
      void run();
      return added.map((upload) => upload.key);
    },
    cancel,
    dismiss: () =>
      publish({ said: "", uploads: state.uploads.filter((each) => TO_DO.includes(each.state)) }),
    stop: () => {
      for (const { key, state: at } of [...state.uploads].reverse()) {
        if (at === "waiting" || at === "sending") cancel(key);
      }
    },
  };
}

export type UploadQueue = ReturnType<typeof createUploadQueue>;
