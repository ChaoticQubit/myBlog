"use client";

export type VercelView = { readonly project: string | null; readonly build: string | null };
export type VercelProjects = {
  readonly projects: readonly {
    readonly id: string;
    readonly teamId: string | null;
    readonly name: string;
    readonly team: string | null;
  }[];
  readonly chosen: string | null;
};
export type KeyItem = {
  readonly name: string;
  readonly secret: boolean;
  readonly status: "send" | "same" | "sent" | "failed" | "absent" | "blocked";
  readonly reason: string | null;
};
