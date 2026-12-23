"use client";

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import {
  ACCEPTED,
  AddButton,
  countLine,
  DropCover,
  FILTERS,
  filtered,
  type LibraryPicture,
  NONE_LEFT,
  type PictureFilter,
  PictureGrid,
  smallest,
  UploadList,
  useFileDrop,
  useLibrary,
  useUploads,
} from "./PictureLibrary";
import { Button, Drawer, Empty, PageHead, Segmented, Sheet, TextArea, TextField } from "./parts";
import { DrawerSave } from "./SaveState";
import { pageSaves, type SaveKind } from "./saveStore";
import { postSave, useSave } from "./useSave";

export type PictureFields = { name: string; alt: string; caption: string };
type Draft = PictureFields & { op: "edit"; id: string };

const PLACE = { body: "in the text", "social image": "as its social image" } as const;

const placeWords = ({ kind, title, place }: LibraryPicture["uses"][number]) =>
  `${kind.charAt(0).toUpperCase()}${kind.slice(1)} “${title}”, ${PLACE[place]}`;

export function removalWords(
  picture: LibraryPicture,
): { question: string; refused?: never } | { refused: string; question?: never } {
  if (picture.uses.length > 0) {
    const places = picture.uses.map(placeWords).join("; ");
    return { refused: `Still used, so it is not removed. Take it out of these first: ${places}.` };
  }
  const seen = picture.live
    ? "Only the live site shows it now. It leaves the site at the next Make it live."
    : "The site does not show it.";
  return { question: `Remove this picture? ${seen}` };
}

const newId = (): string => crypto.getRandomValues(new Uint32Array(4)).join("-");

/**
 * The fields of one picture, saving by themselves. With `onUse` it is the picker's step before a
 * picture is used: the description comes first and there is nothing to remove.
 */
export function PictureForm({
  picture,
  saveUrl,
  closer,
  onSaved,
  onRemoved,
  onClose,
  onUse,
}: {
  picture: LibraryPicture;
  saveUrl: string;
  closer: RefObject<() => void>;
  onSaved: (id: string, fields: PictureFields & { version: string }) => void;
  onRemoved: (id: string, note: string) => void;
  onClose: () => void;
  onUse?: (fields: PictureFields) => void;
}) {
  const [initial] = useState<Draft>(() => ({
    op: "edit",
    id: picture.id,
    name: picture.name,
    alt: picture.alt,
    caption: picture.caption ?? "",
  }));
  const saving = useSave<Draft, { id: string }>({
    url: saveUrl,
    value: initial,
    version: picture.version,
  });
  const { value, version, status, problems, edit } = saving;
  const [leaving, setLeaving] = useState<{ then: () => void } | null>(null);
  const [removal, setRemoval] = useState<"no" | "asked" | "going">("no");
  const [refused, setRefused] = useState("");
  const keep = useRef<HTMLButtonElement>(null);
  const description = useRef<HTMLTextAreaElement>(null);
  const picking = onUse !== undefined;

  const leave = (then: () => void) => {
    if (status === "saved") return then();
    setLeaving({ then });
    saving.save();
  };
  closer.current = () => leave(onClose);
  useEffect(() => {
    if (!leaving) return;
    if (status === "saved") leaving.then();
    if (status === "saved" || status === "failed" || status === "conflict") setLeaving(null);
  }, [leaving, status]);

  const told = useRef(picture.version);
  useEffect(() => {
    if (version === null || version === told.current) return;
    told.current = version;
    const { name, alt, caption } = value;
    onSaved(value.id, { name, alt, caption, version });
  }, [version, value, onSaved]);

  useEffect(() => {
    if (removal === "asked") keep.current?.focus();
  }, [removal]);
  useEffect(() => {
    if (picking) description.current?.focus();
  }, [picking]);

  async function remove() {
    setRemoval("going");
    setRefused("");
    const key = `picture-remove-${picture.id}`;
    const tell = (kind: SaveKind) => pageSaves.report(key, kind, { quiet: true });
    tell("saving");
    const reply = await postSave<object, { note: string }>(saveUrl)({
      save: newId(),
      version,
      value: { op: "remove", id: picture.id },
    });
    if (reply.kind === "answer" && reply.answer.status === "saved") {
      saving.forget();
      pageSaves.forget(key);
      return onRemoved(picture.id, reply.answer.value.note);
    }
    pageSaves.forget(key);
    setRemoval("asked");
    if (reply.kind === "lost") return setRefused(reply.message);
    const { answer } = reply;
    setRefused(
      answer.status === "invalid"
        ? answer.problems.map((problem) => problem.reason).join(" ")
        : answer.status === "conflict"
          ? "This was changed somewhere else. Reload the page and try again."
          : answer.status === "not_found"
            ? "This no longer exists. Reload the page."
            : "That did not work. Reload the page and try again.",
    );
  }

  const field = (name: keyof PictureFields) => ({
    value: value[name],
    onChange: (event: { target: { value: string } }) =>
      edit({ ...value, [name]: event.target.value }),
    problem: problems.get(name),
  });
  const describe = (
    <TextArea
      label="Description"
      hint="For people who cannot see the picture. Say what it shows, in a sentence."
      rows={3}
      placeholder="A red bicycle against a brick wall"
      ref={description}
      {...field("alt")}
    />
  );
  const { src, width, height } = smallest(picture);
  const words = removalWords(picture);

  return (
    <>
      <div className="adm-images-preview">
        <img src={src} width={width} height={height} alt="" />
      </div>
      <div className="adm-shelf-fields adm-images-form">
        {picking ? (
          describe
        ) : (
          <TextField label="Name" placeholder="A short name" required {...field("name")} />
        )}
        {picking ? null : describe}
        <TextField
          label="Caption"
          placeholder="Words shown with the picture"
          hint="Optional."
          {...field("caption")}
        />
      </div>
      {picking ? null : (
        <dl className="adm-images-facts">
          <dt>Size</dt>
          <dd>
            {picture.width} × {picture.height} pixels
          </dd>
          <dt>Where it is used</dt>
          {picture.uses.map((use) => (
            <dd key={placeWords(use)}>{placeWords(use)}</dd>
          ))}
          {picture.uses.length === 0 ? <dd>Nowhere yet.</dd> : null}
          {picture.live ? <dd>The live site shows it.</dd> : null}
        </dl>
      )}
      <div className="adm-shelf-end">
        <DrawerSave saving={saving} open explained={refused !== ""} />
        {status === "failed" && [...problems.keys()].some((path) => path !== "") ? (
          <div>
            <Button onClick={saving.reload}>Discard mine and reload</Button>
          </div>
        ) : null}
        {refused ? (
          <p className="adm-shelf-problem" role="alert">
            {refused}
          </p>
        ) : null}
        <footer>
          {onUse ? (
            <>
              <Button
                kind="primary"
                onClick={() =>
                  leave(() => onUse({ name: value.name, alt: value.alt, caption: value.caption }))
                }
              >
                Use this picture
              </Button>
              <Button kind="ghost" onClick={() => closer.current()}>
                Back to the pictures
              </Button>
            </>
          ) : removal === "no" ? (
            <>
              <Button kind="primary" onClick={() => closer.current()}>
                Done
              </Button>
              <Button kind="ghost" onClick={() => setRemoval("asked")}>
                Remove
              </Button>
            </>
          ) : (
            <fieldset className="adm-shelf-remove" aria-label="Remove this picture">
              <p role={words.refused ? "alert" : undefined}>{words.refused ?? words.question}</p>
              {words.question ? (
                <Button
                  kind="primary"
                  disabled={removal === "going" || status === "saving"}
                  onClick={remove}
                >
                  Yes, remove it
                </Button>
              ) : null}
              <button
                type="button"
                className="adm-btn"
                data-kind="ghost"
                ref={keep}
                onClick={() => setRemoval("no")}
              >
                Keep it
              </button>
            </fieldset>
          )}
        </footer>
      </div>
    </>
  );
}

export function ImagesScreen({
  pictures: initial,
  listUrl,
  uploadUrl,
  saveUrl,
}: {
  pictures: readonly LibraryPicture[];
  listUrl: string;
  uploadUrl: string;
  saveUrl: string;
}) {
  const library = useLibrary(initial, listUrl);
  const uploads = useUploads(uploadUrl, library.reload);
  const [filter, setFilter] = useState<PictureFilter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const closer = useRef<() => void>(() => {});
  const head = useRef<HTMLDivElement>(null);
  const dragging = useFileDrop({ on: true, accept: openId === null, onFiles: uploads.add });

  useEffect(() => {
    pageSaves.report("images", "saved");
    return () => pageSaves.forget("images");
  }, []);

  const pictures = library.pictures ?? [];
  const shown = filtered(pictures, filter);
  const open = pictures.find((each) => each.id === openId);

  const show = (id: string) => {
    setSaid("");
    setOpenId(id);
  };
  const close = useCallback(() => setOpenId(null), []);
  const { drop, patch } = library;
  const saved = useCallback(
    (id: string, fields: PictureFields & { version: string }) =>
      patch(id, { ...fields, caption: fields.caption || null }),
    [patch],
  );
  const removed = (id: string, note: string) => {
    setOpenId(null);
    drop(id);
    setSaid(note);
    setTimeout(() => head.current?.querySelector("button")?.focus());
  };

  return (
    <>
      <div className="adm-images-head" ref={head}>
        <PageHead title="Images" note={countLine(pictures)}>
          <AddButton primary onFiles={uploads.add} />
        </PageHead>
      </div>
      <div className="adm-images-bar">
        <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} />
        <p className="adm-sm adm-mut">{ACCEPTED} You can also drop files on this page.</p>
      </div>
      <p className="adm-images-said" role="status">
        {said}
      </p>
      <p className="adm-hidden" role="status">
        {uploads.said}
      </p>
      {library.failed ? (
        <p className="adm-images-said" role="alert">
          The list could not be read again. Reload the page.
        </p>
      ) : null}
      <UploadList
        uploads={uploads.uploads}
        pictures={pictures}
        onCancel={uploads.cancel}
        onDismiss={uploads.dismiss}
        onShow={show}
      />
      {pictures.length === 0 ? (
        <Sheet className="adm-images-none">
          <Empty>No pictures yet. Press Add images, or drop files on this page.</Empty>
          <AddButton onFiles={uploads.add} />
        </Sheet>
      ) : filter !== "all" && shown.length === 0 ? (
        <Sheet>
          <Empty>{NONE_LEFT[filter]}</Empty>
        </Sheet>
      ) : (
        <PictureGrid pictures={shown} onOpen={show} />
      )}
      <DropCover shown={dragging} />
      <Drawer
        open={open !== undefined}
        title={open?.name ?? "Picture"}
        onClose={() => closer.current()}
      >
        {open ? (
          <PictureForm
            key={open.id}
            picture={open}
            saveUrl={saveUrl}
            closer={closer}
            onSaved={saved}
            onRemoved={removed}
            onClose={close}
          />
        ) : null}
      </Drawer>
    </>
  );
}
