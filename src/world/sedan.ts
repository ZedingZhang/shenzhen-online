// 玩家用的四门溜背轿车。截面从车尾向车头排列，轮轴位置与物理模型共用。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TYRE_RADIUS, WHEELBASE } from '../actors/dynamics';
import { boxG, loft, tag, type G } from './geometry';

const CHROME = 0xb3bdc4, TRIM = 0x171c25, GLASS = 0x1c2a36, WHITE = 0xffffff, RIM = 0x424e5b;
const AXLE = WHEELBASE / 2;
type P = [number, number, number];

/** 由有序截线生成连续曲面，可在折边处拆开以获得硬法线。 */
export function surface(rows: P[][], flip = false) {
  const n = rows[0].length, indices: number[] = [];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(rows.flat(2), 3));
  for (let j = 1; j < rows.length; j++) for (let i = 1; i < n; i++) {
    const a = (j - 1) * n + i - 1, b = a + 1, c = a + n, d = c + 1;
    if (flip) indices.push(a, c, b, b, c, d);
    else indices.push(a, b, c, b, d, c);
  }
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
function strip(points: P[], r: number) {
  const path = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(path, Math.max(2, (points.length - 1) * 2), r, 5, false);
}

// z、腰线半宽、肩高
const SECTIONS: P[] = [
  [-2.36, .755, .947], [-2.33, .833, .95], [-2.22, .89, .945], [-2, .925, .941],
  [-1.82, .934, .937], [-1.42, .935, .927], [-1, .93, .915], [-.2, .924, .888],
  [.68, .923, .862], [1.18, .927, .848], [1.42, .93, .845], [1.89, .913, .795],
  [2.09, .895, .765], [2.26, .856, .734], [2.34, .805, .706], [2.36, .727, .686],
];
function belt(z: number) {
  let i = 1;
  while (i < SECTIONS.length - 1 && SECTIONS[i][0] < z) i++;
  const [z0, w, h] = SECTIONS[i - 1], [z1, w1, h1] = SECTIONS[i], t = (z - z0) / (z1 - z0);
  return { w: w + (w1 - w) * t, h: h + (h1 - h) * t };
}
// z、车顶半宽、车顶边缘高度
const FASTBACK: P[] = [
  [-1.82, .85, .937], [-1.61, .75, 1.016], [-1.27, .695, 1.187], [-.92, .68, 1.333],
  [-.75, .674, 1.377], [-.53, .677, 1.402], [-.18, .684, 1.416], [.075, .692, 1.402],
  [.27, .698, 1.353], [.6, .715, 1.183], [.97, .755, .964], [1.18, .84, .848],
];

const SUV: P[] = [
  [-2.22,.85,.945], [-2.08,.78,1.166], [-1.87,.736,1.494], [-1.58,.728,1.604],
  [-1.26,.73,1.628], [-.87,.732,1.64], [-.18,.736,1.646], [.16,.738,1.628],
  [.35,.738,1.578], [.73,.748,1.286], [1.048,.772,.99], [1.18,.84,.848],
];

export type Shell = [paint:G,trim:G,windows:G];
const shells = new Map<boolean, Shell>();
export function sedan(suv = false): Shell {
  const cached = shells.get(suv);
  if (cached) return cached;
  const CABIN = suv ? SUV : FASTBACK;
  const paint: G[] = [], trim: G[] = [], windows: G[] = [];
  const pane = (g: G, rear = false) => windows.push(tag(g,GLASS,rear ? 9 : 8));
  const metal = (g: G) => paint.push(tag(g, WHITE));
  const part = (g: G, color = TRIM, lamp = 0) => trim.push(tag(g, color, lamp));
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, c = TRIM, lamp = 0) => part(boxG(w, h, d, x, y, z), c, lamp);
  const zs = new Set(SECTIONS.map(p => p[0]));
  for (const a of [-AXLE, AXLE]) {
    for (let i = 0; i <= 18; i++) zs.add(a + .389 * Math.cos(i * Math.PI / 18));
    for (const s of [-1, 1]) zs.add(a + s * .404);
  }
  const cuts = [...zs].sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > .0001);
  const cap = (z: number) => {
    const { w, h } = belt(z);
    return [-1, -.92, -.67, 0, .67, .92, 1].map((u): P => [u * (w - .054), h + .046 * (1 - u * u), z]);
  };
  metal(surface(cuts.filter(z => z <= CABIN[0][0]).map(cap), true));
  metal(surface(cuts.filter(z => z >= 1.18).map(cap), true));
  box(1.42, .12, 4.32, 0, .21, 0);

  for (const s of [-1, 1]) {
    const rows = cuts.map((z): P[] => {
      const { w, h } = belt(z), d = Math.abs(Math.abs(z) - AXLE);
      const low = d > .3891 ? .163 : .335 + Math.sqrt(Math.max(0, .389 ** 2 - d * d));
      const arch = THREE.MathUtils.smoothstep(low, .17, .49);
      const side = (inset: number, fraction: number): P => [s * (w - inset), low + (h - low) * fraction, z];
      return [side(.064 - arch * .059, 0), side(.038 - arch * .035, .09), side(.028 - arch * .026, .22),
        side(.014, .58), side(.002, .8), side(0, .884), side(.012, .955), side(.054, 1)];
    });
    metal(surface(rows, s < 0));
    // 轮拱向内翻边，急转时也能看到暗色内衬。
    for (const a of [-AXLE, AXLE]) {
      const lip = rows.filter(r => Math.abs(r[0][2] - a) <= .405).map(r => r[0]);
      // 弧面朝下，内侧板沿整个轮拱封到车底，低机位不能透过轮舱看见另一侧。
      part(surface(lip.map(([x, y, z]): P[] => [[x, y, z], [.638 * s, y, z]]), s > 0), 0x12151a);
      part(surface(lip.map(([, y, z]): P[] => [[.638 * s, .15, z], [.638 * s, y, z]]), s < 0), 0x0e1116);
      part(strip(lip, .009), RIM);
    }
    const edge = (i: number, k: number, offset = 0): P => {
      const [z, width, y] = CABIN[i], { w, h } = belt(z);
      return [s * ((w - .054) * (1 - k) + width * k + offset), h * (1 - k) + y * k, z];
    };
    const range = (i: number, j: number, k: number, offset = 0) => CABIN.slice(i, j + 1).map((_, p) => edge(i + p, k, offset));
    const panel = (i: number, j: number) => surface(CABIN.slice(i, j + 1).map((_, p) => [edge(i + p, 0), edge(i + p, 1)]), s < 0);
    metal(panel(0, 2));
    pane(panel(2,6),true);
    pane(panel(6,10));
    // 从驾驶位和对面车窗能看到的门内板与三角柱。
    part(surface(CABIN.map(([z],i) => [[.842*s,.252,z],edge(i,0)]),s>0));
    for (const [a,b] of [[0,2],[10,11]]) {
      part(surface(CABIN.slice(a,b+1).map((_,i) => [edge(i+a,0),edge(i+a,1)]),s>0));
    }
    metal(panel(10, 11));
    // 门框、B 柱、三角窗、齐平门把手、后视镜。
    part(strip(range(2, 10, 0, .002), .018));
    part(strip(range(2, 10, .012, .016), .006), CHROME);
    metal(strip(range(1, 11, .982), .028));
    part(strip(range(2, 10, .94, .006), .013));
    for (const i of [2, 6, 10]) part(strip([edge(i, .02, .006), edge(i, .98, .006)], i === 6 ? .032 : .016));
    if (suv) {
      part(strip([edge(3,.02,.006),edge(3,.98,.006)],.026));
      metal(strip([edge(4,.94),edge(2,.02)],.036));
      part(strip([[-.565*s,1.674,-1.57],[-.565*s,1.733,-1.27],[-.565*s,1.73,-.105],[-.565*s,1.647,.23]],.019),RIM);
      box(.038,.094,1.962,.904*s,.234,0);
    }
    for (const z of [-1.21, -.18, .933]) {
      const { w, h } = belt(z);
      const path: P[] = [[(w - .053) * s, h, z], [w * s, h - .066, z], [(w - .012) * s, .627, z + .02]];
      if (z < -1) path.push([.909 * s, .48, -.995], [.879 * s, .23, -.917]);
      else path.push([.901 * s, .416, z - .014], [.884 * s, .234, z - .035]);
      part(strip(path, .007), RIM);
    }
    for (const z of [-.946, .022]) {
      const { w, h } = belt(z);
      box(.014, .029, .175, (w - .002) * s, h - .106, z, RIM);
      metal(boxG(.016, .018, .152, (w + .002) * s, h - .103, z));
    }
    box(.058, .076, 2.036, .871 * s, .181, 0);
    box(.018, .014, 1.927, .9 * s, .216, 0, CHROME);
    part(strip([[.859 * s, .879, .755], [.925 * s, .923, .712], [.998 * s, .958, .722]], .029));
    metal(loft([[.638, .102, .933, 1.022], [.693, .122, .928, 1.034], [.81, .085, .94, .991]], .58, 16).translate(.989 * s, 0, 0));
    box(.181, .065, .013, .993 * s, .975, .633, 0x53616c, 8);
    box(.15, .012, .014, 1.003 * s, .965, .806, 0xf3ede4);
    // 发动机盖折线
    metal(strip([[.708 * s, .871, 1.19], [.643 * s, .856, 1.49], [.56 * s, .797, 1.99], [.501 * s, .736, 2.295]], .009));
  }

  // 后挡风、天幕和前挡风具有连续的双曲率。
  const roof = CABIN.map(([z, w, y], i) => [-1, -.92, -.67, 0, .67, .92, 1].map((u): P => {
    const width = i === 0 || i === CABIN.length - 1 ? belt(z).w - .054 : w;
    return [width * u, y + (1 - u * u) * (i > 2 && i < 9 ? .056 : .046), z];
  }));
  pane(surface(roof.slice(0,5),true),true);
  part(surface(roof.slice(4,9)));
  // 挡风玻璃底部接到仪表台和行李厢盖，补齐仅从车内才能看到的面。
  for (const front of [false,true]) {
    const edge = front ? roof.at(-1)! : roof[0];
    const row = (y:number,z:number) => edge.map(([x]): P => [x,y,z]);
    const top = front ? (suv ? .994 : .838) : .89;
    const end = front ? .804 : -1.053;
    part(surface([edge,row(top,end),row(.239,end)],!front));
  }
  metal(surface(roof.slice(4, 6), true));
  part(surface(roof.slice(5, 8), true), 0x19252e, 8);
  metal(surface(roof.slice(7, 9), true));
  pane(surface(roof.slice(8), true));
  if (suv) {
    metal(loft([[-1.955,.641,1.617,1.66],[-1.62,.698,1.582,1.689],[-1.239,.65,1.60,1.68]],.36));
    box(.56,.027,.045,0,1.624,-1.946,0x550807,5);
  } else {
    box(.52, .021, .036, 0, 1.41, -.877, 0x550807, 5);
    metal(loft([[-.68, .016, 1.435, 1.509], [-.615, .032, 1.436, 1.501], [-.476, .015, 1.44, 1.455]], .55, 10));
  }

  for (const s of [-1, 1]) {
    const z = s * 2.36, { w, h } = belt(z);
    const face = (y: number, width: number, offset: number) => [-1, -.92, -.67, 0, .67, .92, 1].map((u): P => [u * width, y, z + s * offset * (1 - u * u)]);
    const edge = (t: number) => .163 + (h - .163) * t;
    metal(surface([face(.163, w - .064, -.075), face(edge(.09), w - .038, 0), face(edge(.22), w - .028, .014),
      face(edge(.58), w - .014, -.016), face(edge(.8), w - .002, 0), face(edge(.884), w, .006),
      face(edge(.955), w - .012, .003), cap(z)], s < 0));
    box(.515, .168, .028, 0, s > 0 ? .412 : .516, 2.366 * s, TRIM);
  }

  // 贯穿尾灯、双层灯带、倒车灯、扩散器。
  box(1.505, .113, .049, 0, .803, -2.36, 0x341825);
  box(1.468, .025, .024, 0, .824, -2.382, 0xb20811, 2);
  box(1.49, .104, .082, 0, .238, -2.333, TRIM);
  box(1.27, .02, .018, 0, .295, -2.38, RIM);
  for (const x of [-.42, -.21, 0, .21, .42]) box(.024, .084, .13, x, .212, -2.333);
  for (const s of [-1, 1]) {
    const light: P[] = [[.39 * s, .76, -2.39], [.682 * s, .76, -2.39], [.759 * s, .777, -2.38], [.843 * s, .807, -2.331], [.898 * s, .838, -2.198]];
    part(strip(light, .024), 0xbd0915, 2);
    part(strip([[.717 * s, .824, -2.396], [.836 * s, .842, -2.35], [.902 * s, .858, -2.157]], .016), 0xe0141b, 2);
    box(.123, .019, .021, .36 * s, .79, -2.382, 0xd8dce1, 4);
    box(.218, .029, .031, .602 * s, .369, -2.371, 0x8c131e);
    part(strip([[.09 * s, .757, -2.397], [0, .715, -2.391]], .01), CHROME);
    // 前灯与日行灯，转角处的黑色进风口。
    box(.403, .076, .058, .522 * s, .604, 2.354, TRIM);
    box(.261, .032, .022, .546 * s, .603, 2.385, 0xe6f2fe, 1);
    part(strip([[.285 * s, .646, 2.38], [.649 * s, .647, 2.388], [.795 * s, .66, 2.353], [.867 * s, .698, 2.24]], .013), WHITE, 6);
    box(.14, .139, .04, .632 * s, .37, 2.365);
    box(.013, .115, .016, .694 * s, .377, 2.388, RIM);
  }
  box(1.014, .122, .045, 0, .286, 2.362);
  for (let i = 0; i < 3; i++) box(.953, .008, .016, 0, .247 + i * .034, 2.384, RIM);
  box(1.51, .047, .17, 0, .172, 2.297);
  const shell: Shell = [mergeGeometries(paint)!, mergeGeometries(trim)!, mergeGeometries(windows)!];
  shells.set(suv,shell);
  return shell;
}

let wheel: G | undefined;
/** 外侧朝 +X。旋转胎肩截面得到胎壁和胎沟，轮辐随轮胎一起转。 */
export function alloyWheel() {
  if (wheel) return wheel;
  const p: G[] = [], R = TYRE_RADIUS;
  const disk = (x: number, r: number, width: number, color: number) =>
    p.push(tag(new THREE.CylinderGeometry(r, r, width, 28).rotateZ(Math.PI / 2).translate(x, 0, 0), color));
  const ring = (x: number, r: number, tube: number, color: number) =>
    p.push(tag(new THREE.TorusGeometry(r, tube, 6, 32).rotateY(Math.PI / 2).translate(x, 0, 0), color));
  const section = [[-.113, .203], [-.117, .294], [-.095, R - .01], [-.075, R], [-.047, R],
    [-.044, R - .007], [-.038, R - .007], [-.035, R], [.035, R], [.038, R - .007], [.044, R - .007],
    [.047, R], [.075, R], [.095, R - .01], [.117, .294], [.12, .245], [.113, .216]];
  const tyre = section.map(([x, r]) => Array.from({ length: 37 }, (_, i): P =>
    [x, r * Math.cos(i * Math.PI / 18), r * Math.sin(i * Math.PI / 18)]));
  p.push(tag(surface(tyre), 0x1a1c20));
  disk(-.034, .226, .151, 0x1d252d);
  disk(.045, .181, .022, 0x64696b);
  ring(.113, .217, .009, CHROME);
  ring(.117, .267, .002, 0x343638);
  ring(.107, .198, .012, RIM);
  for (let i = 0; i < 5; i++) {
    const a = i * Math.PI * .4;
    for (const s of [-1, 1]) {
      const spoke = boxG(.03, .18, .028, .092, .13, .029 * s).rotateX(a + .11 * s);
      const edge = boxG(.009, .163, .012, .11, .13, .023 * s).rotateX(a + .11 * s);
      p.push(tag(spoke, RIM), tag(edge, 0xd8dfe3));
    }
  }
  disk(.104, .057, .026, CHROME);
  disk(.12, .034, .013, TRIM);
  wheel = mergeGeometries(p)!;
  return wheel;
}

let plate: THREE.Mesh | undefined;
/** 游戏内的虚构新能源车牌，前后共用一张小贴图。 */
export function licencePlate() {
  if (plate) return plate.clone();
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0, '#fafbe8');
  grad.addColorStop(1, '#64d777');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 160);
  ctx.strokeStyle = ctx.fillStyle = '#13291f';
  ctx.lineWidth = 5;
  ctx.strokeRect(5, 5, 502, 150);
  ctx.font = 'bold 92px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  [...'粤B·D02601'].forEach((ch, i) => ctx.fillText(ch, 40 + 54 * i, 86, 50));
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  plate = new THREE.Mesh(new THREE.PlaneGeometry(.48, .14), new THREE.MeshStandardMaterial({
    map, roughness: .47, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: .18,
  }));
  return plate.clone();
}
