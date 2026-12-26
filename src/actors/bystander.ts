// 有固定站位的剧情人物、网约车乘客也参加人车碰撞。恢复后从实际落点步行返回。
import { walkerAt } from '../world/pedestrianPhysics';
import type { Block, Traffic } from '../world/traffic';
import type { World } from '../world/world';
import { FootPath } from '../world/footPath';
import { pushBox } from '../world/collision';
import { dampAngle } from '../util/math';
import type { Human } from './humanoid';
import type { Player } from './player';
import { impactPose } from './impactPose';
import { footGround } from './walk';

export class Bystander {
  readonly body: Block;
  private home;
  private path: [number,number][] = [];
  private timer = 0;
  private paths?: FootPath;
  private returning = false;

  constructor(private h: Human) {
    const { position,rotation,scale } = h.group;
    this.home = { x:position.x,y:position.y,z:position.z,yaw:rotation.y };
    this.body = walkerAt(position,rotation.y,scale.y,.38);
  }

  reset() {
    const a = this.home;
    this.h.group.position.set(a.x,a.y,a.z);
    this.h.group.rotation.set(0,a.yaw,0);
    Object.assign(this.body,a,{ reaction:undefined,moved:false,vx:0,vz:0 });
    this.returning = false;
  }

  update(dt:number, world:World, traffic:Traffic, player:Player) {
    const { city,solids } = world, p = this.body, h = this.h, g = h.group;
    if (p.moved) {
      p.moved = false;
      this.path.length = this.timer = 0;
      this.returning = true;
    }
    if (p.reaction) {
      impactPose(h,p,city,dt);
      return true;
    }
    if (!this.returning) {
      p.yaw = g.rotation.y;
      return false;
    }
    const { x,z,yaw } = this.home;
    if (Math.hypot(x-p.x,z-p.z)<.06) {
      this.reset();
      return false;
    }
    const car = player.driving ? player.body : undefined;
    this.timer -= dt;
    // 用和普通行人相同的局部寻路绕开停车、树干和楼角。
    if (this.timer<=0) {
      this.timer = .8;
      const paths = this.paths ??= new FootPath(city,solids);
      paths.blockingCar = car && player.groundSpeed<.6 ? car : undefined;
      const goal: [number,number] = [x,z];
      this.path = paths.clear(p.x,p.z,goal,.4) ? [] : paths.bypass(p.x,p.z,goal,false) ?? [];
    }
    while (this.path.length && Math.hypot(this.path[0][0]-p.x,this.path[0][1]-p.z)<.18) this.path.shift();
    const [tx,tz] = this.path[0] ?? [x,z];
    const d = Math.hypot(tx-p.x,tz-p.z), t = Math.min(1,1.45*dt/(d||1));
    const next = {x:p.x+(tx-p.x)*t,z:p.z+(tz-p.z)*t};
    if (car && Math.abs(p.y-car.y)<1.5) pushBox(next,p.r,car.x,car.z,car.ux,car.uz,car.hl,car.hw);
    traffic.push(next,p.y,p.r);
    solids.push(next,p.y,p.r);
    city.resolve(next,p.y,p.r);
    const y = city.heightAt(next.x,next.z,p.y);
    if (Math.abs(y-p.y)>.45 || (city.wet(next.x,next.z) && !city.deckAt(next.x,next.z,y))) {
      next.x = p.x; next.z = p.z;
    } else p.y = y;
    p.vx = (next.x-p.x)/(dt||1); p.vz = (next.z-p.z)/(dt||1);
    p.x = next.x; p.z = next.z;
    const speed = Math.hypot(p.vx,p.vz);
    p.yaw = dampAngle(p.yaw ?? yaw,speed>.1 ? Math.atan2(p.vx,p.vz) : yaw,10,dt);
    g.position.set(p.x,p.y,p.z);
    g.rotation.y = p.yaw;
    h.action = 'move';
    h.update(dt,Math.min(1.45,speed),footGround(city,p,p.yaw,g.scale.y));
    return true;
  }
}
