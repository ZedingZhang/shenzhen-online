import { readCover } from './cover';

self.onmessage = async ({ data:source }: MessageEvent<Blob>) => {
  const port = self as unknown as Worker;
  try {
    const cover = await readCover(source);
    port.postMessage(cover, [cover.surface.buffer, cover.terrain.buffer, cover.shore.buffer]);
  } catch {
    port.postMessage(null);
  }
};
