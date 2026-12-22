"""Stage/apply the narrowly scoped Desktop Connection RPC carrier fix.
No processes are started/stopped. --apply requires a staged, verified candidate.
"""
from pathlib import Path
import hashlib
import json
import os
import shutil
import struct
import sys
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent.parent
ARCHIVE = Path(r'D:\Program Files\dsh\resources\app.asar')
OUT = ROOT / 'artifacts' / 'host-rpc-fix-v2'
ENTRY = 'dsh/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js'
EXPECTED_MODULE = '3950f524aed44e28240140a254cd928ea40eba8e2d04cc8fd04f92a687f5c91d'
OLD = '\t\treturn owner.effect(() => owner.webServer.register(route), `client-connection: ${channel} rpc channel`);'
NEW = '''\t\treturn owner.effect(() => {
\t\t\tconst carrier = owner.inject(["webServer"], (webCtx) => {
\t\t\t\twebCtx.effect(() => webCtx.get("webServer").register(route), `client-connection: ${channel} rpc channel`);
\t\t\t});
\t\t\treturn () => carrier.dispose();
\t\t}, `client-connection: ${channel} rpc channel`);'''

def digest(data):
    return hashlib.sha256(data).hexdigest()

def unpack(data):
    header_len = struct.unpack_from('<I', data, 12)[0]
    header = json.loads(data[16:16 + header_len])
    base = 8 + struct.unpack_from('<I', data, 4)[0]
    node = header
    for part in ENTRY.split('/'):
        node = node['files'][part]
    start = base + int(node['offset'])
    return header, base, node, data[start:start + node['size']]

OUT.mkdir(parents=True, exist_ok=True)
if '--apply' not in sys.argv:
    original = ARCHIVE.read_bytes()
    header, base, node, module = unpack(original)
    if digest(module) != EXPECTED_MODULE:
        raise SystemExit('Unexpected Host module revision; refusing to patch')
    source = module.decode('utf-8')
    if source.count(OLD) != 1:
        raise SystemExit('RPC registration statement did not match exactly once')
    patched = source.replace(OLD, NEW).encode('utf-8')
    payload = original[base:]
    node['offset'] = str(len(payload))
    node['size'] = len(patched)
    integrity = node['integrity']
    if integrity['algorithm'] != 'SHA256':
        raise SystemExit('Unsupported archive integrity algorithm')
    integrity['hash'] = digest(patched)
    block = integrity['blockSize']
    integrity['blocks'] = [digest(patched[i:i + block]) for i in range(0, len(patched), block)]
    encoded = json.dumps(header, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    padded = (len(encoded) + 3) // 4 * 4
    prefix = struct.pack('<IIII', 4, padded + 8, padded + 4, len(encoded))
    candidate = prefix + encoded + bytes(padded - len(encoded)) + payload + patched
    _, _, candidate_node, candidate_module = unpack(candidate)
    assert candidate_module == patched
    assert digest(candidate_module) == candidate_node['integrity']['hash']
    # Validate all other archive entries and the unchanged payload, not just the patch.
    assert candidate[16 + padded:16 + padded + len(payload)] == payload
    for name, data in [('connection-index.js', patched), ('app.asar.candidate', candidate)]:
        target = OUT / name
        if target.exists():
            raise SystemExit(f'Stage already exists: {target}; do not overwrite')
        target.write_bytes(data)
    manifest = {'archive': str(ARCHIVE.resolve()), 'entry': ENTRY, 'originalSha256': digest(original),
                'candidateSha256': digest(candidate), 'originalModuleSha256': digest(module),
                'candidateModuleSha256': digest(patched)}
    (OUT / 'manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    print('Staged:', OUT)
    print('Original archive SHA256:', digest(original))
    print('Candidate module SHA256:', digest(patched))
else:
    manifest = json.loads((OUT / 'manifest.json').read_text(encoding='utf-8'))
    target = ARCHIVE.resolve(strict=True)
    if str(target) != manifest['archive'] or target.name != 'app.asar':
        raise SystemExit('Deployment target is not the inspected Desktop archive')
    original = target.read_bytes()
    candidate = (OUT / 'app.asar.candidate').read_bytes()
    if digest(original) != manifest['originalSha256'] or digest(candidate) != manifest['candidateSha256']:
        raise SystemExit('Archive changed after staging; refusing deployment')
    backup = OUT / 'app.asar.original'
    if backup.exists():
        raise SystemExit('Backup already exists; refusing to overwrite')
    shutil.copy2(target, backup)
    assert digest(backup.read_bytes()) == manifest['originalSha256']
    stamp = datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S%f')
    incoming = target.with_name(f'app.asar.phone-life-{stamp}.pending')
    print('Verified destination:', target, flush=True)
    print('Original backup:', backup, flush=True)
    with incoming.open('xb') as f:
        f.write(candidate)
        f.flush()
        os.fsync(f.fileno())
    os.replace(incoming, target)
    assert digest(target.read_bytes()) == manifest['candidateSha256']
    print('Host archive patched; running Host is unchanged until an authorized restart.')
