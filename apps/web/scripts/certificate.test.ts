import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { certificatesOnly } from "@myblog/db/tls";
import { missingCertificate, writeCertificate } from "./certificate.ts";

const PEM = "-----BEGIN CERTIFICATE-----\nc2FtcGxl\n-----END CERTIFICATE-----\n";
const made: string[] = [];
const app = async () => {
  const folder = await mkdtemp(join(tmpdir(), "certificate-"));
  made.push(folder);
  return folder;
};
afterEach(async () => {
  for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function traced(folder: string, route: string, files: string[]) {
  const at = join(folder, ".next/server/app/api", route);
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "route.js.nft.json"), JSON.stringify({ version: 1, files }));
}

describe("the database certificate in a build", () => {
  test("only certificate blocks pass, never a private key or other text", () => {
    expect(certificatesOnly(PEM)).toBe(true);
    expect(certificatesOnly(PEM + PEM)).toBe(true);
    expect(certificatesOnly("")).toBe(false);
    expect(
      certificatesOnly(`${PEM}-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----`),
    ).toBe(false);
    expect(certificatesOnly("hello")).toBe(false);
  });

  test("DB_CA_PEM is written where PGSSLROOTCERT points", async () => {
    const folder = await app();
    expect(await writeCertificate(folder, { DB_CA_PEM: PEM })).toBe(true);
    expect(await readFile(join(folder, ".site/db-ca.crt"), "utf8")).toBe(PEM);
    expect(await writeCertificate(folder, {})).toBe(false);
  });

  test("anything else in DB_CA_PEM stops the build without repeating it", async () => {
    const folder = await app();
    await expect(writeCertificate(folder, { DB_CA_PEM: "secret-thing" })).rejects.toThrow(
      "DB_CA_PEM must hold certificates and nothing else.",
    );
  });

  test("a build whose search or chat function lacks the file is named", async () => {
    const folder = await app();
    const file = "../../../../../.site/db-ca.crt";
    await traced(folder, "search", [file]);
    await traced(folder, "chat", ["../../../../../package.json"]);
    expect(await missingCertificate(folder, { DB_CA_PEM: PEM })).toEqual(["api/chat"]);
    await traced(folder, "chat", [file]);
    expect(await missingCertificate(folder, { DB_CA_PEM: PEM })).toEqual([]);
  });

  test("a build with no certificate has nothing to check", async () => {
    expect(await missingCertificate(await app(), {})).toEqual([]);
  });
});
