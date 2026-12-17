# Renders the Help launcher icon layers (adaptive icon, 108dp) for every density:
# a white "?" inside a thin white ring, on Decaid's dark background. (No orange smile: it read as Amazon.)
from PIL import Image, ImageDraw, ImageFont
import os
dens={"mdpi":1,"hdpi":1.5,"xhdpi":2,"xxhdpi":3,"xxxhdpi":4}
BG=(22,24,28); FG=(255,255,255)
for d,s in dens.items():
    n=round(108*s); os.makedirs(f"res/mipmap-{d}",exist_ok=True)
    Image.new("RGB",(n,n),BG).save(f"res/mipmap-{d}/ic_launcher_background.png")
    big=4; N=n*big                               # draw 4x and downsample for smooth edges
    fg=Image.new("RGBA",(N,N),(0,0,0,0)); dr=ImageDraw.Draw(fg)
    r=25*s*big; c=N/2
    dr.ellipse((c-r,c-r,c+r,c+r),outline=FG,width=round(2.6*s*big))
    f=ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc",round(30*s*big),index=1)
    bb=dr.textbbox((0,0),"?",font=f); w,h=bb[2]-bb[0],bb[3]-bb[1]
    dr.text((c-w/2-bb[0],c-h/2-bb[1]),"?",font=f,fill=FG)
    fg.resize((n,n),Image.LANCZOS).save(f"res/mipmap-{d}/ic_launcher_foreground.png")
