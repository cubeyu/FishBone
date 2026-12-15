"""Build the registered 24-exposure knowledge-writing sprite from its FishBone drawing.

Run from the workspace root: python3 desktop-client/scripts/pet-art/writing_pages.py
The control points and matte samples are in the authored 1664 x 2496 source space.
"""
from pathlib import Path
import json
import math
import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / 'design/desktop-pet-2d/jimeng-reference/FishBone-writing-key.png'
PROOF = ROOT / '01-research/pet-activity-qa'
# 旧翻页稿只用于原画追溯，避免覆盖 h3_props.py 的正式图集和时序。
DEST = PROOF / 'legacy-writing'
SIZE = (196, 294)
RESAMPLE = Image.Resampling.LANCZOS
# Disconnected paper spaces, selected on the actual illustration. Opaque pale paint is never keyed globally.
PAPER = [(2,2),(531,257),(572,988),(1259,883),(1367,1097),
         (314,898),(173,1107),(775,2110),(1270,728)]


def matte(rgb):
    assert rgb.shape == (2496,1664,3)
    neutral = (rgb.min(2) > 222) & (np.ptp(rgb,axis=2) < 16)
    _, comp, stats, _ = cv2.connectedComponentsWithStats(neutral.astype('uint8'))
    labels = {int(comp[y,x]) for x,y in PAPER if neutral[y,x] and stats[comp[y,x],4] > 30}
    bg = np.isin(comp,list(labels)).astype('uint8')
    # Pull back the pale paper rim by one source pixel then supersample the boundary.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(3,3))
    bg = cv2.dilate(bg,kernel)
    opaque = (1-bg).astype('float32');alpha = cv2.GaussianBlur(opaque,(3,3),.55)
    straight = rgb.astype('float32');edge = (alpha>0)&(alpha<1)
    straight[edge]=np.clip((straight[edge]-(1-alpha[edge,None])*242)/alpha[edge,None],0,255)
    pixels = np.dstack([straight.clip(0,255).astype('uint8'),(alpha*255).round().astype('uint8')]);pixels[alpha==0,:3]=0
    return Image.fromarray(pixels,'RGBA')


def smooth(t):
    t = np.clip(t,0,1); return t*t*(3-2*t)


from reference_leaf import sheet_layer


def build():
    rgb=np.asarray(Image.open(SOURCE).convert('RGB')); full=matte(rgb);art=full.resize((832,1248),RESAMPLE)
    yy,xx=np.indices((1248,832),dtype='float32')/2
    neck=smooth((266-yy)/46); crown=smooth((yy+3)/48)
    book=np.exp(-((xx-185)/93)**6-((yy-315)/46)**6)
    eyes=np.exp(-((yy-202)/9)**4)*(np.exp(-((xx-160)/13)**4)+np.exp(-((xx-225)/13)**4))
    tails=smooth((yy-183)/105)*smooth((367-yy)/28)*np.maximum(smooth((119-xx)/29),smooth((xx-260)/28))
    frames=[];N=24
    for i in range(N):
        u=i/(N-1);beat=math.sin(math.pi*u)**2
        nod=math.sin(math.pi*smooth(u/.95))**2
        progress=smooth((u-.08)/.77)
        shift=math.sin(2*math.pi*u)*beat
        # Combine the local displacements in a single source lookup, premultiplied, to prevent doubled contours.
        dx = neck*crown*(-2.0*nod+(yy-224)*.025*nod) + eyes*(3*shift) + tails*(7*shift) + book*(4.8*shift)
        dy = neck*crown*(6.2*nod-(xx-190)*.023*nod) + eyes*2.6*nod + tails*(2.6*beat) - book*(7*beat+(xx-184)*.045*shift)
        frame=art.copy()
        frame.alpha_composite(sheet_layer(progress if progress < 1 else 0))
        remapped=cv2.remap(np.asarray(frame.convert('RGBa')),((xx-dx)*2).astype('f4'),((yy-dy)*2).astype('f4'),cv2.INTER_LINEAR,borderMode=cv2.BORDER_CONSTANT)
        frame=Image.fromarray(remapped,'RGBa').convert('RGBA').resize(SIZE,RESAMPLE)
        frames.append(frame)
    atlas=Image.new('RGBA',(SIZE[0]*6,SIZE[1]*4));times=[75]*N
    for i,im in enumerate(frames):atlas.paste(im,(i%6*SIZE[0],i//6*SIZE[1]))
    DEST.mkdir(parents=True,exist_ok=True);PROOF.mkdir(parents=True,exist_ok=True)
    atlas.save(DEST/'pages.webp',lossless=True,method=5);(DEST/'pages.json').write_text(json.dumps(times)+'\n')
    original=np.asarray(frames[0]);assert np.array_equal(original,np.asarray(frames[-1]));decoded=Image.open(DEST/'pages.webp').convert('RGBA')
    for i,im in enumerate(frames):
        roundtrip=decoded.crop((i%6*196,i//6*294,(i%6+1)*196,(i//6+1)*294));assert np.array_equal(np.asarray(roundtrip)[:,:,3],np.asarray(im)[:,:,3]);assert np.array_equal(np.asarray(im)[200:,:,:],original[200:,:,:])
    board=Image.new('RGB',(600,442));layer=ImageDraw.Draw(board)
    for row,bg in enumerate(('#33323e','#e7e4e0')):
        for j,idx in enumerate((0,5,9,13,18,23)):
            f=frames[idx];tile=Image.new('RGB',(100,221),bg);f=f.resize((100,150),RESAMPLE);tile.paste(f,(0,31),f);ImageDraw.Draw(tile).text((8,6),f'F{idx+1:02}',fill='#f1eee8' if row==0 else '#36333d');board.paste(tile,(100*j,221*row))
    board.save(PROOF/'knowledge-writing-matte-poses.jpg',quality=94)
    # Inspect individual high-resolution matte cutouts on dark and light fields.
    full.save(PROOF/'knowledge-writing-cutout.png',optimize=True)
    animated = [im.copy() for im in frames]
    animated[0].save(PROOF/'knowledge-writing-pages.webp', save_all=True, append_images=animated[1:], duration=times, loop=0, lossless=True)
    pixels=full.getchannel('A')
    for point in [(531,257),(572,988),(1259,883),(1367,1097),(314,898),(173,1107),(775,2110)]:assert pixels.getpixel(point)==0,point
    for point in [(640,2300),(924,2367),(850,225),(746,205),(530,321),(1172,259)]:assert pixels.getpixel(point)==255,point
    print('frames',N,'timing',sum(times),'alpha equality verified; exact first/last and stationary legs; atlas bytes',(DEST/'pages.webp').stat().st_size)

if __name__=='__main__':build()
