/** 地图生成、碰撞和模型共用，以米为单位。此文件也供地图工作线程使用。 */
export type CarType = 'sedan' | 'suv' | 'taxi' | 'bus' | 'van' | 'scooter';
export const CAR_SIZE: Record<CarType,[halfLength:number,halfWidth:number,height:number]> = {
  sedan: [2.38,.93,1.48],
  suv: [2.4,.97,1.7],
  taxi: [2.32,.92,1.66],
  bus: [5.3,1.26,3.15],
  van: [2.7,.98,2.1],
  scooter: [.9,.32,1.2],
};
export const parkedType = (code: number) => code < 560 ? 'sedan' : code < 920 ? 'suv' : 'van';
