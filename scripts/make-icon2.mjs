import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
function crc32(buf){let c,crc=0xffffffff;for(let n=0;n<buf.length;n++){c=(crc^buf[n])&0xff;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crc=(crc>>>8)^c}return (crc^0xffffffff)>>>0}
function chunk(t,d){const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const b=Buffer.concat([Buffer.from(t,"ascii"),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(b));return Buffer.concat([l,b,c])}
function make(size){const raw=Buffer.alloc((size*3+1)*size);const cx=size/2,cy=size/2,r=size*0.5;for(let y=0;y<size;y++){raw[y*(size*3+1)]=0;for(let x=0;x<size;x++){const dx=x-cx,dy=y-cy;const inside=Math.sqrt(dx*dx+dy*dy)<=r*0.98;let R=21,G=21,B=23;if(inside){R=59;G=130;B=246;const inBar=x>size*0.28&&x<size*0.38&&y>size*0.28&&y<size*0.72;const dRight=Math.sqrt((x-size*0.55)**2+(y-cy)**2);const inD=dRight<size*0.22&&x>size*0.36;if(inBar||inD){R=255;G=255;B=255}}const o=y*(size*3+1)+1+x*3;raw[o]=R;raw[o+1]=G;raw[o+2]=B}}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(size,0);ihdr.writeUInt32BE(size,4);ihdr[8]=8;ihdr[9]=2;return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk("IHDR",ihdr),chunk("IDAT",zlib.deflateSync(raw,{level:9})),chunk("IEND",Buffer.alloc(0))])}
const dir="D:/dsh-home/dsh-web-remote";
for (const s of [180,192,512]) fs.writeFileSync(path.join(dir, "icon-" + s + ".png"), make(s));
console.log("OK", fs.statSync(path.join(dir,"icon-180.png")).size);
