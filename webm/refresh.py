"""Regenerate live Octamata footage, previews, and native packs from Octagon1080p."""
import json
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parent / 'clips'
folder = root / 'live/hd'
folder.mkdir(exist_ok=True)
original = json.loads((root/'index.json').read_text())
live = json.loads((root/'live/index.json').read_text())
widths = dict(intro=(1280,768), word=(1600,896), line=(1600,896), reply=(1600,896),
              kick=(640,384), perc=(768,448), count=(768,480), take=(960,640))
ffmpeg = ['ffmpeg','-y','-loglevel','error','-filter_threads','1','-threads','2']
preview = bytearray()
for name, clip in live.items():
    if name in widths:
        print(name, flush=True)
        plate = original[name]['plate']
        start = (plate['start'] - .15)*1001/30000
        assert plate['step']==1 and plate['src']=='up'
        clip.update(planar=True, mobile={})
        for width, variant, suffix in zip(widths[name], [clip,clip['mobile']], ['', '-m']):
            height = width*9//16
            out = folder/(name+suffix+'.webm')
            vf = (f'scale={width}:{height}:in_color_matrix=bt709:out_color_matrix=bt601:flags=lanczos,'
                  'setsar=1,unsharp=5:5:0.54')
            subprocess.run([*ffmpeg,'-ss',str(start),'-i',sys.argv[1],'-an','-frames:v',str(clip['frames']),
                            '-vf',vf,'-pix_fmt','yuv420p','-c:v','libvpx-vp9','-deadline','realtime',
                            '-threads','3','-cpu-used','5','-row-mt','1','-auto-alt-ref','0','-g','12',
                            '-crf','21','-b:v','0',out],check=True)
            variant.update(width=width,height=height,file=out.relative_to(root).as_posix())
    else:
        # The alternate takes have no matching HD exposure. Keep their native size.
        clip['planar']=True
    w,h=192,108
    data=subprocess.check_output([*ffmpeg,'-i',root/clip['file'],'-vf',f'scale={w}:{h}:flags=area',
                                  '-vsync','0','-f','rawvideo','-pix_fmt','yuv420p','-'])
    stride=w*h*3//2
    assert len(data)==stride*clip['frames'], name
    offset=len(preview)//stride
    clip['preview']=[w,h,[[i%16*w,i//16*h] for i in range(offset,offset+clip['frames'])]]
    preview.extend(data)
rows=(len(preview)//stride+15)//16
assert rows*h<=4096
subprocess.run([*ffmpeg,'-f','rawvideo','-s',f'{w}x{h}','-pix_fmt','yuv420p','-i','-','-vf',
                f'tile=16x{rows}','-frames:v','1','-quality','80',folder/'preview.webp'],check=True,input=preview)
(folder/'index.json').write_text(json.dumps(live,separators=(',',':'))+'\n')
subprocess.run([sys.executable,Path(__file__).with_name('pack.py')],check=True)
