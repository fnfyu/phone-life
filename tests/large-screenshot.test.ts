import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import {validateScreenshot} from '../src/vision-model.js';

function largePng(){
 const chunk=(name:string,data:Buffer)=>{const type=Buffer.from(name),size=Buffer.alloc(4),crc=Buffer.alloc(4);size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([size,type,data,crc]);};
 const width=4096,height=2304,header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;
 const rows=Buffer.alloc((width+1)*height);for(let y=0;y<height;y++)randomBytes(width).copy(rows,y*(width+1)+1);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
test('a valid multi-megabyte storyboard passes image validation without exhausting the JavaScript stack',()=>{
 const image=largePng();assert.ok(image.length>12_000_000);assert.equal(validateScreenshot(image),image);
});
test('image validation still rejects noncanonical base64, whitespace and invalid padding',()=>{
 for(const image of ['AAAA====','AA=A','AAAA\nAAA','Zh=='])assert.throws(()=>validateScreenshot(image),e=>(e as any).code==='INVALID_SCREENSHOT');
});
