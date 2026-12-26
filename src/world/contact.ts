// 人、车与地面接触处的柔和阴影。每批只绘制一次，近处阴天和低画质下也能看清落点。
import * as THREE from 'three';

export class ContactShadows {
  readonly mesh: THREE.InstancedMesh;
  private curve: THREE.InstancedBufferAttribute;
  private transform = new THREE.Matrix4();
  private rotation = new THREE.Euler(0, 0, 0, 'YXZ');
  private scale = new THREE.Vector3();
  private eye = new THREE.Vector3();
  private count = 0;

  constructor(private capacity: number) {
    const plane = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    this.curve = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2).setUsage(THREE.DynamicDrawUsage);
    plane.setAttribute('curve', this.curve);
    this.mesh = new THREE.InstancedMesh(plane, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      vertexShader: `
        attribute vec2 curve;
        varying vec2 coord;
        varying vec2 strength;
        void main() {
          coord = uv * 2. - 1.;
          strength = curve;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.);
        }`,
      fragmentShader: `
        varying vec2 coord;
        varying vec2 strength;
        void main() {
          vec2 q = coord * coord;
          float d = mix(dot(q, vec2(1.)), dot(q, q), strength.y);
          float a = (1. - smoothstep(.015, 1., d)) * strength.x;
          gl_FragColor = vec4(.001, .001, .002, a);
        }`,
    }), capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.visible = this.mesh.frustumCulled = false;
    // 先叠加路灯光斑，再画接触阴影。夜间低画质也能辨认鞋底和车轮的落点。
    this.mesh.renderOrder = 1;
  }
  begin(eye: THREE.Vector3) {
    this.eye.copy(eye);
    this.count = 0;
  }
  add(x: number, y: number, z: number, yaw: number, pitch: number, bank: number,
      width: number, length: number, opacity = .72, box = true) {
    const d2 = (x - this.eye.x) ** 2 + (y - this.eye.y) ** 2 + (z - this.eye.z) ** 2;
    const fade = box ? 70 ** 2 : 34 ** 2;
    if (this.count >= this.capacity || d2 >= fade) return;
    const strength = opacity * Math.min(1, 2 * (1 - d2 / fade));
    this.rotation.set(pitch, yaw, bank);
    this.transform.makeRotationFromEuler(this.rotation).scale(this.scale.set(width, 1, length)).setPosition(x, y + .026, z);
    this.mesh.setMatrixAt(this.count, this.transform);
    this.curve.setXY(this.count++, strength, box ? .86 : 0);
  }
  end() {
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (!this.count) return;
    for (const attr of [this.mesh.instanceMatrix, this.curve]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, attr.itemSize * this.count);
      attr.needsUpdate = true;
    }
  }
}
