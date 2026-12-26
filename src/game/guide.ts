// 世界里的引导：目标光柱、脚下的路线箭头。
import * as THREE from 'three';
import type { City } from '../world/city';
export class Guide {
  private position = new THREE.Vector3();
  private large = new THREE.Vector3(2, 1, 2.4);
  group = new THREE.Group(); private beam: THREE.Mesh; private ring: THREE.Mesh; private arrows: THREE.InstancedMesh; private bm: THREE.ShaderMaterial; private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(0, 0, 0, 'YXZ'); private one = new THREE.Vector3(1, 1, 1);
  constructor(private city: City) {
    this.bm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uT: { value: 0 }, uA: { value: 1 }, uC: { value: new THREE.Color(0xff8a3c) } }, vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: 'varying vec2 v; uniform float uT; uniform float uA; uniform vec3 uC; void main(){ float a = pow(1. - v.y, 1.6) * (.42 + .12 * sin(v.y * 40. - uT * 4.)) * uA; gl_FragColor = vec4(uC * a, a); }' });
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 34, 24, 1, true).translate(0, 17, 0), this.bm); this.ring = new THREE.Mesh(new THREE.RingGeometry(1.2, 1.55, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff8a3c, transparent: true, opacity: 0.85, depthWrite: false }));
    const s = new THREE.Shape([[-0.42, -0.35], [0, 0.12], [0.42, -0.35], [0.42, 0.02], [0, 0.5], [-0.42, 0.02]].map((p) => new THREE.Vector2(p[0], p[1]))), g = new THREE.ShapeGeometry(s).rotateX(-Math.PI / 2).rotateY(Math.PI); this.arrows = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial({ color: 0xffa04d, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -12 }), 40); this.arrows.frustumCulled = false; this.arrows.count = 0; this.group.add(this.beam, this.ring, this.arrows); this.group.traverse((o) => { o.castShadow = o.receiveShadow = false; }); this.beam.visible = this.ring.visible = false;
  }
  private arrow(index: number, x: number, y: number, z: number, ux: number, uz: number, wide: boolean) {
    const c = this.city, scale = wide ? this.large : this.one;
    const h = c.heightAt(x,z,y+.6);
    // 跟随坡面，桥面高度以沿途采样为准。前后和左右各取一次斜率。
    const reach = scale.z*.48, side = scale.x*.4;
    const dy = c.heightAt(x+ux*reach,z+uz*reach,h+.4) - c.heightAt(x-ux*reach,z-uz*reach,h+.4);
    const bank = c.ground(x+uz*side,z-ux*side) - c.ground(x-uz*side,z+ux*side);
    const pitch = Math.abs(dy) < reach ? -Math.atan2(dy,2*reach) : 0;
    const roll = Math.abs(bank) < side && Math.abs(h-c.ground(x,z)) < .4 ? Math.atan2(bank,2*side) : 0;
    this.e.set(pitch,Math.atan2(ux,uz),roll);
    this.m.compose(this.position.set(x,h+.075,z),this.q.setFromEuler(this.e),scale);
    this.arrows.setMatrixAt(index,this.m);
    return h;
  }
  update(t: number, target: { x: number; z: number } | null, route: [number, number][], p: THREE.Vector3, wide: boolean) {
    this.bm.uniforms.uT.value = t; this.beam.visible = this.ring.visible = !!target; if (target) { const y = this.city.heightAt(target.x, target.z, this.city.ground(target.x, target.z) + 0.5) + 0.05, d = Math.hypot(target.x - p.x, target.z - p.z); this.beam.position.set(target.x, y, target.z); this.ring.position.set(target.x, y + 0.02, target.z); this.bm.uniforms.uA.value = Math.min(1, Math.max(0, (d - 3) / 14)) * 0.85; const s = Math.max(1, d / 90); this.beam.scale.set(s, 1 + d / 260, s); this.ring.scale.setScalar(1 + 0.12 * Math.sin(t * 3)); }
    let n = 0;
    if (target && route.length) {
      const gap = wide ? 9 : 4.5, far = wide ? 150 : 60;
      let s = (t*(wide ? 5 : 2.4)) % gap;
      let px = p.x, pz = p.z, acc = 0, y = p.y;
      for (const [x,z] of route) {
        const length = Math.hypot(x-px,z-pz);
        if (length < .01) continue;
        const ux = (x-px)/length, uz = (z-pz)/length;
        // 两米内的急转弯也保留一枚近身箭头，尤其是灯杆或车尾旁边。
        if (acc === 0 && !wide && length >= .72 && length < 2.4 && route.length > 1) {
          const dx = route[1][0]-x, dz = route[1][1]-z;
          if (ux*dx+uz*dz < .86*Math.hypot(dx,dz)) {
            const a = Math.min(1.55,length*.86);
            y = this.arrow(n++,px+ux*a,y,pz+uz*a,ux,uz,false);
          }
        }
        while (s < acc+length && n < 40 && s < far) {
          const a = s-acc;
          if (s > 2.2) y = this.arrow(n++,px+ux*a,y,pz+uz*a,ux,uz,wide);
          s += gap;
        }
        acc += length;
        px = x; pz = z;
        if (acc > far) break;
      }
    }
    this.arrows.count = n;
    if (n) this.arrows.instanceMatrix.needsUpdate = true;
  }
}
