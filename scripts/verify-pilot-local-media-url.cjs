const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const s=fs.readFileSync(path.join(__dirname,'../renderer/renderer.js'),'utf8');
const m=s.match(/^function localMediaUrl\(file\) \{[\s\S]*?^\}/m);assert.ok(m);
const fileUrl=vm.runInNewContext(m[0]+';localMediaUrl');
for(const [f,u] of [[String.raw`C:\SixStack\A #1%25.mp4`,'file:///C:/SixStack/A%20%231%2525.mp4'],['/clips/雪#7?.mp4','file:///clips/%E9%9B%AA%237%3F.mp4']]){
 assert.equal(fileUrl(f),u);assert.equal(new URL(fileUrl(f)).hash,'');assert.equal(new URL(fileUrl(f)).search,'');
}
for(const v of [undefined,'','rel.mp4','https://invalid.example/video','data:video/mp4,xx','file:///etc/a','//host/a.png',String.raw`\\host\abc\a.png`,String.raw`C:\clips\..\other.mp4`,'/lib/../file','C:/safe/a:stream.mp4','/file\0.mp4'])assert.equal(fileUrl(v),'');
console.log('PASS local literal file encoding and denied nonlocal/traversal inputs');
