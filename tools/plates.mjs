// Build the native frames the score samples, in sheets for random-access PVE preview.
// Usage: node plates.mjs <src> <video/assets> <events.json>
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const [root,dest,cues]=process.argv.slice(2);
const m=JSON.parse(fs.readFileSync(cues,'utf8'));
const file=Object.fromEntries(Object.entries(m.sources).map(([k,n])=>[k,path.join(root,'shibamata',n)]));
const index={};
const rate=30000/1001;
const ff=(args)=>execFileSync('ffmpeg',['-nostdin','-loglevel','error','-y',...args],{maxBuffer:210e6});
fs.mkdirSync(dest,{recursive:true}); fs.copyFileSync(cues,path.join(dest,'events.json'));
function plates(id,src,first,n,w,h,cols,rows,step=1,crop=''){
 const fps=m.media[src].fps;
 const head=m.media[src]?.firstPts||0;
 const start=Math.floor((first-head)*fps+1e-5);
 const count=Math.ceil(n/(cols*rows));
 // Seek to a keyframe, then select using decoded PTS in source clock.
 let filters=["select='between(round((t-"+head+")*"+fps+"),"+start+","+(start+(n-1)*step)+")*not(mod(round((t-"+head+")*"+fps+")-"+start+","+step+"))'"];
 if(crop)filters.push(crop);
 filters.push('scale='+w+':'+h+':flags=lanczos','setsar=1','tile='+cols+'x'+rows+':nb_frames='+cols*rows);
 const args=['-copyts','-ss',String(Math.max(0,first-.45)),'-t',String((n*step)/fps+1.1),'-i',file[src],'-map','0:v:0','-an','-vf',filters.join(','),'-fps_mode','passthrough','-frames:v',String(count),'-q:v','2','-pix_fmt','yuvj444p','-start_number','0',path.join(dest,id+'-%d.jpg')];
 ff(args);
 for(let p=0;p<count;p++)fs.statSync(path.join(dest,id+'-'+p+'.jpg'));
 index[id]={src,start,fps,head,n,w,h,cols,rows,step,count,crop};
 console.log(id,start,n,count);
}
plates('intro','up',14.43,42,1280,720,3,5);
plates('word','up',5.76,25,1120,630,3,3);
plates('reply','up',33.46,22,1120,630,3,4);
plates('line','up',27.62,36,1280,720,3,4);
plates('kick','up',31.49,12,480,270,4,3);
plates('perc','up',32.10,9,640,360,3,3);
plates('bass','ss',1.07,8,640,360,4,2,1,'crop=640:360:0:46');
plates('wide','ss',16.17,15,640,360,5,3,1,'crop=640:360:0:46');
plates('red','ss',41.70,12,640,360,4,3,1,'crop=640:360:0:46');
plates('hat','ask',49.54,6,640,360,3,2);
plates('snare','sn',73.66,12,320,180,4,3);
plates('take','up',42.82,51,1280,720,3,5);
plates('count','up',46.61,174,1152,648,3,5);
const {start,n}=index.count;
// Track the four sides of the sign using the red paint, excluding the lettering and hand.
let video=ff(['-copyts','-ss','46.25','-i',file.up,'-vf',"select='gte(round(t*"+rate+"),"+start+")'"+',scale=640:360','-frames:v',String(n),'-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','-']);
let track=[];
const median=a=>a.sort((a,b)=>a-b)[a.length>>1];
for(let i=0;i<n;i++){
 const red=(x,y)=>{const k=((i*360+y)*640+x)*3;const r=video[k],g=video[k+1],b=video[k+2];return r>125 && r-g>65 && r-b>40 && b-g>4};
 let x=track.at(-1)?.x/2||181, y=track.at(-1)?.y/2||209;
 const hits=(off,dir,swap)=>{for(let a=110;a>=48;a--){let u=Math.round((swap?y:x)+a*dir),v=Math.round((swap?x:y)+off);if(swap?red(v,u):red(u,v))return u}return NaN};
 const offsets=Array.from({length:35},(_,j)=>j-17);
 const bound=(dir,swap)=>median(offsets.map(k=>hits(k,dir,swap)).filter(isFinite));
 const l=bound(-1,0),r=bound(1,0),t=bound(-1,1),b=bound(1,1);
 const slope=median(offsets.slice(0,11).map(k=>(hits(k+24,-1,1)-hits(k,-1,1))/24).filter(isFinite))||0;
 const rec={x:l+r,y:b+t,w:2*(r-l+1),h:2*(b-t+1),angle:+Math.atan(slope).toFixed(5)};
 if(!isFinite(rec.x+rec.y)||rec.w<251||rec.h<251)throw Error(JSON.stringify([i,rec]));
 track.push(rec);
}
fs.writeFileSync(path.join(dest,'plates.json'),JSON.stringify(index,null,2));
fs.writeFileSync(path.join(dest,'sign.json'),JSON.stringify(track));
console.log(track.filter((_,i)=>i%12===0));
