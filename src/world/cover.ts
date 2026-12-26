// 地表类别保持 4 米分辨率。只给远景地形和岸线生成 8 米采样，海水用透明像素。
import { hash2 } from '../util/math';
import { Surf } from './city';

export interface Cover {
  width: number; height: number;
  surface: Uint8Array;
  terrain: Uint8Array;
  shore: Uint8Array;
}

const colors = [
  [150,146,138], [74,75,79], [160,154,146], [160,150,138], [84,112,52], [40,62,66], [70,118,56],
  [88,104,118], [150,72,56], [168,160,148], [92,93,97], [196,180,140], [90,170,190], [98,124,60],
  [64,88,40], [150,126,96], [138,136,131], [146,138,126], [92,112,74], [120,132,70], [0,0,0],
];

/** 先将调色板转入线性空间，避免混合水陆边界时出现黑线。 */
export function bakeCover(surface: Uint8Array, width: number, height: number): Cover {
  if (width%2 || height%2 || surface.length !== width*height) throw Error('地表栅格尺寸不匹配');
  const terrain = new Uint8Array(width*height), shore = new Uint8Array(width*height/4);
  const linear = (c: number) => c <= 10 ? c/3294.6 : ((c/255+.055)/1.055)**2.4;
  const channel = (k: number) => Float32Array.from({ length:256 }, (_,i) => linear((colors[i] ?? colors[0])[k]));
  const r = channel(0), g = channel(1), b = channel(2);
  const srgb = Uint8ClampedArray.from({ length:4097 }, (_,i) => {
    const v = i/4096;
    return 255 * (v < .0031308 ? 12.92*v : 1.055*v**(1/2.4)-.055);
  });
  const dry = Uint8Array.from({ length:256 }, (_,s) => +(s !== Surf.Water && s !== Surf.Sea));
  for (let y=0, j=0; y<height; y+=2) for (let x=0, i=y*width; x<width; x+=2, i+=2, j++) {
    const a = surface[i], c = surface[i+1], d = surface[i+width], e = surface[i+width+1];
    const land = 4 - +(a===Surf.Sea) - +(c===Surf.Sea) - +(d===Surf.Sea) - +(e===Surf.Sea);
    if (!land) continue;
    const k = 1024 * (.84 + .32*hash2(x,y));
    terrain[4*j] = srgb[Math.round((r[a]+r[c]+r[d]+r[e])*k)];
    terrain[4*j+1] = srgb[Math.round((g[a]+g[c]+g[d]+g[e])*k)];
    terrain[4*j+2] = srgb[Math.round((b[a]+b[c]+b[d]+b[e])*k)];
    terrain[4*j+3] = Math.round(land*63.75);
    shore[j] = Math.round((dry[a]+dry[c]+dry[d]+dry[e])*63.75);
  }
  return { width,height,surface,terrain,shore };
}

export async function readCover(url: string): Promise<Cover> {
  const response = await fetch(url);
  if (!response.ok) throw Error(`地表图读取失败（${response.status}）`);
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion:'none' });
  const { width,height } = bitmap;
  const surface = new Uint8Array(width*height);
  // 一次只展开 256 行 RGBA。避免同时保留整幅原图、临时画布和两份 ImageData。
  const canvas = typeof document === 'undefined' ? new OffscreenCanvas(width,256) : document.createElement('canvas');
  canvas.width = width;
  canvas.height = 256;
  try {
    const ctx = canvas.getContext('2d',{ willReadFrequently:true })!;
    for (let y=0; y<height; y+=256) {
      const h = Math.min(256,height-y);
      ctx.drawImage(bitmap,0,y,width,h,0,0,width,h);
      const data = ctx.getImageData(0,0,width,h).data;
      for (let i=0, j=y*width; i<data.length; i+=4) surface[j++] = data[i];
    }
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 1;
  }
  return bakeCover(surface,width,height);
}
