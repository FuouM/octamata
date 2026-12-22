import json, re, collections, pathlib, fractions, subprocess
pathlib.Path("work").mkdir(exist_ok=True)
root=pathlib.Path("src/shibamata")
r=(root/"shibamata.rpp").read_text("utf8")
def field(s,name,level=6,default=""):
 return next(iter(re.findall("^"+" "*level+re.escape(name)+" (.*)",s,re.M)),default)
a,b=map(float,field(r,"SELECTION",2).split())
bpm=float(field(r,"TEMPO",2).split()[0])
roles="guide midi bus aux intro slide ch perc snare kick bass elmo elmoPlus chord chordLow wide wideLow sentence answer bgm".split()
ids="school midi - - up ss ask up sn up ss ss ss up up ss ss up up bgm".split()
data=dict(bpm=bpm,start=a,end=b,duration=b-a,markers={k:float(t)-a for t,k in re.findall("^  MARKER [0-9]+ ([0-9.]+) ([A-Z]) ",r,re.M)},sources={},media={},muted=[],tracks=[],events=[])
stack=[]
for i,t in enumerate(r.split("\n  <TRACK ")[1:],1):
 parts=t.split("\n    <ITEM"); header=parts[0]
 parent=stack[-1]['track'] if stack else None
 role=roles[i-1];src=ids[i-1]
 mute=bool(int(field(header,"MUTESOLO",4).split()[0])) or any(v['mute'] for v in stack)
 fader,pan=map(float,field(header,'VOLPAN',4).split()[:2])
 meta=dict(track=i,name=field(header,"NAME",4).strip('"'),parent=parent,role=role,mute=mute,fader=fader,pan=pan,count=len(parts)-1)
 data['tracks'].append(meta)
 if mute:
  data['muted'].append(i)
 else:
  for s in parts[1:]:
   if int(field(s,'MUTE').split()[0]):continue
   name=field(s,'FILE',8).strip('"')
   if src not in data['sources']:
    data['sources'][src]=name
    f=root/name
    assert f.exists(),f
    info=json.loads(subprocess.check_output(["ffprobe","-v","error","-select_streams","v:0","-show_entries","stream=width,height,r_frame_rate,start_time,duration","-of","json",str(f)]))['streams'][0]
    data['media'][src]=dict(fps=float(fractions.Fraction(info["r_frame_rate"])),firstPts=float(info["start_time"]),width=info['width'],height=info['height'])
   assert name==data['sources'][src]
   at=float(field(s,'POSITION'));dur=float(field(s,'LENGTH'));off=float(field(s,'SOFFS').split()[0])
   rate,preserve,pitch=map(float,field(s,'PLAYRATE').split()[:3])
   gain,pan=map(float,field(s,'VOLPAN').split()[:2])
   if at>=b or at+dur<=a:continue
   t0=max(a,at); d=min(b,at+dur)-t0
   ev=dict(track=i,role=role,t=round(t0-a,11),d=round(d,11),src=src,off=round(off+(t0-at)*rate,11),rate=rate,pitch=pitch,gain=gain,pan=pan,abs=at,item=int(field(s,'IID')))
   ev['frame']=int(ev['t']*60+.5)
   ev['fadeIn']=float(field(s,'FADEIN').split()[1]);ev['fadeOut']=float(field(s,'FADEOUT').split()[1])
   inf=data['media'][src]
   ev['srcFrame']=int((ev['off']-inf['firstPts'])*inf['fps']+1e-6)
   if t0!=at or abs(d-dur)>.00005:
    ev.update(originalDuration=dur,originalOff=off)
   data["events"].append(ev)
 delta=int(field(header,"ISBUS",4).split()[1])
 if delta<0: del stack[delta:]
 elif delta>0: stack.append(meta)
assert not stack
data["events"].sort(key=lambda e:(e["t"],e["track"]))
data["visualOnly"]=[e for e in data["events"] if e["gain"]==0]
data["events"]=[e for e in data["events"] if e["gain"]!=0]
open("work/events.json","w",encoding="utf8").write(json.dumps(data,separators=(',',':'),ensure_ascii=False))
print(len(data['events']),data['markers'],data['media'])
print(data['events'][:5])
