import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
await mkdir('lib',{recursive:true});
await build({entryPoints:['src/index.ts'],bundle:true,platform:'node',format:'esm',target:'node22',packages:'external',outfile:'lib/index.js',sourcemap:true});
await build({entryPoints:['src/cognition-maintenance.ts'],bundle:true,platform:'node',format:'esm',target:'node22',packages:'external',outfile:'lib/cognition.js'});
const client=await build({entryPoints:['src/client.tsx'],bundle:true,platform:'browser',format:'cjs',target:'es2022',external:['react','react/jsx-runtime','react-dom','@deepseek-ai/cordis'],write:false});
await writeFile('lib/client.js',`window.__ModuleLoader__.load({id:"dsh-phone-life",factory:(require)=>{var module={exports:{}};var exports=module.exports;\n${client.outputFiles[0].text}\nreturn module.exports;}});\n`,'utf8');
console.log('Built host and DSH lazy client bundles.');
