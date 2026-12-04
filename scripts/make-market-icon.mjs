import fs from "node:fs";
import zlib from "node:zlib";
function crc32(buf){let c,crc=0xffffffff;for(let n=0;n<buf.length;n++){c=(crc^buf[n])&0xff;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crc=(crc>>>8)^c}return (crc^0xffffffff)>>>0}
function chunk(t,d){const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const b=Buffer.concat([Buffer.from(t,"ascii"),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(b));return Buffer.concat([l,b,c])}
function png(size, pixel){
  const raw=Buffer.alloc((size*3+1)*size);
  const cx=size/2, cy=size/2, r=size*0.5;
  for(let y=0;y<size;y++){
    raw[y*(size*3+1)]=0;
    for(let x=0;x<size;x++){
      const dx=x-cx, dy=y-cy;
      const inside=Math.sqrt(dx*dx+dy*dy)<=r*0.98;
      let rgb=inside?pixel(x,y,size):[0,0,0];
      const o=y*(size*3+1)+1+x*3;
      raw[o]=rgb[0];raw[o+1]=rgb[1];raw[o+2]=rgb[2];
    }
  }
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(size,0);ihdr.writeUInt32BE(size,4);ihdr[8]=8;ihdr[9]=2;
  return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk("IHDR",ihdr),chunk("IDAT",zlib.deflateSync(raw,{level:9})),chunk("IEND",Buffer.alloc(0))]);
}
// 图形：深底 + 白色手机轮廓 + 三道绿色信号弧
const S = 180;
const buf = png(S, (x,y,size) => {
  const cx = size/2, cy = size/2;
  const inPhone = x > cx-30 && x < cx+30 && y > cy-46 && y < cy+46;
  const inner = x > cx-24 && x < cx+24 && y > cy-40 && y < cy+40;
  const border = inPhone && !inner;
  const notch = Math.abs(x-cx) < 8 && y > cy+30 && y < cy+36;
  if (border || notch) return [245,246,248];
  // 右侧信号弧
  const r = Math.sqrt((x-(cx+40))**2 + (y-cy)**2);
  if (x > cx+34) {
    for (const [rr, w] of [[10,2],[19,2],[28,2]]) if (Math.abs(r-rr) < w) return [58,205,130];
  }
  return [24,26,32];
});
fs.mkdirSync("assets", { recursive: true });
fs.writeFileSync("assets/icon-180.png", buf);
console.log("icon bytes", buf.length);
