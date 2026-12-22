import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';
await mkdir('lib',{recursive:true});
await mkdir('web',{recursive:true});
await build({entryPoints:['src/index.ts','src/server.ts','src/cli.ts','src/memory-mcp.ts'],bundle:true,platform:'node',format:'esm',target:'node22',packages:'external',outdir:'lib'});
await build({entryPoints:['src/cognition-maintenance.ts'],bundle:true,platform:'node',format:'esm',target:'node22',packages:'external',outfile:'lib/cognition.js'});
await build({entryPoints:['src/browser.tsx'],bundle:true,platform:'browser',format:'esm',target:'es2022',minify:true,banner:{js:'/* Cytoscape.js\n'+await readFile('node_modules/cytoscape/LICENSE','utf8')+'\n*/'},define:{'process.env.NODE_ENV':'"production"'},outfile:'web/app.js'});
console.log('Built standalone application and browser GUI.');
