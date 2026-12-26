import { QUESTS, type Quest } from './data';
import { points, type Save } from './state';

const deliveries = (s: Save) => Math.max(0,s.rider.n - (s.flags.aqiangN ?? 0));
const visits = (s: Save) => Object.keys(s.sights).length;
const score = (s: Save) => points(s).reduce((n,p) => n + p[1],0);

export function completed(s: Save) {
  switch (s.quest) {
    case 0: return !!s.home;
    case 1: return s.meals > 0;
    case 2: return !!s.flags.slept;
    case 3: return !!s.flags.aqiang && deliveries(s) >= 2;
    case 4: return !!s.office;
    case 5: return (s.office?.days ?? 0) >= 1;
    case 6: return !!s.sights.spring;
    case 7: return s.metro > 0;
    case 8: return visits(s) >= 5;
    case 9: return !!s.home && s.home !== 'hostel';
    case 10: return s.money >= 10000;
    case 11: return score(s) >= 100;
    case 12: return !!s.flags.hukou;
    case 13: return !!s.flags.ending;
    default: return false;
  }
}

/** 手机和任务栏按同一份进度提示下一步。见阿强前完成的订单仍计入收入和积分。 */
export function currentQuest(s: Save): Quest | undefined {
  const q = QUESTS[s.quest];
  switch (s.quest) {
    case 3:
      if (!s.flags.aqiang) return q;
      return { ...q, step:`外卖已送达 ${deliveries(s)} / 2 单`, tip:'Tab 打开手机接单，按 E 取餐和送达。' };
    case 8: return { ...q, step:`已打卡 ${visits(s)} / 5 处景点` };
    case 10: return { ...q, step:`存够一万元，还差 ¥${Math.max(0,10000-s.money).toLocaleString('zh-CN')}` };
    case 11: return { ...q, step:`入户积分 ${score(s)} / 100 分` };
    default: return q;
  }
}
