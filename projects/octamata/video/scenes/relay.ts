import { loadClips, useClips, mobile, stream } from '@pve/engine/clips';
// Part 14. Draw live source windows against the 192 BPM REAPER selection.
// Coordinates below follow the original 1280x720 plate, then scale to PVE's 1080p canvas.
import type * as THREE from 'three';
import { Layer2D, W, H, SCALE } from '@pve/engine/gl';
import { NO_FILM_POST } from '@pve/engine/post';
import { Scene, perRenderer, type Frame, type PostOverrides } from '@pve/engine/scene';
import { clamp, lerp, smoothstep } from '@pve/engine/util';
import { Cutouts, inks, pageFor, type Cue as Cutout, type Sheet } from '../cutouts';

type Ctx = CanvasRenderingContext2D;
type Note = { track:number; t:number; d:number; off:number; rate:number; pitch:number; frame:number; flip:boolean; sample:number; endFrame:number };
type Hit = { c:Note; age:number; src:number; i:number; on:boolean };
type Sign = { x:number; y:number; w:number; h:number; angle:number };
function crop(c:Ctx,s:Sheet,page:CanvasImageSource,x:number,y:number,w:number,h:number,tx:number,ty:number,tw:number,th:number){
  const dx=s.dx??1,dy=s.dy??1;
  c.drawImage(page,x*dx,y*dy,w*dx,h*dy,tx,ty,tw,th);
}
type Tracks = Record<number,Note[]>;
function noteAt(tracks:Tracks,tr:number,t:number): Hit | null {
  const notes=tracks[tr]!;
  const frame=Math.round(t*60);
  let i=notes.length-1;
  while(i>=0 && notes[i]!.frame>frame)i--;
  if(i<0)return null;
  const c=notes[i]!,age=(frame-c.frame)/60;
  return { c, age, src:c.off+c.rate*clamp(t-c.t,0,Math.max(0,c.d-.001)), i, on:frame<c.endFrame };
}
const exposure = (s:Sheet,sec:number) => Math.floor(((sec-s.head)*s.fps-s.start)/s.step+1e-5);
function leadAt(book:Record<string,Sheet>,tracks:Tracks,t:number){
  const line=noteAt(tracks,18,t)!;
  const hold=noteAt(tracks,19,t);
  const sec=!line.on && hold?.on?hold.src:line.src;
  const key=sec<12?'word':sec<30?'line':'reply';
  // A muted fill never advances the orientation or retriggers an attack.
  return {key,index:exposure(book[key]!,sec),p:line.on?snap(line,.070):0,
    accent:line.i%27,flip:line.c.flip,age:line.age};
}
// The cut-outs that the song shows, read from the score: the chord voices, the
// doubled voice, Elmo and the +1 voice, and the lead on a mirrored word.
function cutoutsOf(book:Record<string,Sheet>,tracks:Tracks){
  const found=new Map<string,Cutout>();
  const add=(key:string,id:number,at:number)=>{
    const i=clamp(id,0,book[key]!.n-1), name=key+'-'+i;
    if(!found.has(name))found.set(name,{key,i,at});
  };
  for(let n=0;n<1275;n++){
    const t=n/60;
    for(const [key,...ids] of [['intro',14,15],['wide',16,17],['red',12,13]] as const)
      for(const id of ids){
        const h=noteAt(tracks,id,t);
        if(h)add(key,exposure(book[key]!,h.src),t);
      }
    if(n>=75){
      const lead=leadAt(book,tracks,t);
      if(lead.key==='word' && lead.flip)add('word',lead.index,t);
    }
  }
  return [...found.values()];
}
const plates = perRenderer(async ctx => {
  const json = async (name:string) => {
    const res = await fetch(ctx.assets + name + '.json');
    if (!res.ok) throw new Error(name + ': HTTP ' + res.status);
    return res.json();
  };
  const [book,signs,{tracks,rise}]=await Promise.all([json('plates'),json('sign'),json('score')]) as
    [Record<string,Sheet>, Sign[], {tracks:Record<number,Note[]>;rise:[number,number][]}];
  const cuts=new Cutouts(book,cutoutsOf(book,tracks),ctx.audio.duration,()=>{stream.revision++});
  if (useClips()) {
    await loadClips((name,clip,a)=>{
      const s=book[name]!;
      if (clip.frames!==s.n) throw Error('Wrong frame count for '+name);
      // Drop the replaced canvas immediately on memory-limited browsers.
      for(const page of s.pages??[])if(page instanceof HTMLCanvasElement)page.width=0;
      s.cols=a.cols; s.rows=a.getFrame?1:Math.ceil(s.n/s.cols); s.pages=[a.canvas];
      // Native packs replace a single-frame preview with a tiled canvas.
      if(a.getFrame)s.getFrame=a.getFrame;
      else delete s.getFrame;
      s.dx=a.w/s.w; s.dy=a.h/s.h;
      cuts.renew(name);
    });
  } else for (const [name,s] of Object.entries(book)) {
    s.pages = await Promise.all(Array.from({length:s.count},async (_,k)=>{
      const image=await fetch(ctx.assets + name + '-' + k + '.jpg');
      if(!image.ok) throw new Error('Missing plate '+name+' '+k);
      return createImageBitmap(await image.blob());
    }));
    await ctx.slice();
  }
  return { book, tracks, signs, rise, cuts };
});
const beat = 60/192, bar = beat*4;
const snap = (h:Hit, tau=.076) => Math.exp(-h.age/tau);
const ink = '#160f13';
function oct(c:Ctx,w:number,h:number,k:number) {
  const x=w/2, y=h/2;
  c.beginPath();
  c.moveTo(-x+k,-y);c.lineTo(x-k,-y);c.lineTo(x,-y+k);c.lineTo(x,y-k);
  c.lineTo(x-k,y);c.lineTo(-x+k,y);c.lineTo(-x,y-k);c.lineTo(-x,-y+k);c.closePath();
}
export default class Relay extends Scene {
  private layer = new Layer2D(W,H,Math.min(1,SCALE),{gpu:!(useClips() && mobile())});
  private assets!:Awaited<ReturnType<typeof plates>>;
  override async init(){this.assets = await plates(this.ctx);}
  private note(tr:number,t:number){return noteAt(this.assets.tracks,tr,t);}
  // Crop from the exact selected exposure. Keep each crop within its cell.
  private show(c:Ctx,key:string,index:number,w:number,h:number,z=1,fx=.5,fy=.5,mirror=false) {
    const s=this.assets.book[key]!;
    const i=clamp(index,0,s.n-1);
    const k=i%(s.cols*s.rows);
    const px=(k%s.cols)*s.w, py=Math.floor(k/s.cols)*s.h;
    const scale=Math.max(w/(s.w-4),h/(s.h-4))*z;
    const sw=w/scale, sh=h/scale;
    const sx=clamp(fx*s.w-sw/2,2,s.w-sw-2),sy=clamp(fy*s.h-sh/2,2,s.h-sh-2);
    c.save();
    if(mirror)c.scale(-1,1);
    const page=pageFor(s,i);
    // Extend the empty sky above the head during the shakers' spins. This
    // keeps the nose on its pivot even when the long edge goes vertical.
    const extra=key==='perc'?Math.max(0,2-(fy*s.h-sh/2)):0;
    if(extra>0)crop(c,s,page,px+sx,py+2,sw,7,-w/2,-h/2,w,extra*scale+1);
    crop(c,s,page,px+sx,py+sy,sw,sh-extra,-w/2,-h/2+extra*scale,w,h-extra*scale);
    c.restore();
  }
  private idx(key:string,sec:number){
    return exposure(this.assets.book[key]!,sec);
  }
  // The box stays put while the selected image pivots in its own coordinates.
  // Fit the rotated footprint into one cell, even through the paired full turns.
  private inside(c:Ctx,key:string,index:number,w:number,h:number,z:number,fx:number,fy:number,flip:boolean,angle:number){
    const s=this.assets.book[key]!;
    const a=Math.abs(Math.cos(angle)),b=Math.abs(Math.sin(angle));
    const bw=w*a+h*b+1.5,bh=h*a+w*b+1.5;
    const mag=Math.max(w/(s.w-4),h/(s.h-4))*z;
    const fit=Math.max(bw/(s.w-4),bh/(s.h-4));
    c.save();
    c.beginPath();c.rect(-w/2,-h/2,w,h);c.clip();c.rotate(angle);
    this.show(c,key,index,bw,bh,Math.max(1,mag/fit),fx,fy,flip);
    c.restore();
  }
  private bed(c:Ctx,t:number){
    // t20 is the continuous print layer. A slow turn carries across every
    // instrument entrance. Only the drum transients fire the shorter rays.
    const q=t/bar, beatN=t/beat, pulse=.5+.5*Math.cos(beatN*Math.PI*2);
    const a=this.note(9,t), k=this.note(10,t), melody=this.note(18,t);
    const sn=a?snap(a,.11):0, kick=k?snap(k,.109):0;
    const which= q>=5 && q<9?1:q>=9 && q<13?2:0;
    const pal=inks[which]!,head=this.assets.cuts.faces[which]!;
    const theta=.031*Math.sin(q*Math.PI/2);
    c.save();c.translate(640,360);
    c.fillStyle=pal[0]!;c.fillRect(-640,-360,1280,720);
    c.save();c.rotate(q*Math.PI/16);
    for(let j=0;j<32;j++){
      c.rotate(Math.PI/16);
      c.fillStyle=pal[1]!;c.globalAlpha=.68;
      c.beginPath();c.moveTo(0,-136);c.lineTo(-47,-810);c.lineTo(41,-810);c.closePath();c.fill();
      if(j%2===0){
        c.fillStyle=pal[3]!;c.globalAlpha=.09+.2*sn;
        c.beginPath();c.moveTo(-10,-287);c.lineTo(-15,-774);c.lineTo(-7,-425);c.closePath();c.fill();
      }
    }
    c.restore();
    c.save();c.rotate(theta);c.scale(1.6,1);
    for(let j=0;j<5;j++){
      const r=174+(j+q*.5%1)*94+kick*5;
      oct(c,2*r,2*r,.585786*r);
      c.strokeStyle=pal[2]!;c.globalAlpha=.33;c.lineWidth=2;c.stroke();
      c.lineWidth=8;c.globalAlpha=.115;c.stroke();
      const d=r+8;
      oct(c,2*d,2*d,.585786*d);c.strokeStyle=pal[3]!;c.globalAlpha=.26;c.lineWidth=1.2;c.stroke();
    }
    c.restore();
    const heads=head, sway=.085*Math.sin(q*Math.PI/2);
    const stamp=(face:number,x:number,y:number,height:number,angle:number,dir:number,alpha:number)=>{
      c.save();c.translate(x,y);c.rotate(angle);c.scale(height/416*dir,height/416);
      c.globalAlpha=alpha;c.drawImage(heads[face]!, -188,-208);c.restore();
    };
    if(which===1){
      // Scroll the second pass like a roll of wallpaper, with alternating rows.
      c.save();c.rotate(-Math.PI/14);
      for(let j=-3;j<=3;j++){
        const dir=(j&1)?1:-1;
        const offset=dir*((q-5)*.44%1)*196+(j&1)*98;
        for(let i=-6;i<=6;i++){
          const x=i*196+offset, y=j*177;
          if(Math.abs(x)>820)continue;
          const id=(i+(j&1)+Math.floor((q-5)*.44))&1;
          stamp(id?0:3,x,y,164+3.4*pulse,dir*sway,dir,.34+.12*sn);
        }
      }
      c.restore();
      c.restore();return;
    }
    const sing=melody?.c.flip&&q<17;
    for(const s of [-1,1]){
      // Two offset ink impressions of the sampled Jack in the negative space.
      const w=(q>=9&&q<13?345:385)+8*pulse;
      const whichFace=sing?0:(q%1>.6?2:3);
      c.save();c.translate(s*493,Math.sin(q*Math.PI)*17);
      c.scale(-s,1);c.rotate(.17+.10*Math.sin(q*Math.PI/2));
      c.globalAlpha=.34+sn*.20;
      c.drawImage(head[whichFace]!, -w*.45,-w*.5,w*.90,w);c.restore();
    }
    c.restore();
  }
  private paper(c:Ctx,key:string,id:number,x:number,y:number,h:number,angle:number,flip:boolean){
    const s=this.assets.book[key]!, i=clamp(id,0,s.n-1);
    const image=this.assets.cuts.piece(key,i), ratio=image.width/image.height;
    c.save();c.translate(x,y);c.rotate(angle);
    if(flip)c.scale(-1,1);
    c.drawImage(image,-ratio*h/2,-h/2,h*ratio,h);c.restore();
  }
  private edge(c:Ctx,w:number,h:number,cut:number,col:string,pad=2.7){
    const rim=(d:number,x:number,y:number,color:string)=>{
      c.save();c.translate(x,y);oct(c,w+2*d,h+2*d,cut+.59*d);
      c.fillStyle=color;c.fill();c.restore();
    };
    rim(pad+2,2,3,'#0b0c20');rim(pad+1.4,0,0,'#0b0c20');rim(pad,0,0,col);
    oct(c,w,h,cut);c.clip();
  }
  private rise(t:number){
    const points=this.assets.rise;
    const b=points[1]!,e=points[2]!;
    return clamp((t*44100-b[0])/(e[0]-b[0]),0,1)*e[1]/7.92;
  }
  // One set of track players. Positions can fold around the hand, but no
  // player resets its note counter when a phrase changes or a source rests.
  private band(c:Ctx,t:number,mix:number,back:boolean){
    const frame=Math.round(t*60),u=t/beat;
    const squeeze=(x:number,y:number)=>lerp(x,y,mix);
    const waver=Math.sin(Math.PI*u/2),swing=Math.sin(Math.PI*u);
    const shaker=this.note(8,t),rise=this.rise(t);
    const two=shaker!==null;
    // An audio release holds the final exposure in place. Only an onset
    // can advance the take or its mirror flag. All players leave on E.
    const play=(track:number)=>frame<1275?this.note(track,t):null;
    const settle=(hit:Hit)=>smoothstep(.025,.185,hit.age);
    const tile=(a:Hit,key:string,x:number,y:number,w:number,h:number,
        angle:number,inside:number,z:number,fx:number,fy:number,flip:boolean,col:string,cut=.13)=>{
      c.save();c.translate(x,y);c.rotate(angle);
      this.edge(c,w,h,cut*h,col,mix>.9?1.7:2.6);
      this.inside(c,key,this.idx(key,a.src),w,h,z,fx,fy,flip,inside);
      c.restore();
    };
    if(back){
      // Both chord voices read the same 80-slot score. Five slots have
      // the lower voice alone. Each head moves vertically with its note.
      for(const id of [14,15]){
        const h=play(id);if(!h)continue;
        const s=id===14?-1:1;
        // The low voice alone hits at 10.00 and 11.25. Mirror the pair
        // through this phrase, retaining the actual upper take and pitch.
        const link=id===14 && frame>=600 && frame<694;
        const pulse=link?play(15)!:h;
        const mirror=link?!pulse.c.flip:h.c.flip;
        const pitch=h.c.pitch+(id===14?4:9), hit=snap(pulse,.054);
        const x=640+s*squeeze(441,524),y=squeeze(100-1.2*pitch,62);
        const d=squeeze(167,102)*(1+.104*hit-.053*settle(pulse));
        this.paper(c,'intro',this.idx('intro',h.src),x,y,d,
          s*.093+(mirror?-1:1)*(.13*hit+.12*waver),mirror);
      }
      return;
    }
    // The doubled wide voice emerges on the left as an octave pair.
    for(const id of [17,16]){
      const h=play(id);if(!h)continue;
      const echo=id===17, p=snap(h);
      const y=squeeze((two?269:313)+(echo?-18:9),185+(echo?-14:6));
      const x=squeeze(echo?179:96,echo?145:70);
      const d=squeeze(echo?120:148,echo?88:106)*(1+p*.072-.035*settle(h));
      c.save();c.globalAlpha=echo?.93:1;
      this.paper(c,'wide',this.idx('wide',h.src),x,y,d,(echo?1:-1)*(.154+.125*waver),h.c.flip);
      c.restore();
    }
    // The fists come up on the snare. Hold their last pose between hits.
    const sn=play(9);
    if(sn){
      const p=snap(sn,.068),sg=sn.c.flip?-1:1;
      const w=squeeze(206,153)*(1+p*.104-.038*settle(sn));
      tile(sn,'snare',squeeze(1150,1175),squeeze(two?272:314,186),w,w*.632,
        .077*sg*p,.12*waver+.07*p*sg,1.09+p*.102,.539,.418,sn.c.flip,'#ffdb8f',.21);
    }
    const ch=play(7);
    if(ch){
      const p=snap(ch,.046),sg=ch.c.flip?-1:1;
      const w=squeeze(166,139)*(1+.084*p-.047*settle(ch));
      tile(ch,'hat',640+sg*9*p,squeeze(56,53),w,w*.503,
        sg*.061*p,.21*swing,1.80+.13*p,.635,.235,ch.c.flip,'#fff4da',.28);
    }
    // Left and right answer each other on every single swung sixteenth.
    // Roll angle is continuous. The mirror bit is held between sample attacks.
    if(shaker?.on && frame<1275){
      const p=snap(shaker,.038),sg=shaker.c.flip?-1:1;
      const turns=smoothstep(46,48,u-4)+smoothstep(58,60,u-4);
      for(const s of [-1,1]){
        const d=squeeze(221,146)*(1+.073*p+rise*.085);
        const x=640+s*squeeze(501,544);
        const y=squeeze(441,522)-rise*squeeze(13,95)+4*sg;
        const rot=s*(.266*swing+.073*waver+Math.PI*2*turns+.36*rise);
        tile(shaker,'perc',x,y,d,d*.596,.074*s*sg*p,rot,
          2.009+.15*p+.033*(shaker.c.pitch+2.15),.641,.262,
          shaker.c.flip!==(s<0),shaker.c.pitch>0?'#ffc459':'#fffbdf',.12);
      }
    }
    const k=play(10);
    if(k){
      const p=snap(k,.061);
      for(const s of [-1,1]){
        // Crop above the sign so neither kick can show backwards lettering.
        const d=squeeze(224,149)*(1+.092*p-.045*settle(k));
        const on=k.c.flip!==(s<0);
        tile(k,'kick',640+s*squeeze(496,542),squeeze(617,649),d,d*.576,
          s*.033*p,s*.116*waver,1.89+.25*p,.558,.288,on,'#fff2d6',.09);
      }
    }
    const bass=play(11);
    if(bass){
      const p=snap(bass,.083), w=squeeze(238,177)*(1+.062*p-.035*settle(bass));
      tile(bass,'bass',640,squeeze(640,652)-.56*(bass.c.pitch+13),w,w*.51,
        (bass.c.flip?-1:1)*.021*p,.175*waver+.067*swing,1.279+p*.198,.526,.324,
        bass.c.flip,'#ffdc87',.16);
    }
    // Elmo and the +1 voice sing independently, flanking the bass without
    // laying a picture across Jack's mouth. Their pitches differ by a semitone.
    for(const id of [12,13]){
      const a=play(id);if(!a)continue;
      const s=id===12?-1:1,p=snap(a,.108);
      const h=squeeze(165,99)*(1+.122*p);
      this.paper(c,'red',this.idx('red',a.src),640+s*squeeze(249,166),
        712-h*.455-(a.c.pitch-1)*3-6*p,h,s*(.108+.182*waver),a.c.flip);
    }
  }
  private lead(t:number){return leadAt(this.assets.book,this.assets.tracks,t);}
  private burst(c:Ctx,w:number,h:number,age:number,sign=false){
    // A stack of red stop signs, advancing one ring during the held syllable.
    const phase=age/0.3125;
    c.save();
    const fit=Math.max(w/716,h/403);c.scale(sign?fit:w/716,sign?fit:h/403);
    c.fillStyle='#802039';c.fillRect(-362,-205,724,410);
    for(let i=7;i>=0;i--){
      const r=48+(i+phase)*57;
      oct(c,r*2,r*2,r*.585786);
      c.fillStyle=i%2?'#e33330':'#ba152b';c.fill();
      c.lineWidth=4;c.strokeStyle='#7c1330';c.stroke();
      oct(c,(r-7)*2,(r-7)*2,(r-7)*.585786);
      c.strokeStyle='#ffedb8';c.lineWidth=6;c.stroke();
      oct(c,(r-14)*2,(r-14)*2,(r-14)*.585786);
      c.strokeStyle='#ff7853';c.lineWidth=2;c.stroke();
    }
    c.restore();
  }
  private stage(c:Ctx,t:number){
    const {key,index,p,accent,flip,age}=this.lead(t);
    const sn=this.note(9,t);
    const r=sn?snap(sn,.084):0;
    const q=(t-bar)/bar;
    const j=Math.floor(q+.00001)%4, local=(q%1)*4;
    const word=key==='word', answer=key==='reply';
    const blend=key==='line'?1:0;
    const w=(716+96*blend)*(1+(word?.023:.018)*p+.011*r),h=w*9/16;
    const cut=h*(.077+.084*smoothstep(0,2,j)+.053*Number(word && flip))*(1-.85*blend);
    c.save();c.translate(640,357);
    const rim=(pad:number,col:string,dy=0)=>{
      c.save();c.translate(0,dy);
      oct(c,w+pad*2,h+pad*2,cut+pad*.58);c.fillStyle=col;c.fill();c.restore();
    };
    rim(14,ink,4);rim(12,'#bd1831');rim(8,'#fff4d7');rim(3,ink);
    if(word && flip){
      // The repeated -gon and snare share the same sample. The vocal jumps
      // through the top edge on that single turn. It stays turned through t19.
      const pressure=Math.exp(-age/.109);
      c.save();oct(c,w,h,cut);c.clip();
      this.burst(c,w,h,age);
      c.restore();
      const ph=h*(1.19+.06*pressure+.014*j);
      c.save();c.beginPath();c.rect(-w/2,-h, w,h*1.5);c.clip();
      this.paper(c,'word',index,0,h*.5-ph*.46,ph,.043-.095*pressure,flip);
      c.restore();
    }else{
      c.save();oct(c,w,h,cut);c.clip();
      let z=1,fx=.5,fy=.5,angle=0;
      if(word){
        z=1.085+.078*j+.059+.051*p;fy=.35;
        angle=(j===1?-1:1)*.058*Math.sin(local*Math.PI*.67);
      }else if(answer){
        const second=accent%6===5;
        if(second){
          z=2.14+p*.123;fx=.203;fy=.76;
        }else{z=1.012+.044*p;fx=.46;fy=.53;}
      }else{
        // On the reply bar keep Jack and Elmo on their original sides.
        // Reframe on the words, never on every internal syllable splice.
        z=1+.036*p;
        if(t>=16*bar && local>2.49){z=1;}else if(local>2.49){z=1.74+.17*p;fx=.326;fy=.366;}
      }
      this.inside(c,key,index,w,h,z,fx,fy,false,angle);
      c.restore();
    }
    c.restore();
  }
  // The hand makes one circuit. Tie each successive side to a dotted beat.
  // The last movement is Jack turning to camera, followed by the snare.
  private count(c:Ctx,t:number,mix:number){
    const {key,index,p,accent,flip}=this.lead(t);
    const frame=Math.round(t*60);
    const marks=[[956,1],[975,12],[1003,26],[1031,42],[1059,60],
      [1088,76],[1116,93],[1144,109],[1172,130],[1199,150],[1219,163]];
    const j=clamp(marks.findIndex(k=>k[0]!>=frame),1,marks.length-1);
    const [f0,a]=marks[j-1]!,[f1,b]=marks[j]!;
    const i=Math.round(lerp(a!,b!,(frame-f0!)/(f1!-f0!)));
    const tr=this.assets.signs[i]!;
    const before=this.assets.signs[i-1]!,after=this.assets.signs[i+1]!;
    const ang=(tr.angle*2+before.angle+after.angle)/4;
    const x=lerp(640,tr.x,mix)-32*Math.sin(mix*Math.PI),y=lerp(360,tr.y,mix);
    const w=lerp(812*(1+.038*p),tr.w*.823,mix);
    const h=lerp(812*9/16*(1+.038*p),tr.h*.823,mix);
    const corner=h*.292893*smoothstep(0,.85,mix);
    // Unfold the live counting shot behind the travelling vocal window.
    // Keep the paint and the vocal cutout registered until the hand releases it.
    
    c.save();
    if(mix<1){
      c.translate(640,360);
      const aw=lerp(670,1500,mix),ah=lerp(330,1150,mix);
      oct(c,aw,ah,ah*.24);
      c.clip();c.translate(-640,-360);
    }
    c.translate(640,360);
    this.show(c,'count',i,1280,720);
    c.restore();
    c.save();c.translate(x,y);c.rotate(ang*mix);
    const rim=Math.sin(Math.PI*mix);
    const paint=(pad:number,color:string)=>{
      oct(c,w+pad*2,h+pad*2,corner+pad*.56);c.fillStyle=color;c.fill();
    };
    paint(4-2*mix+13*rim,ink);
    if(rim>.01){
      paint(13*rim,'#bc1429');paint(10*rim,'#fff7ed');paint(5*rim,'#bd1831');
    }
    // An edge catches the light when the pointing hand reaches that side.
    // The eight highlights travel from the right edge around the prop.
    if(mix>.86 && frame>=975){
      c.save();c.globalAlpha=smoothstep(.87,1,mix);
      const reach=[975,1003,1031,1059,1088,1116,1144,1172];
      const R=w*.536;
      for(let k=0;k<8;k++){
        const dif=frame-reach[k]!;
        if(dif<0)break;
        const a=Math.exp(-dif/7);
        c.save();c.rotate(-k*Math.PI/4);c.translate(R,0);
        c.lineCap='round';c.lineWidth=3+3*a;
        c.strokeStyle=dif<21?'#ffe74c':'#fff6bd';
        c.beginPath();c.moveTo(0,-R*.309);c.lineTo(0,R*.309);c.stroke();
        if(dif<12){
          c.translate(5+(1-a)*17,0);c.globalAlpha*=a;
          c.fillStyle='#fff6b7';c.beginPath();c.moveTo(0,-22);c.lineTo(4,-4);
          c.lineTo(18,0);c.lineTo(4,4);c.lineTo(0,22);c.lineTo(-4,4);
          c.lineTo(-18,0);c.lineTo(-4,-4);c.closePath();c.fill();
        }
        c.restore();
      }
      c.restore();
    }
    oct(c,w,h,corner);c.clip();
    const el=key==='reply' && accent%6===5;
    if(key==='word' && flip){
      const age=this.note(18,t)!.age;
      const pressure=Math.exp(-age/.109);
      this.burst(c,w,h,age,true);
      const ph=h*(1.086+.067*pressure);
      this.paper(c,'word',index,0,h*.5-ph*.409,ph,.037-.08*pressure,true);
    }else if(key==='line'){
      const close=(frame%75)>=47;
      this.show(c,key,index,w,h,close?1.74+.17*p:1+.036*p,close?.326:.5,close?.366:.5);
    }else if(key==='reply'){
      // Carry the Elmo punch-in through the smaller tracked aperture.
      this.show(c,key,index,w,h,el?2.14+.123*p:1.012+.044*p,el?.203:.7,el?.76:.53);
    }else{
      const barIndex=Math.floor((frame-975)/75);
      this.show(c,key,index,w,h,1.144+.078*barIndex+.051*p,.5,.35,flip);
    }
    c.restore();
  }
  private pickup(c:Ctx,t:number){
    const a=this.note(5,t), rise=this.note(6,t);
    if(!a || !rise){
      const u=smoothstep(0,beat,t),d=lerp(416,354,u);
      c.save();c.translate(640,360);c.rotate(lerp(-.15,.0,u));
      for(const [pad,col] of [[22,ink],[18,'#de2c39'],[11,'#fff3dd'],[3,'#be1931']] as const){
        const w=d+pad;oct(c,w,w,w*.292893);c.fillStyle=col;c.fill();
      }
      const h=d*1.15;
      c.drawImage(this.assets.cuts.faces[1]![0]!, -h*.452,-h*.5,h*.904,h);
      c.restore();return;
    }
    const hit=snap(a,.08),u=smoothstep(beat,beat*2,t);
    const w=lerp(640,818,u)*(1+.035*hit);
    c.save();c.translate(640,360);c.rotate((a.i===1?-.014:.011)*hit);
    c.fillStyle=ink;c.fillRect(-w/2-4,-w*9/32-4,w+8,w*9/16+8);
    this.inside(c,'intro',this.idx('intro',a.src),w,w*9/16,1.04+.105*a.i+.085*hit,.5,.36,false,.147*Math.sin(2*Math.PI*t/bar));
    c.restore();
    for(const s of [-1,1]){
      c.save();c.translate(640+s*(553-48*u),360);c.rotate(s*(1-u)*.14);
      c.globalAlpha=.87+.13*u;
      this.inside(c,'wide',this.idx('wide',rise.src),221,124,1.26+.34*u,.5,.38,s>0,s*.24*Math.sin(2*Math.PI*t/bar));
      c.restore();
    }
  }
  private stop(c:Ctx,t:number) {
    // On E all the sample windows cut out. Hand back the actual prop.
    const q=t-17*bar;
    const frame=clamp(Math.floor(q*32)+6,0,50);
    const w=lerp(816,640,smoothstep(.3,.59,q));
    c.save();c.translate(640,360);
    c.fillStyle=ink;c.fillRect(-w/2-4,-w*9/32-4,w+8,w*9/16+8);
    this.show(c,'take',frame,w,w*9/16,1+.05*Math.exp(-q*12),.5,.5);
    c.restore();
  }
  override drawLayer(f:Frame){
    const t=Math.round(f.t*60)/60;
    const c=this.layer.ctx;
    this.assets.cuts.now=t;
    this.layer.clear(ink);
    c.save();c.scale(W/1280,H/720);c.imageSmoothingQuality='low';
    const n=Math.round(t*60);
    const mix=smoothstep(956,975,n)*(1-smoothstep(1200,1219,n));
    if(mix<1)this.bed(c,t);
    if(mix>0)this.count(c,t,mix);
    this.band(c,t,mix,true);
    if(n<75)this.pickup(c,t);
    else if(n>=1275)this.stop(c,t);
    else if(mix===0)this.stage(c,t);
    this.band(c,t,mix,false);
    c.restore();
    return {layer:this.layer,post:{...NO_FILM_POST,tone:0}};
  }
  render(f:Frame,out:THREE.WebGLRenderTarget):PostOverrides{
    const {layer,post}=this.drawLayer(f);
    this.ctx.comp.draw(this.ctx.renderer,layer.upload(),out);
    return post;
  }
  override dispose(){this.layer.dispose();}
}