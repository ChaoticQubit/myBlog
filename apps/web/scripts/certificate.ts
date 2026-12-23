import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { certificatesOnly } from "@myblog/db/tls";
import { CERTIFICATE } from "../lib/certificate.ts";

type Env = Record<string, string | undefined>;

export const DATABASE_FUNCTIONS = ["api/search", "api/chat"] as const;

export class CertificateError extends Error {}

/**
 * Writes the database's certificate from DB_CA_PEM to the file PGSSLROOTCERT names on the host.
 * Git never carries the owner's file, so a hosted build has only the variable.
 */
export async function writeCertificate(app: string, env: Env): Promise<boolean> {
  const pem = env.DB_CA_PEM ?? "";
  if (pem === "") return false;
  if (!certificatesOnly(pem)) {
    throw new CertificateError("DB_CA_PEM must hold certificates and nothing else.");
  }
  await mkdir(join(app, dirname(CERTIFICATE)), { recursive: true });
  await writeFile(join(app, CERTIFICATE), pem);
  return true;
}

/** The functions that reach the database whose traced files do not include the certificate. */
export async function missingCertificate(app: string, env: Env): Promise<string[]> {
  if ((env.DB_CA_PEM ?? "") === "") return [];
  const wanted = resolve(app, CERTIFICATE);
  const missing: string[] = [];
  for (const route of DATABASE_FUNCTIONS) {
    const trace = join(app, ".next/server/app", route, "route.js.nft.json");
    const { files } = JSON.parse(await readFile(trace, "utf8")) as { files: string[] };
    if (!files.some((file) => resolve(dirname(trace), file) === wanted)) missing.push(route);
  }
  return missing;
}

if (import.meta.main) {
  const missing = await missingCertificate(process.cwd(), process.env);
  for (const route of missing) console.error(`certificate: ${route} is built without it`);
  if (missing.length > 0) process.exit(1);
}
