// Cut-outs of the performers and the printed faces. The studio and the exports make each one at its first use. The web
// player makes them ahead of the song in a worker, with the same functions: `Cutouts` holds the finished pictures.
import { mobile } from '@pve/engine/clips';
import { clamp } from '@pve/engine/util';

export type Sheet = { start:number; fps:number; step:number; head:number; n:number; w:number; h:number; cols:number; rows:number; count:number; pages:(HTMLCanvasElement|ImageBitmap)[]; getFrame?:(i:number)=>HTMLCanvasElement|ImageBitmap; dx?:number; dy?:number };
type Picture = HTMLCanvasElement | OffscreenCanvas | ImageBitmap;
type MakeCanvas = (w:number,h:number)=>HTMLCanvasElement|OffscreenCanvas;
type Ctx = CanvasRenderingContext2D;
/** One exposure: its cell in `image`, in the units of the plate. `dx` and `dy` are pixels per unit. */
type Cell<T=CanvasImageSource> = { image:T; x:number; y:number; w:number; h:number; dx:number; dy:number };
export type Job = { cells:Cell<ImageBitmap>[] } & ({ kind:'piece'; key:string; scale:number } | { kind:'faces' });

const pen = (m:HTMLCanvasElement|OffscreenCanvas,options?:CanvasRenderingContext2DSettings) => m.getContext('2d',options) as Ctx;
const onPage:MakeCanvas = (w,h) => {
  const m=document.createElement('canvas');m.width=w;m.height=h;return m;
};
export function pageFor(s:Sheet,i:number){
  return s.getFrame?.(i) ?? s.pages[Math.floor(i/(s.cols*s.rows))]!;
}
function place(c:Ctx,{image,x,y,dx,dy}:Cell,sx:number,sy:number,w:number,h:number,tx:number,ty:number,tw:number,th:number){
  c.drawImage(image,(x+sx)*dx,(y+sy)*dy,w*dx,h*dy,tx,ty,tw,th);
}
function cellOf(s:Sheet,i:number):Cell<HTMLCanvasElement|ImageBitmap>{
  const k=i%(s.cols*s.rows);
  return {image:pageFor(s,i),x:(k%s.cols)*s.w,y:Math.floor(k/s.cols)*s.h,w:s.w,h:s.h,dx:s.dx??1,dy:s.dy??1};
}
// The printed faces are keyed from footage already in the project. The crop
// coordinates refer to a 480 x 270 view of each shot, including its chin curve.
const poses = [
  {key:'word',frame:4,x:246,y:99,path:'M178 0 H315 V111 Q298 140 280 149 Q251 201 207 147 L179 121Z'},
  {key:'intro',frame:15,x:222,y:83,path:'M149 0 H299 V132 L272 157 Q233 163 197 134 L175 138 L150 119Z'},
  {key:'wide',frame:7,x:249,y:102,path:'M175 0 H319 V124 L289 160 Q256 195 211 166 L188 149Z'},
  {key:'bass',frame:1,x:260,y:99,path:'M187 0 H332 V125 L301 160 Q268 208 213 161 L187 133Z'}
];
export const inks = [
  ['#081839','#10416c','#227e9e','#61cad3','#c3f6dc'],
  ['#290e2c','#611438','#ad3350','#fc7358','#ffe194'],
  ['#0b1232','#233973','#4369b7','#7bbdf1','#c1f7f4']
];
export function printFaces(cells:Cell[],make:MakeCanvas) {
  // Screen the highlights on a diagonal dot lattice. Bake once per renderer.
  const profiles=poses.map((o,n)=>{
    const cell=cells[n]!, canvas=make(352,392), a=pen(canvas,{willReadFrequently:true});
    a.translate(176-2*o.x,196-2*o.y);a.scale(2,2);
    a.clip(new Path2D(o.path));
    place(a,cell,0,0,cell.w,cell.h,0,0,480,270);
    const d=a.getImageData(0,0,352,392).data;
    const levels=new Int8Array(352*392);
    const opacity=new Uint8ClampedArray(352*392);
    for(let k=0;k<levels.length;k++){
      const u=4*k, r=d[u]!, g=d[u+1]!, b=d[u+2]!;
      opacity[k]=d[u+3]!*clamp((r-b+18)/25,0,1);
      if(!opacity[k])continue;
      const x=k%352,y=Math.floor(k/352);
      const dot=Math.cos((x+y)*.54)+Math.cos((x-y)*.54);
      const v=r*.27+g*.58+b*.15+dot*12;
      levels[k]=v<62?0:v<94?1:v<128?2:v<170?3:4;
    }
    canvas.width=0;
    return {opacity,levels};
  });
  return inks.map(pal=>{
    const rgb=pal.map(v=>parseInt(v.slice(1),16));
    return profiles.map(({opacity,levels})=>{
      const canvas=make(352,392),a=pen(canvas);
      const target=a.createImageData(352,392);
      const d=target.data;
      for(let k=0;k<levels.length;k++){
        const v=rgb[levels[k]!]!,u=4*k;
        d[u]=v>>16; d[u+1]=(v>>8)&255; d[u+2]=v&255; d[u+3]=opacity[k]!;
      }
      a.putImageData(target,0,0);
      const cut=make(376,416),b=pen(cut);
      for(let j=0;j<12;j++) b.drawImage(canvas,12+5*Math.cos(j*Math.PI/6),12+5*Math.sin(j*Math.PI/6));
      b.globalCompositeOperation='source-in';b.fillStyle=pal[3]!;b.fillRect(0,0,376,416);
      b.globalCompositeOperation='source-over';b.drawImage(canvas,12,12);
      canvas.width=0;
      return cut;
    });
  });
}
// One-time chroma cuts from the source cells. Preserve dark hair, mouth and
// the whites of Elmo's eyes. Outlines are expanded from the actual alpha.
export function cutOut(cell:Cell,key:string,scale:number,canvas:MakeCanvas){
  const red=key==='red', head=key==='word';
  const iw=Math.ceil((red?238:head?790:490)*scale);
  const ih=Math.ceil((red?177:head?552:318)*scale);
  const matte=canvas(iw,ih),a=pen(matte,{willReadFrequently:true});
  const cw=red?238:head?790:cell.w*.83, ch=red?177:head?552:cell.h*.956;
  place(a,cell,red?0:(cell.w-cw)/2,red?cell.h-ch:0,cw,ch,0,0,iw,ih);
  const pixels=a.getImageData(0,0,iw,ih),d=pixels.data;
  for(let y=0;y<ih;y++)for(let x=0;x<iw;x++){
    const n=(y*iw+x)*4,r=d[n]!,g=d[n+1]!,b=d[n+2]!;
    const sky=b-Math.max(.95*r,.92*g);
    let op=clamp((r-b+22)/28,0,1)*clamp((50-sky)/24,0,1);
    if(red){
      op=clamp((r-b+22)/24,0,1)*clamp((45-sky)/28,0,1);
      if(x>227*scale || x<30*scale)op=0;
    }
    d[n+3]=Math.round(255*op);
    if(op<.99)d[n+2]=Math.min(b,Math.max(r,g));
  }
  // Keep the connected performer. In particular, the intro has a single
  // fingertip at the bottom edge that should not hang in mid-air.
  const q=new Int32Array(iw*ih),active=new Uint8Array(iw*ih);
  let n=0;
  const add=(i:number)=>{
    if(active[i] || d[4*i+3]!<67)return;
    q[n++]=i;active[i]=1;
  };
  add(Math.floor(iw*.52)+Math.floor(ih*.54)*iw);
  for(let z=0;z<n;z++){
    const i=q[z]!;
    if(i>=iw)add(i-iw);
    if(i<active.length-iw)add(i+iw);
    if(i%iw>0)add(i-1);
    if(i%iw<iw-1)add(i+1);
  }
  if(n>iw*ih*.08)for(let i=0;i<active.length;i++)if(!active[i])d[i*4+3]=0;
  a.putImageData(pixels,0,0);
  const output=canvas(iw+28*scale,ih+24*scale),o=pen(output);
  const paint=canvas(output.width,output.height),b=pen(paint);
  const r=(red?4:head?4.5:7)*scale;
  for(let k=0;k<14;k++)b.drawImage(matte,14*scale+r*Math.cos(k*Math.PI/7),12*scale+r*Math.sin(k*Math.PI/7));
  b.globalCompositeOperation='source-in';b.fillStyle='#12122b';b.fillRect(0,0,paint.width,paint.height);
  o.drawImage(paint,4*scale,6*scale);b.fillStyle='#fff4d5';b.fillRect(0,0,paint.width,paint.height);
  o.drawImage(paint,0,0);o.drawImage(matte,14*scale,12*scale);
  matte.width=paint.width=0;
  return output;
}

const free = (image:Picture) => {
  if(image instanceof HTMLCanvasElement)image.width=0;
  else if(image instanceof ImageBitmap)image.close();
};
/** A cut-out that the song shows: exposure `i` of take `key`, first at `at` seconds. */
export type Cue = { key:string; i:number; at:number };
export class Cutouts {
  /** The song position. The worker makes the cut-out that shows next. */
  now = 0;
  private pieces = new Map<string,Picture>();
  private printed: Picture[][] | undefined;
  /** Pictures to make in the worker. One that exists shows an earlier version of its take until the new one is ready. */
  private todo = new Set<string>();
  private worker: Worker | undefined;
  private busy = false;
  private works = typeof Worker!=='undefined' && typeof OffscreenCanvas!=='undefined';
  private cues = new Map<string,Cue>();
  /** `changed`: a finished picture replaced one that may be on the screen. */
  constructor(private book:Record<string,Sheet>,cues:Cue[],private duration:number,private changed:()=>void){
    for(const c of cues)this.cues.set(c.key+'-'+c.i,c);
  }
  piece(key:string,i:number):Picture{
    const name=key+'-'+i, ready=this.pieces.get(name);
    if(ready)return ready;
    const image=cutOut(cellOf(this.book[key]!,i),key,this.scale(key),onPage);
    this.pieces.set(name,image);
    this.todo.delete(name);
    return image;
  }
  get faces():Picture[][]{
    if(!this.printed){
      this.printed=printFaces(this.faceCells(),onPage);
      this.todo.delete('faces');
    }
    return this.printed;
  }
  /** Take `key` has new pages. */
  renew(key:string){
    for(const [name,c] of this.cues)if(c.key===key)this.todo.add(name);
    if(poses.some(p=>p.key===key))this.todo.add('faces');
    if(!this.works)this.forget();
    else void this.next();
  }
  private scale(key:string){
    return this.book[key]!.dx ? (key==='word' ? (mobile()?0.8:1.35) : 0.5) : 1;
  }
  private faceCells(){return poses.map(p=>cellOf(this.book[p.key]!,p.frame))}
  /** Without a worker the next draw makes the pictures again. */
  private forget(){
    for(const name of this.todo){
      const image=this.pieces.get(name);
      if(image)free(image);
      this.pieces.delete(name);
    }
    if(this.todo.has('faces')){
      this.printed?.flat().forEach(free);
      this.printed=undefined;
    }
    this.todo.clear();
  }
  private upcoming(){
    const loaded=(key:string)=>!!(this.book[key]!.getFrame ?? this.book[key]!.pages);
    if(this.todo.has('faces') && poses.every(p=>loaded(p.key)))return 'faces';
    let best:string|undefined, wait=Infinity;
    for(const name of this.todo){
      const cue=this.cues.get(name);
      if(!cue)continue;
      const w=(cue.at-this.now+this.duration)%this.duration;
      if(w<wait){wait=w;best=name}
    }
    return best;
  }
  private async next(){
    if(this.busy)return;
    this.busy=true;
    try{
      for(let name=this.upcoming();name;name=this.upcoming()){
        this.todo.delete(name);
        const cue=this.cues.get(name), piece=this.pieces.get(name), printed=this.printed;
        const cells=cue?[cellOf(this.book[cue.key]!,cue.i)]:this.faceCells();
        // A copy of each cell. The page keeps drawing from the sheet.
        const copies=await Promise.all(cells.map(async v=>({...v,x:0,y:0,
          image:await createImageBitmap(v.image,v.x*v.dx,v.y*v.dy,v.w*v.dx,v.h*v.dy)})));
        const made=await this.run(cue ? {kind:'piece',cells:copies,key:cue.key,scale:this.scale(cue.key)} : {kind:'faces',cells:copies});
        if(cue ? this.pieces.get(name)!==piece : this.printed!==printed){
          // A draw could not wait and made it from the pages of now.
          made.forEach(free);
          continue;
        }
        if(cue){
          this.pieces.set(name,made[0]!);
          if(piece)free(piece);
        }else{
          const n=made.length/inks.length;
          this.printed=inks.map((_,k)=>made.slice(k*n,k*n+n));
          printed?.flat().forEach(free);
        }
        this.changed();
      }
    }catch(e){
      console.warn('Cutting the performers out on the page',e);
      this.works=false;
      for(const name of this.cues.keys())this.todo.add(name);
      this.todo.add('faces');
      this.forget();
      this.changed();
    }finally{
      this.worker?.terminate();
      this.worker=undefined;
      this.busy=false;
    }
  }
  private run(job:Job){
    const worker=this.worker??=new Worker(new URL('./cutouts.worker.ts',import.meta.url),{type:'module'});
    return new Promise<ImageBitmap[]>((resolve,reject)=>{
      // A worker may stop without an error event.
      const timer=setTimeout(()=>reject(Error('Timed out: cut-out')),15000);
      worker.onmessage=e=>{clearTimeout(timer);resolve(e.data)};
      worker.onerror=e=>{clearTimeout(timer);reject(Error(e.message||'Worker failed'))};
      worker.postMessage(job,job.cells.map(v=>v.image));
    });
  }
}
