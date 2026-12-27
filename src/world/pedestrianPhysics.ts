// 车与行人共用 120 Hz 物理步。x/y/z 保持脚下所在道路层，骨盆的世界高度单独积分。
import { clamp, damp, dampAngle, smooth } from '../util/math';
import { unbalance } from './riderPhysics';
import { outsideMap, type City } from './city';
import { panelInset } from './damage';
import { circleContact, Contact, type Box } from './collision';
import type { Solids } from './solids';
import type { VehicleBody } from './vehiclePhysics';

export interface Walker {
  x: number; y: number; z: number; r: number; vx: number; vz: number;
  yaw?: number; scale?: number; reaction?: Reaction; moved?: boolean;
  /** 普通跳跃中接触车辆时，保留脚底离路面的高度和竖直速度。 */
  jumpHeight?: number; jumpSpeed?: number;
}

export function walkerAt(p: {x:number; y:number; z:number}, yaw:number, scale:number, r=.36) {
  return { walker:true, x:p.x, y:p.y, z:p.z, r, vx:0, vz:0, yaw, scale };
}

type CarSurface = Box & { y:number; height:number };

export interface Reaction {
  kind: 'stumble' | 'fall' | 'launch';
  age: number; strength: number; hip: number; vy: number;
  heading: number; tilt: number; tiltRate: number; spin: number;
  grounded: boolean; down: number; rest: number; rise: number;
  last: VehicleBody; separated: number; side: number;
  above?: CarSurface; support?: CarSurface; partner?: Walker;
}

// 直立时脚底、倒地时躯干接地。肩部、手肘和膝盖的净空在骨骼层进一步校正。
export function hipClearance(r: Reaction, scale: number) {
  return scale*(.17+.76*Math.abs(Math.cos(r.tilt)));
}

function strike(p: Walker, a: VehicleBody, q: Contact, closing: number, slip: number) {
  // q 的法线朝车内。使用接触点相对车心的力臂，转向时角速度也会带动车角。
  const nx = -q.nx, nz = -q.nz, rx = q.x-a.x, rz = q.z-a.z;
  const scale = p.scale ?? 1, invMass = 1/(68*scale*scale);
  const arm = rz*nx-rx*nz, tangentArm = rz*nz+rx*nx;
  const k = invMass+a.invMass;
  const normal = 1.06*closing/(k+arm*arm*a.invInertia);
  // 圆弧保险杠在偏心碰撞时会把人带向近侧。擦碰的切向冲量受摩擦锥限制。
  const front = nx*a.ux+nz*a.uz, offset = clamp((rx*a.uz-rz*a.ux)/a.hw,-1,1);
  const shear = (slip-normal*arm*tangentArm*a.invInertia)/(k+tangentArm*tangentArm*a.invInertia);
  const tangent = clamp(.38*shear+normal*.2*offset*front,-.32*normal,.32*normal);
  const jx = nx*normal+nz*tangent, jz = nz*normal-nx*tangent;
  p.vx += jx*invMass; p.vz += jz*invMass;
  a.vx -= jx*a.invMass; a.vz -= jz*a.invMass;
  a.omega = clamp(a.omega-(arm*normal+tangentArm*tangent)*a.invInertia,-2.8,2.8);

  if (a.rider) {
    unbalance(a,q,-jx*a.invMass,-jz*a.invMass,closing,undefined,true);
    const r = a.rider.reaction;
    if (r && r.kind!=='stumble' && !r.partner) r.partner = p;
  } else a.damageAt(q,closing,normal*a.invMass,.62);
  const strength = normal*invMass;
  // 已经倒下的人再次受力时，保留当前身体朝向和离地高度，轻推只让身体滑动。
  const old = p.reaction;
  const tumbling = old && old.kind!=='stumble' && old.tilt>.25;
  const height = old ? 0 : p.jumpHeight ?? 0;
  // 前轮撞到小腿会绊倒路人，但轻车传递的动量较少，腾空高度也相应较低。
  const trip = a.rider && closing>7.6 && strength>4.75;
  const kind = strength>=8.6 || trip ? 'launch' : strength>=(a.rider ? 2.65 : 3.1) || tumbling || height>.08 ? 'fall' : 'stumble';
  const launch = kind === 'launch';
  // 低矮的车头先扫到腿，腾空时上身向来车一侧翻。高车头的水平推力占比更大。
  const lift = clamp((2.5-a.height)*.54,.15,.64)*Math.abs(front);
  const side = Math.sign(Math.abs(offset)>.06 ? offset : p.vx*a.uz-p.vz*a.ux) || 1;
  const airborne = height>0 ? p.jumpSpeed ?? 0 : 0;
  const upward = launch ? Math.max(airborne,clamp(strength*(.17+.27*lift),a.rider ? 1.25 : 2.1,6.6)) : airborne;
  p.reaction = {
    kind, strength, age:0, hip:old?.hip ?? p.y+height+.93*scale,
    vy:tumbling && !launch ? old.vy : upward,
    heading:tumbling ? old.heading : Math.atan2(jx,jz)+(launch && lift>.3 ? Math.PI : 0),
    tilt:old?.tilt ?? 0, tiltRate:clamp(1.1+strength*.24,launch ? 3.2 : 1.2,5.4),
    spin:clamp((tangent*invMass*.65+arm*strength*.1),-3.6,3.6),
    grounded:false, down:tumbling && !launch ? old.down : 0,
    rest:0, rise:0, last:a, separated:0, side,
  };
  a.pedestrianHit = Math.max(a.pedestrianHit,strength);
}

// 倒地后沿躯干增加头脚两端的采样。车辆与墙体使用同一条胶囊的轮廓。
const tip = new Contact(), surfaceContact = new Contact();
export function walkerContact(a: Box, p: Walker, q: Contact) {
  let found = circleContact(a,p.x,p.z,p.r,q);
  const r = p.reaction;
  if (!r || r.kind==='stumble') return found;
  const span = .68*(p.scale ?? 1)*Math.sin(r.tilt);
  for (let sign=-1;sign<=1;sign+=2) {
    const x = p.x+sign*span*Math.sin(r.heading), z = p.z+sign*span*Math.cos(r.heading);
    if (circleContact(a,x,z,.22,tip) && (!found || tip.depth>q.depth)) {
      Object.assign(q,tip);
      found = true;
    }
  }
  return found;
}

// 在引擎盖与车顶之间连续过渡。已经从上方越过车头时，高一些的车顶也只能从下方托住人。
function overCar(a: CarSurface, p: Walker, r: Reaction) {
  const dx = p.x-a.x, dz = p.z-a.z, f = dx*a.ux+dz*a.uz;
  const inset = a.damage ? panelInset(a.damage,f>0 ? 0 : 1,dx*a.uz-dz*a.ux,a.hw) : 0;
  const along = Math.abs(f)/(a.hl-inset);
  const top = a.y+a.height*(1-.48*smooth(.4,.88,along));
  const base = r.hip-hipClearance(r,p.scale ?? 1);
  if (base<top && r.above!==a && !(r.last===a && base>top-.13 && r.vy<0)) return false;
  r.above = a;
  if (base<=top) {
    r.hip += top-base;
    r.vy = Math.max(0,r.vy);
    r.support = a;
  }
  return true;
}

const end = {x:0,z:0};
function obstructed(p: Walker, city: City, solids: Solids | undefined) {
  const r = p.reaction;
  const base = r ? Math.max(p.y,r.hip-hipClearance(r,p.scale ?? 1)) : p.y;
  const height = r && r.tilt>1 ? .55 : 1.7;
  const above = (s: CarSurface) => !!r && r.kind!=='stumble' && Math.abs(s.y-p.y)<1.5 &&
    walkerContact(s,p,surfaceContact) && overCar(s,p,r);
  let blocked = city.resolve(p,base,p.r,height);
  if (solids?.push(p,base,p.r,above)) blocked = true;
  if (r && r.kind!=='stumble' && r.tilt>.25) {
    const span = .68*(p.scale ?? 1)*Math.sin(r.tilt);
    for (let sign=-1;sign<=1;sign+=2) {
      const x = p.x+sign*span*Math.sin(r.heading), z = p.z+sign*span*Math.cos(r.heading);
      end.x=x; end.z=z;
      if (city.resolve(end,base,.22,height) || solids?.push(end,base,.22,above)) {
        p.x += end.x-x; p.z += end.z-z;
        blocked = true;
      }
    }
  }
  return blocked;
}

// 限制在当前道路层。碰撞分离和自由运动都要更新脚下高度，尤其是上坡撞击的第一帧。
function followGround(p: Walker, city: City, x: number, z: number) {
  const surface = city.heightAt(p.x,p.z,p.y);
  if (outsideMap(city,p.x,p.z) || Math.abs(surface-p.y)>1.05 || (city.wet(p.x,p.z) && !city.deckAt(p.x,p.z,p.y))) {
    p.x = x; p.z = z;
    p.vx *= -.12; p.vz *= -.12;
    return false;
  }
  p.y = surface;
  return true;
}

/** 脱座后骑手可能追上踉跄的行人。只检查这一对头、髋和脚的接触，不遍历整个人群。 */
export function separateRider(a: Walker, b: Walker, dt: number, city: City, solids?: Solids) {
  const r = a.reaction!, s = b.reaction;
  if (Math.abs(a.x-b.x)>2.3 || Math.abs(a.z-b.z)>2.3 || Math.abs(a.y-b.y)>1.5) return;
  const sa = a.scale ?? 1, sb = b.scale ?? 1;
  const span = .68*sa*Math.sin(r.tilt), h = .68*sa*Math.cos(r.tilt);
  const ax = span*Math.sin(r.heading), az = span*Math.cos(r.heading);
  const fallen = s && s.kind!=='stumble';
  const reach = fallen ? .68*sb*Math.sin(s.tilt) : 0;
  const bx = reach*Math.sin(s?.heading ?? 0), bz = reach*Math.cos(s?.heading ?? 0);
  const k = fallen ? .68*sb*Math.cos(s.tilt) : 0;
  let nx=0, nz=0, depth=0;
  for (let i=-1;i<=1;i++) for (let j=fallen ? -1 : 0;j<=(fallen ? 1 : 0);j++) {
    const y = r.hip+i*h;
    const dy = fallen ? y-s.hip-j*k : y-clamp(y,b.y,b.y+1.7*sb);
    const radius = (i ? .22 : a.r)+(j ? .22 : b.r);
    if (Math.abs(dy)>=radius) continue;
    const dx = a.x-b.x+i*ax-j*bx, dz = a.z-b.z+i*az-j*bz;
    const distance = Math.hypot(dx,dz), overlap = Math.sqrt(radius*radius-dy*dy)-distance;
    if (distance<.00001 || overlap<=depth) continue;
    nx=dx/distance; nz=dz/distance; depth=overlap;
  }
  if (!depth) return;
  const share = s ? sb*sb/(sa*sa+sb*sb) : 1;
  const inward = Math.max(0,(b.vx-a.vx)*nx+(b.vz-a.vz)*nz);
  const move = (p:Walker, weight:number) => {
    const {x,y,z} = p;
    p.x += nx*weight*Math.min(depth,5*dt);
    p.z += nz*weight*Math.min(depth,5*dt);
    p.vx += nx*weight*inward; p.vz += nz*weight*inward;
    obstructed(p,city,solids);
    followGround(p,city,x,z);
    const t = p.reaction!;
    if (t.grounded || t.rise || t.kind==='stumble') t.hip += p.y-y;
  };
  move(a,share);
  if (s) move(b,share-1);
}

// 用相对运动回溯第一次接触的法线，避免高速掠过圆角时把正面冲量误算成侧擦。
function firstContact(a: VehicleBody, p: Walker, q: Contact, dt: number) {
  const dx = (a.vx+(q.z-a.z)*a.omega-p.vx)*dt;
  const dz = (a.vz-(q.x-a.x)*a.omega-p.vz)*dt;
  if (circleContact(a,p.x+dx,p.z+dz,p.r,surfaceContact)) return q;
  let lo = 0, hi = 1;
  for (let i=0;i<7;i++) {
    const t = (lo+hi)*.5;
    if (circleContact(a,p.x+dx*t,p.z+dz*t,p.r,surfaceContact)) lo = t;
    else hi = t;
  }
  circleContact(a,p.x+dx*lo,p.z+dz*lo,p.r,surfaceContact);
  return surfaceContact;
}

/** 返回仍需再次解算的接触。行人碰静止的车、沿车身平行走、两者已经分离都不触发撞击。 */
export function hitWalker(a: VehicleBody, p: Walker, q: Contact, dt: number, city: City, solids?: Solids) {
  let r = p.reaction;
  if (a.lift && a.y+a.lift>(r ? r.hip+hipClearance(r,p.scale ?? 1) : p.y+1.73*(p.scale ?? 1))) return false;
  if (Math.abs(a.y-p.y)>1.5 || (!r && p.y+(p.jumpHeight ?? 0)>a.y+a.height) || !walkerContact(a,p,q)) return false;
  if (r && r.kind!=='stumble' && overCar(a,p,r)) return false;
  // 脱座时已结算过同一场事故。车架从旁边滑过时不再给刚撞到的行人第二次冲量。
  const contact = r ? q : firstContact(a,p,q,dt);
  const ux = a.vx+(contact.z-a.z)*a.omega, uz = a.vz-(contact.x-a.x)*a.omega;
  const dx = ux-p.vx, dz = uz-p.vz, closing = -dx*contact.nx-dz*contact.nz;
  const into = -ux*contact.nx-uz*contact.nz;
  const fresh = !r || ((!a.detached || r.age>.48) && (r.last!==a || (r.separated>.25 && closing>2.4)) &&
    closing>Math.max(1,r.grounded || r.rise ? 0 : r.strength*.35));
  if (fresh && into>.38 && closing>.48) {
    strike(p,a,contact,closing,dz*contact.nx-dx*contact.nz);
    r = p.reaction;
  }
  // 靠墙时车身可能只剩极小的接触修正。这时也允许行人站起来。
  if (r && r.last===a && into>.25) r.separated = 0;
  p.moved = true;
  const { x,y,z } = p;
  p.x -= q.nx*(q.depth+.001); p.z -= q.nz*(q.depth+.001);
  if (r) {
    // 持续接触只约束法向速度，不重复发射。车仍向前时由保险杠将人导向较近的一侧。
    // 双方都已经受力。用碰后的接触点速度判断是否还在挤压，轻车不能重复传递同一冲量。
    const vx = a.vx+(q.z-a.z)*a.omega, vz = a.vz-(q.x-a.x)*a.omega;
    const inward = (p.vx-vx)*q.nx+(p.vz-vz)*q.nz;
    if (inward>0) {
      const share = 1/(1+68*(p.scale ?? 1)**2*a.invMass);
      p.vx -= q.nx*inward*share; p.vz -= q.nz*inward*share;
      a.vx += q.nx*inward*(1-share); a.vz += q.nz*inward*(1-share);
    }
    if (r.age>.04 && inward>0 && Math.abs(q.nx*a.ux+q.nz*a.uz)>.7 && into>.3) {
      const lateral = r.side*(p.vx*a.uz-p.vz*a.ux);
      const deflect = clamp(1.8+.14*into-lateral,0,.7*inward+.26);
      p.vx += r.side*a.uz*deflect; p.vz -= r.side*a.ux*deflect;
    }
  }
  // 只有当墙或固定障碍确实挡住行人时才把无法分离的余量传回车身。
  const blocked = obstructed(p,city,solids);
  const valid = followGround(p,city,x,z);
  if (r && (!r.age || r.grounded || r.rise || r.kind==='stumble')) r.hip += p.y-y;
  return (!valid || blocked) && walkerContact(a,p,q);
}

/** 已受力的行人和车辆一起积分，常规行走仍由步道系统负责。 */
export function advanceWalker(p: Walker, dt: number, city: City, solids: Solids | undefined, wet: number) {
  const r = p.reaction;
  if (!r) return;
  p.moved = true;
  const scale = p.scale ?? 1;
  r.age += dt;
  r.separated += dt;

  if (r.above && !walkerContact(r.above,p,surfaceContact)) r.above = r.support = undefined;
  // 身体着车后也会卸掉翻转速度。翻平时让接触面留在原处，避免倒立滑过车顶。
  const supported = r.support && r.tilt>1.3 && r.vy<=0;
  const beforeRoll = supported ? hipClearance(r,scale) : 0;
  if (supported) r.down += dt;
  if (r.support) {
    const a = r.support, offset = (p.x-a.x)*a.uz-(p.z-a.z)*a.ux;
    const side = Math.abs(offset)>.05 ? Math.sign(offset) : r.side;
    p.vx += side*a.uz*4*dt;
    p.vz -= side*a.ux*4*dt;
    r.support = undefined;
  }
  const x = p.x, z = p.z;
  p.x += p.vx*dt; p.z += p.vz*dt;
  const tx = p.x, tz = p.z;
  if (obstructed(p,city,solids)) {
    const pushX = p.x-tx, pushZ = p.z-tz, d = Math.hypot(pushX,pushZ);
    if (d>1e-7) {
      const nx = pushX/d, nz = pushZ/d;
      const bounce = Math.max(0,-(p.vx*nx+p.vz*nz))*1.14;
      p.vx += bounce*nx; p.vz += bounce*nz;
      r.spin *= .55;
    }
  }
  followGround(p,city,x,z);

  if (r.kind === 'stumble') {
    // 小冲量由几步失衡的步伐消化，逐渐恢复对脚步的控制。
    const drag = Math.exp(-dt*(2.2+6*smooth(.22,.7,r.age)));
    p.vx *= drag; p.vz *= drag;
    r.hip = p.y+.93*scale;
    r.tilt = (.14+.09*r.strength)*Math.sin(Math.PI*clamp(r.age/.66));
    p.yaw = dampAngle(p.yaw ?? 0,Math.atan2(p.vx,p.vz),6,dt);
    // 保险杠圆角分离几毫米后仍可能再次贴上。等这一步站稳再交还控制，避免重复踉跄。
    if (r.age>.68 && r.separated>.12 && Math.hypot(p.vx,p.vz)<.26) p.reaction = undefined;
    return;
  }

  const speed = Math.hypot(p.vx,p.vz);
  if (r.rise>0) {
    r.rise = Math.min(1,r.rise+dt/1.12);
    r.tilt = Math.PI*.5*(1-smooth(.02,.84,r.rise));
    r.hip = p.y+scale*(.17+.76*smooth(.1,1,r.rise));
    if (r.rise>=1) p.reaction = undefined;
    return;
  }
  const turn = r.spin*dt;
  r.heading += turn;
  p.yaw = (p.yaw ?? 0)+turn;
  r.spin *= Math.exp(-(r.grounded || supported ? 7 : .95)*dt);
  // 离地时保留翻转的角动量，触地后转向侧卧，角速度随支撑和摩擦衰减。
  if (r.down>0) {
    r.tilt = damp(r.tilt,Math.PI*.5,14,dt);
    const facing = Math.cos(r.heading-p.yaw)>0 ? 0 : Math.PI;
    p.yaw = dampAngle(p.yaw,r.heading+facing+.18*r.side,2.8,dt);
  } else {
    if (r.kind==='fall') r.tiltRate += 7*Math.sin(r.tilt)*dt;
    else r.tiltRate *= Math.exp(-2.05*dt);
    r.tilt = Math.min(r.kind==='launch' ? 2.32 : Math.PI*.5,r.tilt+r.tiltRate*dt);
  }
  r.hip += r.vy*dt-4.905*dt*dt;
  r.vy -= 9.81*dt;
  const clearance = hipClearance(r,scale);
  if (supported) r.hip += clearance-beforeRoll;
  const floor = p.y+clearance;
  if (r.hip>floor+.25) {
    const roof = city.ceilingAt(p.x,p.z,p.y)-clearance;
    if (r.hip>roof && r.vy>0) { r.hip = Math.max(floor,roof); r.vy *= -.18; }
  }
  if (r.hip <= floor) {
    const impact = Math.max(0,-r.vy);
    r.hip = floor;
    r.vy = impact>3 ? impact*.14 : 0;
    r.grounded = r.tilt>1.4;
    if (r.grounded) { r.down += dt; r.tiltRate = 0; }
    if (r.grounded && impact>1) {
      const remaining = clamp(1-.06*impact,.46,.94);
      p.vx *= remaining; p.vz *= remaining;
    }
  } else r.grounded = false;

  // 空中只受气阻，落地后由动摩擦消耗速度，湿路的滑移距离更长。
  const drag = r.grounded ? Math.max(0,1-(7-2.35*wet)*dt/Math.max(.001,speed)) : Math.exp(-.28*dt);
  p.vx *= drag; p.vz *= drag;
  if (r.grounded && speed<.12 && r.separated>.18) {
    r.rest += dt;
    if (r.rest>.36+.034*Math.min(18,r.strength)) r.rise = dt/1.12;
  } else r.rest = 0;
}
