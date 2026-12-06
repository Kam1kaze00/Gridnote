export const normalAngle = n => ((Math.round(n) % 360 + 540) % 360) - 180;
export function dragAngle(n, shift) {
  const near = Math.round(n / 90) * 90;
  return normalAngle(shift ? Math.round(n / 15)*15 : Math.abs(n-near)<=2 ? near : n);
}
export function center([[x,y],[w,h]]) {return [x+w/2,y+h/2]}
export function around([x,y],[cx,cy],angle) {
  const a=angle*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
  return [cx+(x-cx)*c-(y-cy)*s,cy+(x-cx)*s+(y-cy)*c];
}
export function uprightFrame(o) {
  const f=o.layoutFrame||o.frame;
  if(!o.rotation||!o.rotationAspect)return f;
  const [cx,cy]=center(f),a=o.rotation*Math.PI/180,r=o.rotationAspect;
  const h=f[1][0]/(Math.abs(Math.cos(a))*r+Math.abs(Math.sin(a))),w=r*h;
  return [[cx-w/2,cy-h/2],[w,h]];
}
export function turned(o,degrees) {
  const angle=normalAngle(degrees),delta=angle-(o.rotation||0);
  if(!delta)return o;
  const pivot=center(o.frame);
  if(o.content.ink){
    const pts=o.content.ink._0.map(p=>({...p,position:around(p.position,pivot,delta)}));
    let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
    for(const {position:[x,y],radius} of pts){l=Math.min(l,x-radius);r=Math.max(r,x+radius);t=Math.min(t,y-radius);b=Math.max(b,y+radius)}
    return {...o,frame:[[l,t],[r-l,b-t]],rotation:angle,content:{ink:{...o.content.ink,_0:pts}}};
  }
  const [w,h]=uprightFrame(o)[1],a=angle*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a)),bw=w*c+h*s,bh=w*s+h*c;
  return {...o,rotation:angle,rotationAspect:w/h,layoutFrame:null,frame:[[pivot[0]-bw/2,pivot[1]-bh/2],[bw,bh]]};
}
