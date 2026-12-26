import { readCover } from './cover';

self.onmessage = async ({ data:url }: MessageEvent<string>) => {
  const port = self as unknown as Worker;
  try {
    const cover = await readCover(url);
    port.postMessage(cover, [cover.surface.buffer, cover.terrain.buffer, cover.shore.buffer]);
  } catch {
    port.postMessage(null);
  }
};
