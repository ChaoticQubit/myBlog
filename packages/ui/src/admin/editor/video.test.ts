import { expect, test } from "bun:test";
import { readVideo, videoAddress } from "./video";

test.each([
  ["https://www.youtube.com/watch?v=aqz-KE-bpKQ", "youtube", "aqz-KE-bpKQ"],
  ["https://youtu.be/aqz-KE-bpKQ?t=4", "youtube", "aqz-KE-bpKQ"],
  ["youtube.com/shorts/aqz-KE-bpKQ", "youtube", "aqz-KE-bpKQ"],
  ["https://m.youtube.com/embed/aqz-KE-bpKQ", "youtube", "aqz-KE-bpKQ"],
  [" https://vimeo.com/76979871 ", "vimeo", "76979871"],
  ["https://player.vimeo.com/video/76979871", "vimeo", "76979871"],
])("reads %s", (address, provider, videoId) => {
  expect(readVideo(address)).toEqual({ provider, videoId } as never);
});

test.each([
  "",
  "https://example.com/watch?v=aqz-KE-bpKQ",
  "https://youtube.com.example.com/watch?v=aqz-KE-bpKQ",
  "https://www.youtube.com/@sample",
  "https://vimeo.com/channels",
  "https://vimeo.com/76979871/0123abcd",
  "not an address",
])("refuses %s", (address) => {
  expect(readVideo(address)).toBeNull();
});

test("writes an address it reads back", () => {
  for (const provider of ["youtube", "vimeo"] as const) {
    const videoId = provider === "vimeo" ? "76979871" : "aqz-KE-bpKQ";
    expect(readVideo(videoAddress(provider, videoId))).toEqual({ provider, videoId });
  }
});
