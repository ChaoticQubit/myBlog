"use server";

import { revalidatePath } from "next/cache";
import { isTarget, targetFilePath, writeTarget } from "../lib/target.ts";

/** Rewrites .admin-target. Reached only through a POST that the proxy has Origin-checked. */
export async function switchTarget(formData: FormData): Promise<void> {
  const target = formData.get("target");
  if (!isTarget(target)) throw new Error("unknown admin target");
  writeTarget(targetFilePath(), target);
  revalidatePath("/", "layout");
}
