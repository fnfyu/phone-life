import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('browser bundle is self-contained and mounts without host slots or a module loader',()=>{
 const bundle=readFileSync('web/app.js','utf8'),entry=readFileSync('src/browser.tsx','utf8');
 assert.ok(bundle.length>10000);
 assert.doesNotMatch(bundle,/__ModuleLoader__|@deepseek-ai|ctx\.slots/);
 assert.match(entry,/createRoot/);assert.match(entry,/X-Phone-Life/);assert.match(entry,/api\//);
});
