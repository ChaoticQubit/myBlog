import { MAX_SOURCE_CHARS } from "@myblog/content/frontmatter";
import { type PinClientOptions, resolveRef, verifyPin } from "@myblog/content/resolve";
import { snapshotShelf } from "@myblog/ui/lib/shelf";
import {
  appendPin,
  appendShelfSnapshot,
  assembleSource,
  ConflictError,
  clearBuffer,
  contentRoot,
  type EditorFields,
  EssayInputError,
  isBase,
  isNewKey,
  isPlace,
  isSlug,
  type Notice,
  saveEssay,
  writeBuffer,
} from "../../../lib/essays.ts";
import { listPublicMedia } from "../../../lib/shelf.ts";
import {
  checkDisplayedTarget,
  connectResolved,
  currentTarget,
  resolveTarget,
} from "../../../lib/target.ts";

export const dynamic = "force-dynamic";

const FIELD_NAMES = [
  "title",
  "slug",
  "summary",
  "tags",
  "status",
  "date",
  "extra",
  "body",
] as const;

function refuse(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain" } });
}

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location } });
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

function readFields(form: FormData): EditorFields | null {
  const fields = Object.fromEntries(FIELD_NAMES.map((name) => [name, text(form, name)]));
  const total = Object.values(fields).reduce((sum, value) => sum + value.length, 0);
  return total > MAX_SOURCE_CHARS ? null : (fields as EditorFields);
}

function resolverOptions(): PinClientOptions {
  const baseUrl = process.env.PIN_API_BASE_URL;
  return baseUrl ? { baseUrl } : {};
}

function lineRange(form: FormData): { start: number; end: number } | undefined | "bad" {
  const start = text(form, "pin_start").trim();
  const end = text(form, "pin_end").trim();
  if (start === "" && end === "") return undefined;
  if (!/^[0-9]{1,7}$/.test(start) || !/^[0-9]{1,7}$/.test(end)) return "bad";
  return { start: Number(start), end: Number(end) };
}

/**
 * Checks the pin the owner typed against the resolver and, only when it verifies,
 * adds it to the extra front matter. The outcome comes back as a notice either way.
 */
async function insertPin(
  form: FormData,
  fields: EditorFields,
): Promise<{ fields: EditorFields; notice: Notice }> {
  const lines = lineRange(form);
  if (lines === "bad") {
    return {
      fields,
      notice: { kind: "error", text: "Lines must be whole numbers, both or neither." },
    };
  }
  const owner = text(form, "pin_owner").trim();
  const repo = text(form, "pin_repo").trim();
  const options = resolverOptions();
  const ref = await resolveRef(owner, repo, text(form, "pin_ref").trim(), options);
  if (ref.status !== "resolved") {
    return { fields, notice: { kind: "error", text: `Pin not added: ${ref.reason}` } };
  }
  const outcome = await verifyPin(
    {
      id: text(form, "pin_id").trim(),
      owner,
      repo,
      commit: ref.sha,
      path: text(form, "pin_path").trim(),
      label: text(form, "pin_label").trim(),
      primary: form.get("pin_primary") === "1",
      ...(lines === undefined ? {} : { lines }),
    },
    options,
  );
  if (outcome.status !== "verified") {
    return { fields, notice: { kind: "error", text: `Pin not added: ${outcome.reason}` } };
  }
  try {
    const next = { ...fields, extra: appendPin(fields.extra, outcome.pin) };
    assembleSource(next);
    return {
      fields: next,
      notice: { kind: "ok", text: `Pin verified at ${outcome.commit.slice(0, 7)} and inserted.` },
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "invalid pin";
    return { fields, notice: { kind: "error", text: `Pin not added: ${reason}` } };
  }
}

/** Copies the public shelf "At the moment" into the essay's session, by value. */
async function snapshotIntoEssay(
  fields: EditorFields,
): Promise<{ fields: EditorFields; notice: Notice }> {
  try {
    const entries = await listPublicMedia(connectResolved(resolveTarget()));
    const next = { ...fields, extra: appendShelfSnapshot(fields.extra, snapshotShelf(entries)) };
    assembleSource(next);
    return { fields: next, notice: { kind: "ok", text: "Shelf snapshot stored in the session." } };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    return { fields, notice: { kind: "error", text: `Shelf not snapshotted: ${reason}` } };
  }
}

/**
 * Handles every editor button. The proxy has already checked Host and Origin; the form must
 * carry the displayed target. Save writes a file; preview and pin only update the buffer.
 */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const current = currentTarget();
  const check = checkDisplayedTarget(form.get("displayedTarget"), current);
  if (check === "invalid" || current === "invalid") return refuse(400, "missing displayed target");
  if (check === "stale") return refuse(409, "the target changed since this page was shown");
  const key = form.get("key");
  const base = form.get("base");
  const place = form.get("place");
  const fields = readFields(form);
  if (!isSlug(key)) return refuse(400, "unknown essay");
  if (!isBase(base)) return refuse(400, "bad base");
  if (!isPlace(place)) return refuse(400, "unknown place");
  if (isNewKey(key) && place !== "drafts") return refuse(400, "a new essay starts in drafts");
  if (fields === null) return refuse(400, "the essay is too large");
  if (!isNewKey(key) && fields.slug !== key) {
    return refuse(400, "the slug of a saved essay cannot change");
  }
  const root = contentRoot();
  const intent = form.get("intent");
  if (intent === "save") {
    try {
      const saved = saveEssay(root, place, fields, base);
      clearBuffer(root, place, key);
      return redirect(`/writing/${saved.slug}?place=${place}`);
    } catch (error) {
      if (error instanceof ConflictError) {
        const kept = `${error.message}. Your edits are kept: reload this page and compare.`;
        writeBuffer(root, key, { place, fields, base, notice: { kind: "error", text: kept } });
        return refuse(409, `${kept} Open /writing/${key}?preview=1&place=${place}`);
      }
      if (error instanceof EssayInputError) {
        writeBuffer(root, key, {
          place,
          fields,
          base,
          notice: { kind: "error", text: error.message },
        });
        return redirect(`/writing/${key}?preview=1&place=${place}`);
      }
      throw error;
    }
  }
  if (intent === "preview") {
    writeBuffer(root, key, { place, fields, base });
    return redirect(`/writing/${key}?preview=1&place=${place}`);
  }
  if (intent === "pin") {
    const result = await insertPin(form, fields);
    writeBuffer(root, key, { place, fields: result.fields, base, notice: result.notice });
    return redirect(`/writing/${key}?preview=1&place=${place}`);
  }
  if (intent === "shelf") {
    const result = await snapshotIntoEssay(fields);
    writeBuffer(root, key, { place, fields: result.fields, base, notice: result.notice });
    return redirect(`/writing/${key}?preview=1&place=${place}`);
  }
  return refuse(400, "unknown action");
}
