// The static player uses the actual VP9 takes. The studio keeps full-resolution
// source cells for exports. The scene still chooses the cell on every draw.
type Clip = {file:string; width:number; height:number; frames:number; alpha:boolean; sequence?:string[]; cells?:{cell:number}[]};
type Packet = {color:Uint8Array; mask?:Uint8Array; ms:number};
export type Atlas = {canvas:HTMLCanvasElement; cols:number; w:number; h:number};
export const mobile = () => matchMedia('(pointer: coarse)').matches || /iPhone|iPad|iPod|Android/.test(navigator.userAgent);
export const useClips = () => document.documentElement.hasAttribute('data-webm-clips') &&
  new URLSearchParams(location.search).get('clips') !== 'original';

// These FFmpeg WebMs contain one unlaced track, 1 ms ticks. The optional
// BlockAdditional is another VP9 stream containing opacity in its luma plane.
function packets(data:Uint8Array) {
  const result:Packet[]=[];
  let clock=0;
  function elements(start:number,end:number,visit:(id:number,p:number,q:number)=>void){
    let at=start;
    function vint(id:boolean){
      const a=data[at++]!;
      const n=Math.clz32(a)-23;
      if(!a || n>(id?4:8) || at+n-1>end)throw Error('Invalid WebM element');
      let value=id?a:a&(255>>n);
      for(let j=1;j<n;j++)value=value*256+data[at++]!;
      return value;
    }
    while(at<end){
      const id=vint(true), size=vint(false), q=at+size;
      if(q>end)throw Error('Truncated WebM');
      visit(id,at,q);at=q;
    }
  }
  function visit(id:number,p:number,q:number){
    if([0x18538067,0x1f43b675,0xa0,0x75a1,0xa6].includes(id))elements(p,q,visit);
    if(id===0xe7){clock=0;for(let i=p;i<q;i++)clock=clock*256+data[i]!}
    if(id===0xa3||id===0xa1){
      if(data[p]!==129 || (data[p+3]!&6))throw Error('Unexpected WebM track or lace');
      const delta=(data[p+1]!<<24>>16)+data[p+2]!;
      result.push({color:data.subarray(p+4,q),ms:clock+delta});
    }
    if(id===0xa5)result[result.length-1]!.mask=data.subarray(p,q);
  }
  elements(0,data.length,visit);
  return result;
}

type Paint=(frame:CanvasImageSource,i:number)=>void;
// Keep the YUV planes on the CPU until the whole sheet is ready. This avoids
// reading back a GPU canvas for every matte and keeps full-range opacity.
async function unpack(frame:VideoFrame,out:ImageData,x:number,y:number,w:number,h:number,alpha:boolean){
  if(frame.format!=='I420')throw Error('Expected planar VP9');
  const width=frame.displayWidth,height=frame.displayHeight;
  const bytes=new Uint8Array(frame.allocationSize());
  const layout=await frame.copyTo(bytes);
  const Y=layout[0]!,U=layout[1]!,V=layout[2]!,rgba=out.data;
  for(let row=0;row<h;row++){
    const sy=Math.min(height-2,Math.floor((row+.5)*height/h)&~1);
    let dst=((y+row)*out.width+x)*4;
    for(let col=0;col<w;col++,dst+=4){
      const sx=Math.min(width-2,Math.floor((col+.5)*width/w)&~1);
      const i=Y.offset+sy*Y.stride+sx;
      const l=(bytes[i]!+bytes[i+1]!+bytes[i+Y.stride]!+bytes[i+Y.stride+1]!)*.25;
      if(alpha){rgba[dst+3]=l;continue}
      const u=bytes[U.offset+(sy>>1)*U.stride+(sx>>1)]!-128;
      const v=bytes[V.offset+(sy>>1)*V.stride+(sx>>1)]!-128;
      const lum=1.164*(l-16);
      rgba[dst]=lum+1.596*v;
      rgba[dst+1]=lum-.392*u-.813*v;
      rgba[dst+2]=lum+2.017*u;
      rgba[dst+3]=255;
    }
  }
}
async function decode(list:Packet[],plane:'color'|'mask',paint:(v:VideoFrame,i:number)=>Promise<void>){
  const writes:Promise<void>[]=[];
  let count=0, error:unknown;
  const decoder=new VideoDecoder({
    output(frame){writes.push(paint(frame,frame.timestamp).catch(e=>{error=e}));frame.close();count++},
    error(e){error=e}
  });
  try{
    decoder.configure({codec:'vp09.00.10.08',hardwareAcceleration:'prefer-software',optimizeForLatency:true});
    for(let i=0;i<list.length;i++){
      const data=list[i]![plane]!;
      decoder.decode(new EncodedVideoChunk({type:(data[0]!&4)?'delta':'key',timestamp:i,data}));
      if(decoder.decodeQueueSize>=6)await new Promise<void>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Decoder stalled')),5000);
        decoder.ondequeue=()=>{clearTimeout(timer);decoder.ondequeue=null;resolve()};
      });
      if(error)throw error;
    }
    await decoder.flush();await Promise.all(writes);
    if(error)throw error;
    if(count!==list.length)throw Error('Incomplete VP9 decode');
  }finally{if(decoder.state!=='closed')decoder.close()}
}

// For browsers with native VP9 but no VideoDecoder, wrap the original
// packets as a single color or matte track. Seeking is confined to loading.
function track(list:Packet[],plane:'color'|'mask',clip:Clip){
  const bytes=(...n:number[])=>new Uint8Array(n);
  const tag=(id:number[],...parts:Uint8Array[])=>{
    const n=parts.reduce((s,a)=>s+a.length,0);
    const out=bytes(...id,0x10|(n>>>24),n>>>16,n>>>8,n);
    const block=new Uint8Array(out.length+n);block.set(out);let pos=out.length;
    for(const a of parts){block.set(a,pos);pos+=a.length}
    return block;
  };
  const header=tag([0x1a,0x45,0xdf,0xa3],tag([0x42,0x82],bytes(119,101,98,109)),tag([0x42,0x87],bytes(2)),tag([0x42,0x85],bytes(2)));
  const dur=new Uint8Array(8);new DataView(dur.buffer).setFloat64(0,list.length*40);
  const info=tag([0x15,0x49,0xa9,0x66],tag([0x2a,0xd7,0xb1],bytes(15,66,64)),tag([0x44,0x89],dur));
  const video=tag([0xe0],tag([0xb0],bytes(clip.width>>8,clip.width)),tag([0xba],bytes(clip.height>>8,clip.height)));
  const tracks=tag([0x16,0x54,0xae,0x6b],tag([0xae],tag([0xd7],bytes(1)),tag([0x73,0xc5],bytes(1)),tag([0x83],bytes(1)),tag([0x86],new TextEncoder().encode('V_VP9')),video));
  const cluster=tag([0x1f,0x43,0xb6,0x75],tag([0xe7],bytes(0)),...list.map((f,i)=>{
    const v=f[plane]!;return tag([0xa3],bytes(129,i*40>>8,i*40,(v[0]!&4)?0:128),v)
  }));
  return new Blob([header,tag([0x18,0x53,0x80,0x67],info,tracks,cluster)],{type:'video/webm'});
}
async function native(list:Packet[],plane:'color'|'mask',clip:Clip,paint:Paint){
  const video=document.createElement('video'),url=URL.createObjectURL(track(list,plane,clip));
  video.muted=true;video.playsInline=true;video.preload='auto';
  function when(event:string,act:()=>void){
    return new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(failed,10000);
      function clean(){clearTimeout(timer);video.removeEventListener(event,done);video.removeEventListener('error',failed)}
      function done(){clean();resolve()}
      function failed(){clean();reject(Error('Cannot decode '+clip.file))}
      video.addEventListener(event,done);video.addEventListener('error',failed);act();
    });
  }
  try{
    await when('loadedmetadata',()=>{video.src=url;video.load()});
    for(let i=0;i<list.length;i++){
      await when('seeked',()=>{video.currentTime=(i+.5)*.04});
      paint(video,i);
    }
  }finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url)}
}

function surface(w:number,h:number){
  const c=document.createElement('canvas');c.width=w;c.height=h;
  const a=c.getContext('2d',{willReadFrequently:true});
  if(!a)throw Error('Not enough canvas memory');
  return a;
}
async function atlas(clip:Clip,data:Uint8Array,cols?:number){
  const packetsIn=packets(data);
  if(packetsIn.length!==clip.frames||packetsIn.some(f=>!!f.mask!==clip.alpha))throw Error('Mismatched clip '+clip.file);
  const divisor=mobile()?4:2;
  const w=Math.ceil(clip.width/divisor),h=Math.ceil(clip.height/divisor);
  const across=cols||Math.ceil(Math.sqrt(clip.frames*h/w));
  const target=surface(across*w,Math.ceil(clip.frames/across)*h);
  const image=target.createImageData(target.canvas.width,target.canvas.height);
  async function render(plane:'mask'|'color'){
    if(typeof VideoDecoder!=='undefined' && !location.search.includes('decoder=native')){
      try{
        await decode(packetsIn,plane,(v,i)=>unpack(v,image,i%across*w,Math.floor(i/across)*h,w,h,plane==='mask'));
        return;
      }catch(e){console.warn('VP9 fallback',clip.file,e)}
    }
    const scratch=surface(w,h);
    try{
      await native(packetsIn,plane,clip,(v,i)=>{
        scratch.drawImage(v,0,0,w,h);
        const pixels=scratch.getImageData(0,0,w,h).data;
        for(let row=0;row<h;row++){
          const dest=((Math.floor(i/across)*h+row)*image.width+i%across*w)*4;
          const src=row*w*4;
          if(plane==='color')image.data.set(pixels.subarray(src,src+w*4),dest);
          else for(let j=0;j<w*4;j+=4)image.data[dest+j+3]=pixels[src+j]!;
        }
      });
    }finally{scratch.canvas.width=0}
  }
  await render('color');
  if(clip.alpha)await render('mask');
  target.putImageData(image,0,0);
  return {canvas:target.canvas,cols:across,w,h};
}

export async function loadClips(accept:(key:string,clip:Clip,atlas:Atlas)=>void,columns?:(name:string)=>number){
  const base=new URL('./clips/',document.baseURI);
  async function get(file:string){
    const res=await fetch(new URL(file,base));
    if(!res.ok)throw Error('WebM '+file+': HTTP '+res.status);
    return res;
  }
  const index:Record<string,Clip>=await (await get('index.json')).json();
  let bytes=0,count=0;
  for(const [key,clip] of Object.entries(index)){
    const status=document.getElementById('splash-status');
    if(status)status.textContent='Loading WebM clip '+(Object.keys(index).indexOf(key)+1)+' of '+Object.keys(index).length;
    const data=new Uint8Array(await (await get(clip.file)).arrayBuffer());
    const sheet=await atlas(clip,data,columns?.(key));
    accept(key,clip,sheet);
    bytes+=sheet.canvas.width*sheet.canvas.height*4;
    count+=clip.frames;
    document.documentElement.dataset.clipFrames=String(count);
    document.documentElement.dataset.clipBytes=String(bytes);
    await new Promise(r=>setTimeout(r,0));
  }
}
