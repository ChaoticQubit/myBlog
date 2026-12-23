/** Words that mark each feature's content, so a leak of it can be found anywhere. */
export const MARK = {
  writing: "zqmkwriting",
  unfinished: "zqmkunfinished",
  projects: "zqmkprojects",
  shelf: "zqmkshelf",
  session: "zqmksession",
  resume: "zqmkresume",
  contact: "zqmkcontact",
  chat: "zqmkchat",
} as const;

/** Marks content the owner keeps private or unpublished. It may never appear anywhere. */
export const PRIVATE = "zqprivate";
