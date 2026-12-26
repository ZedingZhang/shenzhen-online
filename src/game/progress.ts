import { QUESTS, type Quest } from './data';
import { WEEK, isWork, points, weekday, type Save } from './state';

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

/** 时间按 HUD 的整分钟判断。面试和上班各限每天一次，周末顺延到周一。 */
export function officeHours(s: Pick<Save,'day'|'hour'|'office'|'flags'>) {
  const work = !!s.office;
  const minute = Math.floor(s.hour*60+1e-6);
  const done = (work ? s.office!.last : s.flags.fail) === s.day;
  const begin = work ? 510 : 540, end = work ? 660 : 1080;
  let day = s.day + (done || minute > end ? 1 : 0);
  for (let i=0; i<2 && !isWork(day); i++) day++;
  const when = day === s.day ? '今天' : day === s.day+1 ? '明天' : WEEK[weekday(day)];
  const hours = when + (work ? ' 8:30–11:00' : ' 9:00–18:00');
  const open = day === s.day && minute >= begin;
  const action = work ? '打卡' : '面试';
  const note = done ? (work ? '今天已下班，' : '今天已面试，') : '';
  return { open, hours, message: `${note}${hours} 可以${action}` };
}

/** 手机和任务栏按同一份进度提示下一步。见阿强前完成的订单仍计入收入和积分。 */
export function currentQuest(s: Save): Quest | undefined {
  const q = QUESTS[s.quest];
  switch (s.quest) {
    case 3:
      if (!s.flags.aqiang) return q;
      return { ...q, step:`外卖已送达 ${deliveries(s)} / 2 单`, tip:'Tab 打开手机接单，按 E 取餐和送达。' };
    case 4:
      return { ...q, step:`${officeHours(s).hours} 去鹏汐科技面试`, tip:'在公司门口按 E，面试需要一小时。' };
    case 5:
      return { ...q, step:`${officeHours(s).hours} 到公司打卡`, tip:'在公司门口按 E，完成第一天的工作。' };
    case 8: return { ...q, step:`已打卡 ${visits(s)} / 5 处景点` };
    case 10: return { ...q, step:`存够一万元，还差 ¥${Math.max(0,10000-s.money).toLocaleString('zh-CN')}` };
    case 11: return { ...q, step:`入户积分 ${score(s)} / 100 分` };
    default: return q;
  }
}
