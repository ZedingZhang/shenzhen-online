// 在 tiles.bin 的最终精度上验证轮廓。厘米坐标再压到 1/80 米后，狭长的缝隙
// 有时会反折或与外环接触，三角化可能把大片人行道、绿地跨画到公路上。
import ClipperLib from 'clipper-lib';
import { ShapeUtils, Vector2 } from 'three';
import { area } from './lib.mjs';

const { Clipper, ClipType, PolyTree, PolyType, PolyFillType } = ClipperLib;
const units = 80;

function valid(rings) {
  const expected = Math.abs(area(rings[0]))-rings.slice(1).reduce((s,r)=>s+Math.abs(area(r)),0);
  const contours = rings.map(r=>{
    const points = [];
    for (let i=0; i<r.length; i+=2) points.push(new Vector2(r[i],r[i+1]));
    return points;
  });
  const faces = ShapeUtils.triangulateShape(contours[0],contours.slice(1)), p = contours.flat();
  let actual = 0;
  for (const [i,j,k] of faces) {
    const a = p[i], b = p[j], c = p[k];
    actual += Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x))/2;
  }
  return Math.abs(actual-expected)<.0001;
}

function repair(paths, out, rect) {
  const clip = new Clipper(), tree = new PolyTree();
  // 允许同一点处的接触，强制拆环会把贴着瓦片边界的洞识别成独立地块。
  clip.AddPaths(paths,PolyType.ptSubject,true);
  if (rect) clip.AddPath(rect,PolyType.ptClip,true);
  const fill = PolyFillType.pftEvenOdd;
  clip.Execute(rect ? ClipType.ctIntersection : ClipType.ctUnion, tree, fill, fill);
  const walk = node => {
    for (const child of node.Childs()) {
      if (!child.IsHole()) {
        const polygon = [child.Contour(),...child.Childs().map(k=>k.Contour())];
        const rings = polygon.map(path=>path.flatMap(p=>[p.X/units,p.Y/units]));
        if (valid(rings)) out.push(rings);
        else {
          // 极窄的自交或互相接触的洞仍不可靠时，沿长边二分，直到两边都能正确三角化。
          const {left,top,right,bottom} = Clipper.GetBounds(polygon);
          const x = Math.floor((left+right)/2), z = Math.floor((top+bottom)/2);
          const part = (a,b,c,d) => repair(polygon,out,[{X:a,Y:b},{X:c,Y:b},{X:c,Y:d},{X:a,Y:d}]);
          if (right-left>=bottom-top && x>left) {
            part(left,top,x,bottom);
            part(x,top,right,bottom);
          } else if (z>top) {
            part(left,top,right,z);
            part(left,z,right,bottom);
          }
        }
      }
      walk(child);
    }
  };
  walk(tree);
}

/** 返回世界坐标。正常的道路轮廓不再裁切，保留原有路缘与共边。 */
export function surfacePolygons(world,ox,oz) {
  const rings = world.map(r=>r.map((v,i)=>Math.round((v-(i%2 ? oz : ox))*units)/units));
  if (valid(rings)) return [world];
  const paths = rings.map(r=>{
    const path = [];
    for (let i=0; i<r.length; i+=2)
      path.push({X:Math.round(r[i]*units),Y:Math.round(r[i+1]*units)});
    return Clipper.CleanPolygon(path,1.01);
  });
  const out = [];
  repair(paths,out);
  return out.map(poly=>poly.map(r=>r.map((v,i)=>v+(i%2 ? oz : ox))));
}
