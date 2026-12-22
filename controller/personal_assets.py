"""Fixed personal-media transport; never sends to a recipient or opens private host paths."""
import base64
import os
import re
import shlex
from pathlib import Path

FORMATS={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.txt':'text/plain','.pdf':'application/pdf','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation','.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4'}
PUBLIC_ROOTS=('/sdcard/Pictures/','/sdcard/Download/','/storage/emulated/0/Pictures/','/storage/emulated/0/Download/')


def _boost_media_volume(c, serial, min_ratio=0.42, target_ratio=0.48):
    """Raise STREAM_MUSIC via ADB shell when too quiet for speaker playback, returning (restore_to, used)."""
    try:
        raw = c.adb.text(serial, ['shell', 'cmd', 'media_session', 'volume', '--stream', '3', '--get'], timeout=6, check=False)
    except Exception:
        return (None, None)
    match = re.search(r'volume is (\d+) in range \[(\d+)\.\.(\d+)\]', raw or '')
    if not match:
        return (None, None)
    current, _low, high = int(match.group(1)), int(match.group(2)), int(match.group(3))
    if high <= 0 or current > high:
        return (None, None)
    threshold = max(1, round(high * min_ratio))
    if current >= threshold:
        return (None, current)
    target = max(1, min(high, round(high * target_ratio)))
    try:
        c.adb.run(serial, ['shell', 'cmd', 'media_session', 'volume', '--stream', '3', '--set', str(target)], timeout=6, check=False)
        return (current, target)
    except Exception:
        return (None, current)


def _restore_media_volume(c, serial, previous):
    if previous is None:
        return False
    try:
        c.adb.run(serial, ['shell', 'cmd', 'media_session', 'volume', '--stream', '3', '--set', str(previous)], timeout=6, check=False)
        return True
    except Exception:
        return False

def handle_assets(c, serial, method, params, Error):
    c.ensure(serial)
    c.require_unlocked(serial)
    if method=='asset-list-phone':
        # Fixed roots, bounded listing; filenames are data, never shell commands.
        raw=c.adb.text(serial,['shell','sh','-c',shlex.quote('find /sdcard/Download/PhoneLife /sdcard/Pictures /sdcard/Download -maxdepth 3 -type f 2>/dev/null | head -c 32768')],timeout=12)
        items=[];seen=set()
        for path in raw.splitlines():
            if path in seen or not path.startswith(PUBLIC_ROOTS) or len(path)>500 or '..' in path.split('/') or any(ord(ch)<32 for ch in path):continue
            mime=FORMATS.get(Path(path).suffix.lower())
            if mime:
                seen.add(path);items.append({'phonePath':path,'filename':Path(path).name,'mime':mime,'origin':'phone-public-media; content not yet inspected'})
            if len(items)>=80:break
        return {'items':items,'bounded':True,'contentRead':False}
    if method=='asset-read-phone':
        path=params.get('phonePath')
        if not isinstance(path,str) or len(path)>500 or not path.startswith(PUBLIC_ROOTS) or '..' in path.split('/') or any(ch in path for ch in '\x00\r\n') or Path(path).suffix.lower() not in FORMATS:
            raise Error('ASSET_PATH_DENIED','Only explicitly selected pictures/downloads can enter the personal collection')
        # Refuse symbolic links and oversized files BEFORE reading; the shell
        # repeats this evidence in the same command as cat (transport also guarded).
        quoted=shlex.quote(path)
        script=f'if [ -L {quoted} ] || [ ! -f {quoted} ]; then exit 98; fi; resolved=$(readlink -f {quoted}) || exit 98; case "$resolved" in /storage/emulated/0/Pictures/*|/storage/emulated/0/Download/*|/sdcard/Pictures/*|/sdcard/Download/*) ;; *) exit 98 ;; esac; n=$(wc -c < "$resolved"); if [ "$n" -le 0 ] || [ "$n" -gt 16777216 ]; then exit 98; fi; exec cat "$resolved"'
        data=c.adb.run(serial,['exec-out','sh','-c',script],timeout=30)
        if not data or len(data)>16*1024*1024:raise Error('ASSET_SIZE_LIMIT','Personal asset is empty or exceeds16MiB')
        return {'data':base64.b64encode(data).decode('ascii'),'filename':Path(path).name,'bytes':len(data),'phonePath':path}
    if method=='asset-share':
        filename=params.get('filename');target=params.get('target');mime=params.get('mime')
        if not isinstance(filename,str) or not re.fullmatch(r'[0-9a-f-]{36}\.[a-z0-9]+',filename) or target not in ('qq','wechat') or FORMATS.get(Path(filename).suffix)!=mime:
            raise Error('INVALID_PARAMS','Invalid personal asset sharing request')
        root=Path(os.environ.get('PHONE_LIFE_ASSET_ROOT',''))
        if not root.is_absolute() or root.is_symlink():raise Error('ASSET_ROOT_UNAVAILABLE','Host personal collection root is unavailable')
        source=root/filename
        if not source.is_file() or source.is_symlink() or source.resolve()!=source or source.stat().st_nlink!=1 or not 0<source.stat().st_size<=16*1024*1024:
            raise Error('ASSET_PATH_DENIED','Only an intact regular personal-collection file may be shared')
        destination='/sdcard/Download/PhoneLife/'+filename
        # ADB push cannot carry the recovered-transport in-session guard. Adb.run
        # refuses it under anonymous recovery rather than transferring to a guess.
        c.adb.run(serial,['shell','mkdir','-p','/sdcard/Download/PhoneLife'])
        c.adb.run(serial,['push',str(source),destination],timeout=60)
        canonical_destination=c.adb.text(serial,['shell','readlink','-f',destination]).strip()
        if canonical_destination!='/storage/emulated/0/Download/PhoneLife/'+filename:
            raise Error('ASSET_PATH_DENIED','Unexpected shared-storage mapping; no share intent dispatched')
        def indexed_uri():
            rows=c.adb.text(serial,['shell','content','query','--uri','content://media/external/file','--projection','_id:_display_name:mime_type','--where',shlex.quote("_data='"+canonical_destination+"'")])
            ids=re.findall(r'(?:^|\s)_id=([0-9]+)(?:,|\s|$)',rows)
            return 'content://media/external/file/'+ids[0] if len(ids)==1 else None
        uri=indexed_uri()
        if uri is None:
            output=c.adb.text(serial,['shell','content','insert','--uri','content://media/external/file','--bind','_data:s:'+destination,'--bind','mime_type:s:'+mime,'--bind','_display_name:s:'+filename])
            found=re.search(r'content://media/external/file/[0-9]+',output)
            uri=found.group() if found else indexed_uri()
        if not uri:raise Error('ASSET_SHARE_UNVERIFIED','File staged but media URI was not confirmed; do not repeat sends')
        package='com.tencent.mobileqq' if target=='qq' else 'com.tencent.mm'
        c.adb.run(serial,['shell','am','start','-a','android.intent.action.SEND','-t',mime,'--eu','android.intent.extra.STREAM',uri, '--grant-read-uri-permission','-p',package])
        return {'prepared':True,'sent':False,'recipientSelectionRequired':True,'target':target,'phonePath':destination,'mime':mime,'verification':'Android share intent dispatched; inspect actual recipient surface and preview before explicit app send'}
    if method in ('voice-message','play-audio'):
        filename=params.get('filename');mime=params.get('mime')
        audio_formats={'.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4'}
        if not isinstance(filename,str) or not re.fullmatch(r'[0-9a-f-]{36}\.(?:wav|mp3|m4a)',filename) or audio_formats.get(Path(filename).suffix)!=mime:
            raise Error('INVALID_PARAMS','Invalid audio playback asset request')
        root=Path(os.environ.get('PHONE_LIFE_ASSET_ROOT',''))
        if not root.is_absolute() or root.is_symlink():raise Error('ASSET_ROOT_UNAVAILABLE','Host personal collection root is unavailable')
        source=root/filename
        if not source.is_file() or source.is_symlink() or source.resolve()!=source or source.stat().st_nlink!=1 or not 0<source.stat().st_size<=16*1024*1024:
            raise Error('ASSET_PATH_DENIED','Only an intact regular personal-collection audio file may be played')
        payload={'filename':filename}
        timeout=125.0
        if method=='voice-message':
            x=params.get('x');y=params.get('y')
            if type(x) is not int or type(y) is not int or not (0<=x<=20000 and 0<=y<=20000):
                raise Error('INVALID_PARAMS','voice-message requires integer screen coordinates x and y')
            offset_ms=params.get('offsetMs',0)
            max_duration_ms=params.get('maxDurationMs',55000)
            if type(offset_ms) is not int or not 0<=offset_ms<=600000:
                raise Error('INVALID_PARAMS','offsetMs must be integer 0..600000')
            if type(max_duration_ms) is not int or not 1000<=max_duration_ms<=57000:
                raise Error('INVALID_PARAMS','maxDurationMs must be integer 1000..57000')
            payload.update({'holdX':x,'holdY':y,'offsetMs':offset_ms,'maxDurationMs':max_duration_ms})
            timeout=max_duration_ms/1000.0+25.0
        tmp='/data/local/tmp/pl_audio_'+filename
        uri='content://com.dsh.phonelife.voice.gesture/staged/'+filename
        c.adb.run(serial,['push',str(source),tmp],timeout=45)
        try:
            c.adb.run(serial,['shell','sh','-c',shlex.quote(f'content write --uri {uri} < {tmp}; st=$?; rm -f {tmp}; exit $st')],timeout=45)
        except Exception:
            try:
                c.adb.run(serial,['shell','rm','-f',tmp],timeout=8,check=False)
            except Exception:
                pass
            raise
        if method == 'voice-message':
            volume_restore, volume_used = _boost_media_volume(c, serial, min_ratio=0.42, target_ratio=0.48)
        else:
            volume_restore, volume_used = _boost_media_volume(c, serial, min_ratio=0.55, target_ratio=0.65)
        try:
            result=c._device_bridge(serial,'play_audio',payload,timeout)
        finally:
            restored = _restore_media_volume(c, serial, volume_restore)
        if result.get('status')=='unsupported':
            raise Error('PHONE_BRIDGE_UPDATE_REQUIRED','当前手机桥接版本不支持按住发语音条/音频播放，请在设置中重新安装内置手机组件')
        if volume_restore is not None and isinstance(result, dict):
            result['volumeBefore'] = volume_restore
            result['volumeUsed'] = volume_used
            result['volumeRestored'] = restored
        return result
    raise Error('UNKNOWN_METHOD','Unsupported personal media operation')
