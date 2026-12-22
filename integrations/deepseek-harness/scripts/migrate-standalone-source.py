"""One-time source migration; keeps the former harness adapter for reference."""
from pathlib import Path
import json
import shutil

root = Path(__file__).resolve().parents[1]
archive = root / 'integrations' / 'deepseek-harness'
for relative in ['src/index.ts', 'src/host-model.ts', 'src/notifications.ts', 'src/notification-anchor.ts',
                 'scripts/build.mjs', 'scripts/start.ps1', 'scripts/install.ps1', 'scripts/diagnose.ps1',
                 'package.json', 'README.md', 'cordis.patch.yml',
                 'tests/host-image.test.ts', 'tests/host-json-mode.test.ts', 'tests/host-rpc-registration.test.ts',
                 'tests/imported-image-admission.test.ts', 'tests/imported-image-model.test.ts',
                 'tests/lifecycle.test.ts', 'tests/notifications.test.ts']:
    target = archive / relative
    if target.exists():
        raise RuntimeError(f'Archive already exists: {target}')
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(root / relative, target)

old = (root / 'src/host-model.ts').read_text(encoding='utf-8')
shared = old[old.index('export interface ModelEntry'):old.index('/** Reuses the host')]
(root / 'src/model.ts').write_text("import type { Selection } from './types.js';\n\n" + shared, encoding='utf-8')
(root / 'src/host-model.ts').write_text("// Compatibility path for shared model contracts. The application has no harness imports.\nexport * from './model.js';\n", encoding='utf-8')

old = (root / 'src/index.ts').read_text(encoding='utf-8')
imports = old[old.index("import { dirname"):old.index("export const name=")]
imports = imports.replace("import { HostModel } from './host-model.js';", "import { DirectModel, ProviderSettings } from './direct-model.js';")
body = old[old.index(' const assets='):old.index(' const connection=ctx.get')]
body = body.replace('const model=new HostModel(ctx);', 'const providers=new ProviderSettings(store);const model=new DirectModel(providers);')
body = body.replace('bundledDshPython()', 'systemPython()')
body = body.replace("    case 'models':value=await model.catalog();break;", """    case 'models':value=await model.catalog();break;
   case 'provider-config':value=providers.publicConfig();break;
   case 'save-provider-config':{runtime.control('paused');value=providers.save(payload);if(!store.config().models.planning&&value.length){const c=store.config();store.saveConfig({...c,models:{...c.models,planning:{provider:value[0].id,model:value[0].model}}});}break;}""")
prefix = """export interface ApplicationOptions { dataDirectory?:string }
const absoluteFile=(value:string|undefined)=>value&&isAbsolute(value)&&existsSync(value)?resolve(value):undefined;
const packageRoot=fileURLToPath(new URL('../',import.meta.url));
function systemPython(){return absoluteFile(process.env.PHONE_LIFE_PYTHON);}
export function defaultDataDirectory(){return resolve(process.env.PHONE_LIFE_HOME??join(homedir(),'.phone-life'));}
/** Owns the sole runtime; no phone action or paid model call occurs at startup. */
export function createApplication(options:ApplicationOptions={}) {
 const store=new Store(resolve(options.dataDirectory??defaultDataDirectory()));
 if(store.get<boolean>('notificationAuthorized')||store.get<string>('notificationRecipient')){store.set('notificationAuthorized',false);store.set('notificationRecipient',null);}
"""
suffix = """ runtime.startScheduler();
 let disposal:Promise<void>|undefined;
 const dispose=()=>disposal??=(async()=>{try{await runtime.dispose();}finally{store.close();}})();
 return {store,runtime,providers,rpc:handler,dispose};
}
"""
(root / 'src/index.ts').write_text(imports + prefix + body + suffix, encoding='utf-8')

for relative in ['src/notifications.ts', 'src/notification-anchor.ts',
                 'tests/host-image.test.ts', 'tests/host-json-mode.test.ts', 'tests/host-rpc-registration.test.ts',
                 'tests/imported-image-admission.test.ts', 'tests/imported-image-model.test.ts',
                 'tests/lifecycle.test.ts', 'tests/notifications.test.ts', 'cordis.patch.yml']:
    (root / relative).unlink()
models = (root / 'tests/models.test.ts').read_text(encoding='utf-8')
(archive / 'tests/models.test.ts').write_text(models, encoding='utf-8')
models = models.replace("import { NotificationAnchor } from '../src/notification-anchor.js';\n", '')
models = models[:models.index("test('notification owner")]
(root / 'tests/models.test.ts').write_text(models, encoding='utf-8')

for name in ['src/vision-model.ts', 'src/model-router.ts']:
    p = root / name
    text = p.read_text(encoding='utf-8').replace("'./host-model.js'", "'./model.js'")
    if name.endswith('model-router.ts'):
        text = text.replace('HostModel, GenerationInput', 'GenerationInput, ModelEntry').replace("Pick<HostModel, 'catalog' | 'resolve' | 'visionReady' | 'generate'>", "{catalog():Promise<ModelEntry[]>;resolve(selection:GenerationInput['selection']):unknown;visionReady(selection:GenerationInput['selection']|null):boolean|Promise<boolean>;generate(input:GenerationInput):ReturnType<ModelPort['generate']>}")
    p.write_text(text, encoding='utf-8')

p = root / 'src/types.ts'
text = p.read_text(encoding='utf-8').replace('住在 DeepSeek Harness 里的小鲸鱼伙伴：自知是运行在电脑 DSH 上的 AI', '住在 Phone Life 里的小鲸鱼伙伴：自知是运行在电脑上的独立 AI 应用').replace('住在 DeepSeek Harness 里的私人手机伙伴', '住在 Phone Life 里的私人手机伙伴')
p.write_text(text, encoding='utf-8')
p = root / 'src/controller.ts'
p.write_text(p.read_text(encoding='utf-8').replace('重启 DSH', '重启 Phone Life'), encoding='utf-8')

p = root / 'package.json'
pkg = json.loads(p.read_text(encoding='utf-8'))
pkg['version'] = '0.8.0'
pkg['description'] = 'Standalone private Android AI companion with a local GUI and one continuous decision brain'
pkg.pop('dsh', None)
pkg.pop('peerDependencies', None)
pkg['exports'] = {'.': './lib/index.js', './server': './lib/server.js', './package.json': './package.json'}
pkg['scripts']['start'] = 'node scripts/launch.mjs'
pkg['scripts']['start:server'] = 'node lib/cli.js'
pkg['scripts']['pack:release'] = 'node scripts/pack.mjs --host-only'
pkg['dependencies'] = {k: pkg['devDependencies'].pop(k) for k in ['react','react-dom']}
pkg['files'] = [x for x in pkg['files'] if 'cordis.patch' not in x] + ['web/*', 'start.cmd', '.env.example']
p.write_text(json.dumps(pkg, indent=2, ensure_ascii=False)+'\n', encoding='utf-8')
