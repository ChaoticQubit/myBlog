"use client";

import { postSave } from "@myblog/ui/admin/useSave";
import { type WritingRow, WritingScreen } from "@myblog/ui/admin/WritingScreen";
import { useRouter } from "next/navigation";

export function WritingList({ articles }: { articles: readonly WritingRow[] }) {
  const router = useRouter();
  const create = async (): Promise<string | null> => {
    const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
    const request = { save: id, version: null, value: { op: "new" } };
    const reply = await postSave<object, { id: string }>("/writing/save")(request);
    if (reply.kind === "lost") return reply.message;
    if (reply.answer.status !== "saved") return "The essay could not be made. Try again.";
    router.push(`/writing/${reply.answer.value.id}?new=1`);
    return null;
  };
  return <WritingScreen articles={articles} onNew={create} />;
}
