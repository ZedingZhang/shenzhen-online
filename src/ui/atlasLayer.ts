import type { Destination, Place } from '../game/places';
import { drawArrow, type CityMap } from './map';

interface Box { x: number; y: number; w: number; h: number; place?: Destination }
export interface MapView {
  cx: number; cz: number; scale: number;
  player: { x:number; z:number; yaw:number };
  route: [number, number][];
  dest: Destination | null;
}

const colors: Record<string, string> = {
  '★':'#dc4824', 景:'#ae4924', '✓':'#657169', 人:'#795a99', 家:'#00756f',
  班:'#4a4f8c', 车:'#3f6f9a', 电:'#a47200', 站:'#295575', 饭:'#a86018',
};

/** 地图用 CSS 像素排版。绘制时同步登记命中区域，拖动、缩放和高分屏共用一套坐标。 */
export class AtlasLayer {
  private boxes: Box[] = [];
  private stations = new Map<string, Place>();
  private pins: Place[];
  private minor: Place[];
  constructor(private map: CityMap, private canvas: HTMLCanvasElement, places: Place[]) {
    for (const p of places) if (p.station) this.stations.set(p.station.name, p);
    this.pins = places.filter(p => p.pin).sort((a,b) => Number(a.tag === '景') - Number(b.tag === '景'));
    this.minor = places.filter(p => !p.station && !p.pin);
  }
  hit(x: number, y: number) {
    return this.boxes.find(b => b.place && Math.abs(x-b.x) <= b.w && Math.abs(y-b.y) <= b.h)?.place;
  }
  draw({ cx, cz, scale, player, route, dest }: MapView) {
    const cv = this.canvas, w = cv.clientWidth, h = cv.clientHeight;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const width = Math.round(w*dpr), height = Math.round(h*dpr);
    if (cv.width !== width || cv.height !== height) { cv.width = width; cv.height = height; }
    const g = cv.getContext('2d')!, city = this.map.city;
    this.map.draw(g, cx, cz, scale*dpr, width, height, true);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const X = (v: number) => w/2 + (v-cx)*scale, Y = (v: number) => h/2 + (v-cz)*scale;
    const px = X(player.x), py = Y(player.z);
    g.lineJoin = g.lineCap = 'round';
    g.beginPath();
    for (let i = 0; i < city.border.length; i += 2) g.lineTo(X(city.border[i]), Y(city.border[i+1]));
    g.closePath();
    g.strokeStyle = 'rgba(0,117,111,.55)';
    g.lineWidth = 2.5;
    g.setLineDash([12,7]);
    g.stroke();
    g.setLineDash([]);
    if (route.length) {
      g.beginPath();
      g.moveTo(px, py);
      for (const [x,z] of route) g.lineTo(X(x), Y(z));
      g.lineWidth = 8;
      g.strokeStyle = 'rgba(255,255,255,.8)';
      g.stroke();
      g.lineWidth = 5;
      g.strokeStyle = '#e4572e';
      g.stroke();
    }
    const boxes = this.boxes;
    boxes.length = 0;
    boxes.push({ x:px, y:py, w:15, h:15 });
    const visible = (x: number, y: number) => x > -30 && y > -30 && x < w+30 && y < h+30;
    const free = (x: number, y: number, dx: number, dy: number) =>
      !boxes.some(b => Math.abs(b.x-x) < b.w+dx && Math.abs(b.y-y) < b.h+dy);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const label = (p: Destination, x: number, y: number, col: string, gap = 0, size = 12, text = p.name) => {
      if (!visible(x,y)) return;
      g.font = `600 ${size}px "Microsoft YaHei", sans-serif`;
      const dx = g.measureText(text).width/2 + 4, dy = size*.75;
      const choices = gap ? [[x,y+gap+dy], [x,y-gap-dy], [x+gap+dx,y], [x-gap-dx,y]] : [[x,y]];
      for (const [a,b] of choices) {
        if (!free(a,b,dx,dy)) continue;
        boxes.push({ x:a, y:b, w:dx, h:dy, place:p });
        g.strokeStyle = 'rgba(255,255,255,.96)';
        g.lineWidth = 4;
        g.strokeText(text, a, b);
        g.fillStyle = col;
        g.fillText(text, a, b);
        break;
      }
    };
    const dot = (x: number, y: number, r: number, fill: string, border: string) => {
      g.fillStyle = fill;
      g.strokeStyle = border;
      g.lineWidth = 2.4;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI*2);
      g.fill();
      g.stroke();
    };
    const pin = (place: Destination, icon: string) => {
      const x = X(place.x), y = Y(place.z);
      if (!visible(x,y)) return;
      const col = colors[icon] ?? '#736c59';
      const selected = icon === '★';
      if (free(x,y,11,11)) {
        boxes.push({ x,y,w:13,h:13,place });
        dot(x,y,selected ? 13 : 11,col,'#fff');
        g.fillStyle = '#fff';
        g.font = 'bold 12px sans-serif';
        g.fillText(icon, x, y+1);
      } else if (!selected) return;
      if (selected || scale >= .12) label(place, x, y, col, 15, selected ? 15 : 13);
    };
    if (dest) pin(dest, '★');
    for (const p of this.pins) pin(p, p.pin!);
    for (const q of city.stations) {
      const place = this.stations.get(q.name);
      if (!place) continue;
      const x = X(q.x), y = Y(q.z);
      if (visible(x,y) && free(x,y,6,6)) {
        dot(x,y,q.lines.length > 1 ? 6.5 : 5,'#fff',city.lines[q.lines[0]]?.color ?? '#1c9b58');
        boxes.push({ x,y,w:9,h:9,place });
        if (scale > .09) label(place,x,y,colors.站,9,12,q.name);
      }
      if (scale > .65) for (const [i,[ex,ez,ref]] of q.ent.entries()) {
        const a = X(ex), b = Y(ez);
        if (!visible(a,b)) continue;
        const text = (ref || String.fromCharCode(65+i)) + ' 口';
        const entry = { x:ex, z:ez, name:place.name + ' ' + text };
        // 玩家箭头常常盖住刚离开的站口，仍在箭头旁标明站名和出口。
        if (Math.hypot(a-px,b-py) < 22) {
          label(entry,a,b,colors.站,19);
          continue;
        }
        if (!free(a,b,6,6)) continue;
        dot(a,b,4,colors.站,'#fff');
        boxes.push({ x:a, y:b, w:7,h:7,place:entry });
        label(entry,a,b,colors.站,8,12,text);
      }
    }
    if (scale > .55) for (const p of this.minor)
      label(p,X(p.x),Y(p.z),colors[p.tag] ?? '#5b5048');
    if (scale > .16) for (const p of city.places) if (p.kind === 0 || p.kind > 1)
      label(p,X(p.x),Y(p.z),'#6a6256');
    drawArrow(g,px,py,Math.PI-player.yaw,1.15);
  }
}
