import assert from "node:assert/strict";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import { createGzip } from "node:zlib";

const BLOCK = 512;
const NAME_BYTES = 100;
const PREFIX_BYTES = 155;

const octal = (value: number, width: number) => `${value.toString(8).padStart(width - 1, "0")}\0`;

function split(path: string): { name: string; prefix: string } {
  if (Buffer.byteLength(path) <= NAME_BYTES) return { name: path, prefix: "" };
  const at = path.lastIndexOf("/");
  const prefix = path.slice(0, at);
  const name = path.slice(at + 1);
  assert(at > 0 && Buffer.byteLength(prefix) <= PREFIX_BYTES, "a tar folder name is too long");
  assert(Buffer.byteLength(name) <= NAME_BYTES, "a tar file name is too long");
  return { name, prefix };
}

function header(path: string, size: number, at: Date): Buffer {
  const block = Buffer.alloc(BLOCK);
  const { name, prefix } = split(path);
  block.write(name, 0);
  block.write(octal(0o600, 8), 100);
  block.write(octal(0, 8), 108);
  block.write(octal(0, 8), 116);
  block.write(octal(size, 12), 124);
  block.write(octal(Math.floor(at.getTime() / 1000), 12), 136);
  block.write(" ".repeat(8), 148);
  block.write("0", 156);
  block.write("ustar\x0000", 257);
  block.write(prefix, 345);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

export type Archive = {
  add(path: string, content: string | Buffer): Promise<void>;
  close(): Promise<void>;
  abort(): void;
};

/**
 * Writes a gzipped tar file one entry at a time, readable by its owner only.
 * `add` resolves once the entry is taken, so only one entry is held in memory.
 */
export function createArchive(file: string, at: Date): Archive {
  const gzip = createGzip();
  const output = createWriteStream(file, { flags: "wx", mode: 0o600 });
  const written = finished(output);
  written.catch(() => {});
  gzip.pipe(output);

  async function write(chunk: Buffer): Promise<void> {
    if (!gzip.write(chunk)) await Promise.race([once(gzip, "drain"), written]);
  }

  return {
    async add(path, content) {
      const bytes = typeof content === "string" ? Buffer.from(content) : content;
      await write(header(path, bytes.length, at));
      await write(bytes);
      await write(Buffer.alloc((BLOCK - (bytes.length % BLOCK)) % BLOCK));
    },
    async close() {
      gzip.end(Buffer.alloc(BLOCK * 2));
      await written;
    },
    abort() {
      gzip.destroy();
      output.destroy();
    },
  };
}
