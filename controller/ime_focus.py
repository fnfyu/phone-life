"""Read-only positive IME focus evidence for self-drawn QQ/WeChat text editors.

Never returns editor contents, hints, selection offsets, history or coordinates.
A synthetic node proves focus only, never draft emptiness or permission to write.
Unsupported/ambiguous metadata returns None, never a permissive guess.
"""
import hashlib
import re

PORTAL_IMES = {'com.mobilerun.portal/.input.MobilerunKeyboardIME', 'com.mobilerun.portal/com.mobilerun.portal.input.MobilerunKeyboardIME'}
OWN_IMES = {'com.dsh.phonelife.voice/.PhoneLifeInputMethodService', 'com.dsh.phonelife.voice/com.dsh.phonelife.voice.PhoneLifeInputMethodService'}
PACKAGES = {'com.tencent.mm', 'com.tencent.mobileqq'}
DIRECT = {
    'com.tencent.mm': {'com.tencent.mm.ui.mvvm.MvvmContactListUI', 'com.tencent.mm.ui.chatting.ChattingUI'},
    'com.tencent.mobileqq': {'com.tencent.mobileqq.activity.ChatActivity', 'com.tencent.mobileqq.activity.aio.AIOActivity', 'com.tencent.mobileqq.aio.activity.AIOActivity', 'com.tencent.mobileqq.activity.contact.SearchActivity', 'com.tencent.mobileqq.activity.SplashActivity'},
}
HINT_REQUIRED = {'com.tencent.mm.ui.LauncherUI', 'com.tencent.mm.plugin.fts.ui.FTSSearchUI', 'com.tencent.mm.plugin.fts.ui.FTSMainUI'}
VIEWS = {
    'com.tencent.mm': {'com.tencent.mm.ui.widget.MMEditText', 'android.widget.EditText', 'androidx.appcompat.widget.AppCompatEditText'},
    'com.tencent.mobileqq': {'com.tencent.mobileqq.widget.QQEditText', 'com.tencent.widget.XEditText', 'android.widget.EditText', 'androidx.appcompat.widget.AppCompatEditText'},
}
PRIVATE_ACTIVITY = re.compile(r'login|logon|auth|verify|verification|password|passwd|wallet|payment|pay|cash|money|bank|transfer|credential|security', re.I)
PRIVATE_HINT = re.compile(r'密码|验证码|支付|金额|转账|验证|登录|银行卡|卡号|口令|密钥|password|passcode|verify|otp|amount|money|payment|wallet|login|secret|\bpin\b', re.I)
PUBLIC_HINT = re.compile(r'搜索|消息|发送|聊天|search|message|chat', re.I)
HEADER = re.compile(r'(?m)^([ \t]*)mInputEditorInfo:[ \t]*\r?$')


def _without_history(raw):
    lines = []; history_indent = None
    for line in raw.splitlines():
        stripped = line.lstrip(' \t'); indent = len(line) - len(stripped)
        if history_indent is not None:
            if not stripped or indent > history_indent:
                continue
            history_indent = None
        if re.match(r'(?:m\w*Histor\w*|Histor\w*|(?:Input|Soft|Start)[\w ]*History)(?:\b|:)', stripped, re.I):
            history_indent = indent
            continue
        lines.append(line)
    return '\n'.join(lines)


def _one_field(block, name):
    values = re.findall(r'(?m)^[ \t]*' + re.escape(name) + r'=([^\s]+)(?:[ \t]|$)', block)
    return values[0] if len(values) == 1 else None


def ime_focus_node(ime_dump, activity_dump, selected_ime, expected_package, node_index):
    if not isinstance(expected_package, str) or expected_package not in PACKAGES or not isinstance(selected_ime, str) or selected_ime.strip() not in PORTAL_IMES | OWN_IMES or type(node_index) is not int or not 0 <= node_index <= 10000:
        return None
    if not isinstance(ime_dump, str) or len(ime_dump) > 2 * 1024 * 1024 or not isinstance(activity_dump, str) or len(activity_dump) > 8 * 1024 * 1024:
        return None
    # Multiple editor blocks anywhere are ambiguous, even if one claims to be current.
    if len(list(HEADER.finditer(ime_dump))) != 1:
        return None
    clean = _without_history(ime_dump)
    headers = list(HEADER.finditer(clean))
    if len(headers) != 1:
        return None
    header = headers[0]; indentation = len(header.group(1)); block_lines = []
    for line in clean[header.end():].splitlines():
        if not line.strip(): continue
        if len(line) - len(line.lstrip(' \t')) <= indentation: break
        # Extras/surroundingText are not authoritative editor fields and can contain text.
        if line.lstrip().startswith(('extras=', 'surroundingText=')): break
        block_lines.append(line)
    block = '\n'.join(block_lines)
    input_type, package = _one_field(block, 'inputType'), _one_field(block, 'packageName')
    if package != expected_package or input_type is None or not re.fullmatch(r'(?:0x[0-9a-fA-F]{1,8}|[0-9]{1,10})', input_type):
        return None
    number = int(input_type, 16 if input_type.lower().startswith('0x') else 10)
    if not 0 <= number <= 0x7fffffff or number & 0xf != 1 or number & 0xff0 not in {0, 0x40, 0x50}:
        return None
    # Current state booleans only; never scan editor contents/history for activation.
    state = clean[:header.start()]
    state_lines = '\n'.join(line for line in state.splitlines() if re.match(r'^[ \t]*m[A-Za-z][\w]*=', line))
    for flag in ('mShowRequested', 'mInputShown', 'mInputStarted', 'mInputViewStarted'):
        values = re.findall(r'(?<!\w)' + flag + r'=(true|false)(?=\s|$)', state_lines)
        if values != ['true']: return None
    current_ids = re.findall(r'(?<!\w)(?:mCurMethodId|mCurId)=([^\s]+)', state_lines)
    selected_family = OWN_IMES if selected_ime.strip() in OWN_IMES else PORTAL_IMES
    if current_ids and any(value not in selected_family for value in current_ids): return None
    served = re.findall(r'(?m)^[ \t]*mServedView=([A-Za-z][\w.$]*)\{([a-fA-F0-9]+)(?:[ \t]|\})', state_lines)
    if len(served) != 1 or served[0][0] not in VIEWS[expected_package]: return None
    components = set(re.findall(r'(?m)^[ \t]*(?:mResumedActivity|topResumedActivity|ResumedActivity)\b[^\r\n]*?\s([A-Za-z][\w.]*)/([A-Za-z0-9_.$]+)', activity_dump))
    if len(components) != 1: return None
    app, activity = next(iter(components))
    if app != expected_package: return None
    activity = app + activity if activity.startswith('.') else activity
    if PRIVATE_ACTIVITY.search(activity): return None
    hints = re.findall(r'(?m)^[ \t]*hintText=(.*?)(?:[ \t]+label=|$)', block)
    if len(hints) > 1: return None
    hint = hints[0] if hints and hints[0] not in {'null', ''} else ''
    if hint and PRIVATE_HINT.search(hint): return None
    type_lines = [line for line in block_lines if re.match(r'^[ \t]*inputType=', line)]
    options_fields = re.findall(r'(?<!\w)imeOptions=((?:0x[0-9a-fA-F]{1,8}|[0-9]{1,10}))(?=\s|$)', type_lines[0]) if len(type_lines) == 1 else []
    options = int(options_fields[0], 16 if options_fields[0].startswith('0x') else 10) if len(options_fields) == 1 else None
    # Verified Vivo WeChat ordinary compose case: hintless MULTILINE TEXT,
    # NO_ENTER_ACTION + DONE, current MMEditText and all positive state above.
    # This proves ordinary editing only, NOT recipient identity or permission to send.
    launcher_compose = app == 'com.tencent.mm' and activity == 'com.tencent.mm.ui.LauncherUI' and len(hints) == 1 and not hint and served[0][0] == 'com.tencent.mm.ui.widget.MMEditText' and (number & 0xff0) == 0 and bool(number & 0x20000) and options is not None and bool(options & 0x40000000) and (options & 0xff) == 6
    if activity not in DIRECT[app] and not (app == 'com.tencent.mm' and activity in HINT_REQUIRED and PUBLIC_HINT.search(hint)) and not launcher_compose:
        return None
    if hint and not PUBLIC_HINT.search(hint): return None
    role = 'search' if re.search(r'搜索|search', hint, re.I) or 'ContactList' in activity or '.fts.' in activity or activity.endswith('.SearchActivity') else 'message' if re.search(r'消息|发送|聊天|message|chat', hint, re.I) or activity in DIRECT.get('com.tencent.mobileqq', set()) or activity.endswith('.ChattingUI') else 'plain'
    identity = '|'.join((selected_ime.strip(), app, activity, served[0][0], served[0][1], str(number), str(options), role))
    return dict(id='ui-' + str(node_index), text='', description='IME核验的聊天/搜索文本焦点；没有可点击坐标',
                resourceId='phone-life:ime-focus', className=served[0][0], package=app, bounds=[0, 0, 0, 0],
                clickable=False, editable=True, focused=True, password=False, source='ime-focus',
                imeFocusKey=hashlib.sha256(identity.encode('utf-8')).hexdigest(), imeActivity=activity, imeInputType=number, imeOptions=options, imeEditorRole=role,
                imeTransport='phone-life-input-connection' if selected_ime.strip() in OWN_IMES else 'portal')
