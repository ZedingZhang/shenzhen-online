// 跟车时使用同一帧的快照。路口汇流时比较双方到达交点的时间，最后再核对实际要走的一步。
import { boxContact, sweptBoxes, Contact, type Box } from './collision';
import { TRAFFIC_SIZE } from './vehicleSize';
import type { Block, Car } from './traffic';
import { VehicleBody, VehicleContacts } from './vehiclePhysics';
import type { At } from './nav';
import type { Solids } from './solids';
import { Surf, type City } from './city';

export interface Maneuver {
  left: number;
  curve: number;
  sign: number;
}

export class TrafficGaps {
  private a: Box = {x:0,z:0,ux:0,uz:1,hl:0,hw:0};
  private b: Box = {...this.a};
  private planned = new Set<Car>();
  lead = Infinity;
  speed = 0;
  me = false;
  leader?: Car;

  begin() { this.planned.clear(); }
  moved(c:Car) { this.planned.add(c); }

  follow(c:Car, ux:number, uz:number, nearby:Block[]) {
    const [hl,hw]=TRAFFIC_SIZE[c.type];
    this.lead=Infinity;
    this.speed=0;
    this.me=false;
    this.leader=undefined;
    for (const b of nearby) {
      const p=b.car;
      if (p===c || Math.abs(c.y-b.y)>2.6) continue;
      const dx=b.x-c.x, dz=b.z-c.z, f=dx*ux+dz*uz, l=dx*uz-dz*ux;
      // 前车在同一处掉头时，车头会逐渐朝向后车。以掉头起点为准，直到倒车和最后一把都完成。
      const plan=p?.reversal;
      if (p && plan && p.e===c.e && p.dir===c.dir) {
        const distance=(plan.x-c.x)*ux+(plan.z-c.z)*uz;
        const gap=distance-hl-TRAFFIC_SIZE[p.type][0]-1.5;
        // 邻道短车的掉头点更靠前，它可能早已越过长车的起点，仍挡在长车的倒车弧上。
        if ((distance>-.5 || p.waiting===c) && gap<this.lead) {
          this.lead=gap; this.leader=p; this.speed=0; this.me=false;
        }
        continue;
      }
      if (f<=0) continue;
      let gap=f-hl-b.r, speed=Math.max(0,b.vx*ux+b.vz*uz);
      if (!p) {
        if (Math.abs(l)>hw+b.r+.22+f*.02) continue;
      } else {
        const [length,width]=TRAFFIC_SIZE[p.type];
        const vx=Math.sin(p.yaw), vz=Math.cos(p.yaw), dot=vx*ux+vz*uz, cross=ux*vz-uz*vx;
        const side=Math.abs(l), aligned=hw+width;
        const swinging=p.reversal || p.next?.back || p.bend;
        // 停在横向红灯前的车不会继续向路口移动。它的实际轮廓没有伸进本车道时可以通过。
        if (Math.abs(p.v)<.4 && !p.reversal && !p.dodge &&
            side>hw+width*Math.abs(dot)+length*Math.abs(cross)+.09) continue;
        if (swinging && dot>0 && side<aligned+2.4 && Math.hypot(p.x-swinging.x,p.z-swinging.z)<11) {
          // 掉头会倒车，跟车要在车尾扫过的区域外停车。
          gap=f-hl-length-4;
          speed=0;
        } else if (side<aligned+(dot<-.65 ? .03 : .14)+Math.min(.4,Math.abs(cross)*length)) {
          gap=f-hl-length*Math.abs(dot)-width*Math.abs(cross);
          if (dot<-.65 && side>aligned && gap<.6) continue;
          // 停在交叉口外的对向车只露出一点车角时，慢行并借本向车道的余宽通过。
          if (dot<-.9 && p.red && side>aligned-.35 && !p.reversal) speed=1.1;
          // 车头还没从转弯中回正时，沿当前航向会指向对面停止线。若对方停在回程车道，
          // 按出口方向量横距，允许继续沿弧线低速驶出。每步仍核对两车四角。
          if (p.red && !swinging && !p.dodge && Math.abs(p.v)<.2 && p.e===c.e && p.dir!==c.dir &&
              dot<0 && Math.abs(dx*vz-dz*vx)>aligned+.3) {
            gap=Math.max(gap,2.75);
            speed=0;
          }
        } else {
          if (Math.abs(cross)<.05 || p.v<.4) continue;
          const a1=(dx*vz-dz*vx)/cross, b1=l/cross;
          if (a1<0 || b1<0 || a1>hl+3+Math.max(7,c.v*2.3) || b1>length+3+Math.max(7,p.v*2.3)) continue;
          const ta=(a1-hl)/Math.max(2,c.v), tb=(b1-length)/Math.max(2,p.v);
          if (tb-ta>1.4 || ta-tb>2.3) continue;
          if (tb>ta+.18 || (Math.abs(ta-tb)<=.18 && p.seed>c.seed)) continue;
          gap=a1-hl-width;
          speed=0;
        }
      }
      if (gap<this.lead) {
        this.lead=gap;
        this.speed=speed;
        this.me=!!b.me;
        this.leader=p;
      }
    }
    return this;
  }

  private test = new VehicleBody();
  private walls = new VehicleContacts();
  private contact = new Contact();
  queued(c:Car) {
    // 只看真实的停止线或玩家拦车。互相等待的闭环不能把旧红灯无限传下去。
    let p:Car|undefined=c;
    for (let i=0;i<18 && p?.on && p.v<.5;i++) {
      if (p.red) return true;
      if (!p.waiting || Math.cos(p.yaw-p.waiting.yaw)<.65) break;
      p=p.waiting;
      if (p===c) break;
    }
    return false;
  }
  /** 两辆车在狭窄路口互相挡住时，只沿已经用车身四角试过的短弧慢行。
   * 优先让已经驶入路口的车继续，无法前进才倒车给另一辆让出空间。 */
  resolve(c:Car,p:Car,wish:number,nearby:Block[],city:City,solids?:Solids,backing=false,aim?:At) {
    if (!p.on || p.fallen || p.dodge || Math.abs(p.v)>.45) return;
    const ux=Math.sin(c.yaw),uz=Math.cos(c.yaw), vx=Math.sin(p.yaw),vz=Math.cos(p.yaw);
    const x=p.x-c.x, z=p.z-c.z, dot=ux*vx+uz*vz;
    const forward=ux*x+uz*z, side=x*uz-z*ux;
    // 同向车换挡或起步时会短暂停住。此时前挪会占住它下一段圆弧，尤其是公交的车尾。
    // 只有车身已挡住它时才退让，其他车在掉头区外等候。
    if (p.reversal && c.e===p.e && c.dir===p.dir) {
      if (p.waiting!==c && !backing) return;
      backing=true;
    }
    if (!backing && p.red && dot>.5) return;
    if (!backing && p.waiting!==c && !p.reversal) {
      let q=p.waiting;
      for (let i=0;i<12 && q && q!==c;i++) q=q.waiting;
      if (q!==c && (c.stuck<3 || (dot>.75 && forward>0))) return;
    }
    const limit=c.type==='bus' ? .17 : c.type==='van' ? .23 : c.type==='scooter' ? .5 : .29;
    const away=side>0 ? -limit : limit;
    const before=aim ? Math.hypot(aim.x-c.x,aim.z-c.z) : 0;
    const aligned=aim ? ((aim.x-c.x)*ux+(aim.z-c.z)*uz)/Math.max(.1,before) : 1;
    const outside=city.roadHeight(c.x,c.z,c.y)===null && city.surface(c.x,c.z)!==Surf.Road;
    // 窄路会车时，车心暂时还在路面内，车头可能已经指向路树或临停车的后面。
    const [hl,hw]=TRAFFIC_SIZE[c.type];
    const passing=aim && p.e===c.e && p.dir!==c.dir && ux*aim.ux+uz*aim.uz>.9;
    const trial=(sign:number,k:number)=>{
      let x=c.x,z=c.z;
      // 起步时一帧只走几毫米。若首个 10 厘米采样点已越过相邻车角，直接采用这条弧会一直原地重试。
      for (let i=0;i<=24;i++) {
        const step=sign*(i===0 ? .005 : i===1 ? .095 : .1);
        const a=c.yaw+k*sign*(i ? i*.1 : .005);
        x+=Math.sin(a)*step;
        z+=Math.cos(a)*step;
        const h=city.roadHeight(x,z,c.y);
        if (Math.abs((h ?? city.ground(x,z))-c.y)>.48 || (h===null && city.wet(x,z))) return i-1;
        if (i>2 && !(i%3)) {
          // 已被挤到路缘的车仍然要能退回去。向前脱困时，车头不能越转越偏离出口。
          if (!outside && h===null && city.raster.has(city.tileOf(x,z)) && city.surface(x,z)!==Surf.Road) return i-1;
          if (aim && sign>0) {
            const dx=aim.x-x,dz=aim.z-z,d=Math.hypot(dx,dz);
            if (passing) {
              const nose=dz*aim.ux-dx*aim.uz-c.off+hl*(Math.sin(a)*aim.uz-Math.cos(a)*aim.ux);
              if (Math.abs(nose)+hw>c.e.r.w/2+.15) return i-1;
            }
            if (d>before+.12 || dx*Math.sin(a)+dz*Math.cos(a)<d*(Math.min(.65,aligned)-.14)) return i-1;
          }
        }
        const b=this.test.setTraffic(c.type,{x,y:c.y,z},a,0);
        const pad=i ? .015 : .002;
        b.hl+=pad; b.hw+=pad;
        if (solids?.vehicleContact(b,this.contact) || this.walls.wallContact(b,city,this.contact,false)) return i-1;
        for (const q of nearby) {
          const car=q.car;
          if (car===c || Math.abs(q.y-c.y)>2) continue;
          if (!car) {
            const dx=q.x-x,dz=q.z-z;
            if (Math.abs(dx*b.ux+dz*b.uz)<b.hl+q.r+.1 && Math.abs(dx*b.uz-dz*b.ux)<b.hw+q.r+.1) return i-1;
            continue;
          }
          const peer=this.b;
          [peer.hl,peer.hw]=TRAFFIC_SIZE[car.type];
          peer.ux=Math.sin(car.yaw);peer.uz=Math.cos(car.yaw);
          peer.x=car.x;peer.z=car.z;
          if (boxContact(b,peer)) return i-1;
        }
      }
      return 24;
    };
    for (const sign of backing ? [-1] : [1,-1]) {
      const candidates=sign>0 ? [wish,0,away*.4,away,-away*.4] : [0,-away*.4,away*.4,-away,away];
      let n=0,k=0;
      for (const a of candidates) {
        const result=trial(sign,a);
        if (result>n) { n=result; k=a; }
        if (n===24) break;
      }
      if (n>=(sign>0 ? 12 : 6)) return {left:Math.min(sign>0 ? 2.25 : 1.6,n*.1-.05),curve:k,sign};
    }
    // 车头互相顶住时，第一辆也可能没有倒车距离。让紧跟的后车依次留出空隙。
    if (backing || p.waiting===c || p.reversal) {
      for (const {car:r} of nearby) {
        if (!r || r===p || r===c || r.dodge || r.fallen || Math.abs(r.v)>.25 ||
            Math.abs(r.y-c.y)>1.6 || Math.cos(r.yaw-c.yaw)<.55) continue;
        const dx=r.x-c.x, dz=r.z-c.z, f=-(dx*ux+dz*uz);
        const [hl,hw]=TRAFFIC_SIZE[c.type], [l,w]=TRAFFIC_SIZE[r.type];
        if (f>hl && f<hl+l+2 && Math.abs(dx*uz-dz*ux)<hw+w+.4) r.makeRoom=c;
      }
    }
  }

  /** 两车都在转弯时只看前方距离不够。先核对车尾转过的位置，再核对车辆推进后的位置。
   * 已处理的近车还在等待物理步，远车则已经移动。不会改写碰撞产生的冲量。 */
  blocked(c:Car,nearby:Block[],yaw:number,dx:number,dz:number,dt:number,margin=.035) {
    const a=this.a, b=this.b;
    [a.hl,a.hw]=TRAFFIC_SIZE[c.type];
    a.ux=Math.sin(yaw); a.uz=Math.cos(yaw);
    for (const other of nearby) {
      const p=other.car;
      if (!p || p===c || !p.on || Math.abs(other.y-c.y)>2) continue;
      [b.hl,b.hw]=TRAFFIC_SIZE[p.type];
      const reach=a.hl+a.hw+b.hl+b.hw+2;
      if (Math.abs(other.x-c.x)>reach || Math.abs(other.z-c.z)>reach) continue;
      b.ux=Math.sin(p.yaw); b.uz=Math.cos(p.yaw);
      b.x=other.x; b.z=other.z;
      a.x=c.x; a.z=c.z;
      const moved=this.planned.has(p);
      const bx=moved ? p.x+(p.body?.vx ?? 0)*dt : b.x;
      const bz=moved ? p.z+(p.body?.vz ?? 0)*dt : b.z;
      if (sweptBoxes(a,b,dx-(bx-b.x),dz-(bz-b.z))) return p;
      // 额外的舒适间距只用于终点，不妨碍倒车脱困。
      a.x+=dx; a.z+=dz;
      b.x=bx; b.z=bz;
      a.hl+=margin; a.hw+=margin;
      if (boxContact(a,b)) return p;
      a.hl-=margin; a.hw-=margin;
    }
  }
}
