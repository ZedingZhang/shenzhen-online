import * as THREE from 'three';
import { GLYPHS } from './plates';

// 用窄体笔画绘制字符。游戏在没有中文字库的手机上也能画出同样的“粤 B”。
const strokes: Record<string,string> = {
  '0':'M13 4H31L40 13V77L31 86H13L4 77V13Z',
  '1':'M8 19L22 4H25V86M9 86H41',
  '2':'M4 22V13L13 4H31L40 13V32L4 73V86H44',
  '3':'M4 20V13L13 4H31L40 13V35L31 44H15M31 44L40 53V77L31 86H13L4 77V69',
  '4':'M32 90V4H29L4 54V61H44',
  '5':'M43 4H6V41L15 36H31L40 45V77L31 86H13L4 77V70',
  '6':'M40 20V13L31 4H13L4 13V77L13 86H31L40 77V51L31 42H14L4 52',
  '7':'M3 18V4H40V14L16 89',
  '8':'M13 44L4 35V13L13 4H31L40 13V35L31 44ZM13 44L4 53V77L13 86H31L40 77V53L31 44',
  '9':'M4 70V77L13 86H31L40 77V13L31 4H13L4 13V39L13 48H30L40 38',
  A:'M4 89L20 4H24L40 89M9 61H35',
  B:'M4 44V4H30L39 13V35L30 44H4M30 44L40 54V76L30 86H4V44',
  C:'M40 25V13L31 4H13L4 13V77L13 86H31L40 77V65',
  D:'M4 4H26L40 18V72L26 86H4Z',
  E:'M43 4H4V86H43M4 44H36', F:'M43 4H4V90M4 44H36',
  G:'M40 23V13L31 4H13L4 13V77L13 86H31L40 77V48H23',
  H:'M4 0V90M40 0V90M4 44H40', J:'M40 0V77L31 86H13L4 77V62',
  K:'M4 0V90M40 2L4 52M18 33L40 88', L:'M4 0V86H44',
  M:'M4 90V4H6L22 52L38 4H40V90', N:'M4 90V4H6L38 86H40V0',
  P:'M4 90V4H30L40 14V39L30 49H4',
  R:'M4 90V4H30L40 14V38L30 48H4M20 48L40 89',
  S:'M40 21V13L31 4H13L4 13V32L40 58V77L31 86H13L4 77V69',
  T:'M0 4H44M22 4V90', U:'M4 0V77L13 86H31L40 77V0',
  V:'M4 1L20 86H24L40 1', W:'M4 0L9 86H11L22 47L33 86H35L40 0',
  X:'M4 2L40 88M40 2L4 88', Z:'M1 4H40V10L4 80V86H43',
};
function glyph(c:CanvasRenderingContext2D, ch:string, x:number, y:number, ink:string) {
  c.save();
  c.translate(x-22,y-45);
  c.strokeStyle = ink;
  c.lineJoin = 'round';
  c.lineWidth = 9;
  c.stroke(new Path2D(strokes[ch]));
  c.restore();
}

const province = 'M24 1L20 11M4 11H40V54H4ZM22 16V49M9 32H35M12 19L16 27M32 19L28 27M22 32L10 47M22 32L34 47M0 63H44M12 63L9 74H38L36 83Q35 87 30 87H22';

function badge(c:CanvasRenderingContext2D, x:number) {
  c.save();
  c.translate(x,70);
  c.fillStyle = '#139a60';
  c.beginPath();
  c.arc(0,0,11,0,Math.PI*2);
  c.fill();
  c.fillStyle = '#e5fbe7';
  c.fill(new Path2D('M1 -3H9V0Q9 4 5 4H4Q1 4 1 0Z'));
  for (const u of [2.5,6.2]) c.fillRect(u,-6,1.5,4);
  c.fillRect(4,3,1.7,5.5);
  for (const [i,color] of ['#ffe33e','#57eaca','#4f9ef6'].entries()) {
    c.fillStyle = color;
    c.fillRect(-8,-5+i*4,i===1?6:8,2.2);
  }
  c.restore();
}

function blank(c:CanvasRenderingContext2D, style:number) {
  const blue = style===0, width = blue ? 440 : 480;
  const ink = blue ? '#fcfcf8' : '#0c1614';
  c.save();
  c.translate(12,7+style*224);
  c.scale(1.5,1.5);
  const path = (d:number) => {
    c.beginPath();
    c.roundRect(d,d,width-2*d,140-2*d,Math.max(2,10-d));
  };
  path(0);
  c.clip();
  const g = c.createLinearGradient(0,0,0,140);
  g.addColorStop(0,blue ? '#0b43ab' : '#f5faf0');
  g.addColorStop(.35,blue ? '#1557cd' : '#c5f2c9');
  g.addColorStop(1,blue ? '#1045b6' : '#35ca68');
  c.fillStyle = g;
  c.fillRect(0,0,width,140);
  if (style===2) {
    c.fillStyle = '#31c663'; c.fillRect(0,0,width,140);
    c.fillStyle = '#ffd13f'; c.fillRect(0,0,122,140);
  }
  // 辊压边框、立体字的暗边、四个固封帽。
  for (const [d,line,color] of [[1,2,'#ffffffa8'],[5,3.5,ink],[8,1,'#19324555']] as const) {
    path(d); c.lineWidth = line; c.strokeStyle = color; c.stroke();
  }
  c.save();
  c.shadowOffsetY = 2;
  c.shadowColor = '#10203690';
  c.save();
  c.translate(blue ? 19 : 15,25);
  c.strokeStyle = ink;
  c.lineWidth = 5;
  c.lineJoin = 'round';
  c.stroke(new Path2D(province));
  c.restore();
  glyph(c,'B',blue ? 99 : 92,70,ink);
  c.restore();
  if (blue) {
    c.beginPath(); c.arc(138,70,5.6,0,Math.PI*2);
    c.fillStyle = ink; c.fill();
  } else badge(c,132);
  for (const x of [width/2-112.5,width/2+112.5]) for (const y of [13,127]) {
    const cap = c.createRadialGradient(x-2,y-3,0,x,y,9);
    cap.addColorStop(0,blue ? '#6299ee' : '#f2fff4');
    cap.addColorStop(.7,blue ? '#154aa6' : '#69bf84');
    cap.addColorStop(1,blue ? '#052366' : '#315539');
    c.beginPath(); c.arc(x,y,9,0,2*Math.PI);
    c.fillStyle = cap; c.fill();
    c.lineWidth = 1.4; c.strokeStyle = '#e6e8e3'; c.stroke();
    c.fillStyle = ink; c.fillRect(x-3,y-1,6,2);
  }
  c.restore();
}

let atlas: THREE.CanvasTexture | undefined;
export function plateAtlas() {
  if (atlas) return atlas;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;
  for (let i=0;i<3;i++) blank(ctx,i);
  // G 保存字形，R/B 分别错开 1 mm。一次采样即可得到压字的背光边和迎光边。
  ctx.fillStyle = 'black';
  ctx.fillRect(768,0,256,1024);
  ctx.globalCompositeOperation = 'lighter';
  for (let i=0;i<GLYPHS.length;i++) {
    ctx.save();
    ctx.translate(800+i%4*64,64+Math.floor(i/4)*128);
    ctx.scale(1.2,1.2);
    glyph(ctx,GLYPHS[i],0,1,'#f00');
    glyph(ctx,GLYPHS[i],0,0,'#0f0');
    glyph(ctx,GLYPHS[i],0,-1,'#00f');
    ctx.restore();
  }
  atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.flipY = false;
  atlas.anisotropy = 4;
  return atlas;
}

/** 左边三行底图，右边 4×8 字符。导数取自连续的毫米坐标，数字之间不会跳到错误的 mip 层。 */
export const PLATE_GLSL = /* glsl */ `
  varying vec3 vReg;
  uniform sampler2D uPlates;
  vec3 plateColor(vec2 uv) {
    vec3 reg = floor(vReg + .5);
    bool blue = reg.x < .5;
    vec2 mm = vec2(uv.x*(blue ? 440. : 480.), (1.-uv.y)*140.);
    vec2 dx = clamp(dFdx(mm),vec2(-9.),vec2(9.))/1024.;
    vec2 dy = clamp(dFdy(mm),vec2(-9.),vec2(9.))/1024.;
    vec2 bg = vec2(12.,7.+224.*reg.x)+mm*1.5;
    vec4 paint = textureGrad(uPlates,bg/1024.,dx*1.5,dy*1.5);
    vec3 result = mix(vec3(.016),paint.rgb,paint.a);
    float pitch = blue ? 56. : 53.;
    float column = (mm.x-(blue ? 149. : 146.))/pitch;
    if (column>=0. && column<(blue ? 5. : 6.) && abs(mm.y-70.)<52.) {
      float index = floor(column);
      float number = index<3. ? reg.y : reg.z;
      float divisor = exp2(5.*mod(index,3.));
      float letter = mod(floor(number/divisor),32.);
      vec2 center = vec2(800.+mod(letter,4.)*64.,64.+floor(letter/4.)*128.);
      vec2 off = vec2((fract(column)-.5)*pitch, mm.y-70.)*1.2;
      vec3 ink = textureGrad(uPlates,(center+clamp(off,vec2(-30.,-61.),vec2(30.,61.)))/1024.,dx*1.2,dy*1.2).rgb;
      result = mix(result,blue ? vec3(.97) : vec3(.003,.007,.005),ink.g);
      float edge = ink.b-ink.r;
      result = result*(1.+.38*min(0.,edge))+.13*max(0.,edge);
    }
    return result;
  }
`;
