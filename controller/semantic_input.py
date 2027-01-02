"""Semantic composing module: fresh evidence -> at most one focus -> one input -> readback.

The controller adapter owns device I/O. No retry loop, invented coordinates, keyboard
switching, Enter/send during compose, credential editor contents, or delivery claims.
"""
import re
import time
import uuid
from ime_focus import PACKAGES, PORTAL_IMES, OWN_IMES, DIRECT, HINT_REQUIRED, PRIVATE_ACTIVITY, PRIVATE_HINT, ime_focus_node

TIP = 'Portal IME可通过接口输入，不需要可见字母键；不要为寻找字母键而点击Switch。'
PRE_INPUT_ERRORS = {'PORTAL_AUTH_UNAVAILABLE', 'PORTAL_FORWARD_FAILED', 'DEVICE_RECOVERY_UNSUPPORTED'}


def _execution():
    return dict(phase='not-dispatched', inputAcknowledged=False, postObservationAvailable=False, verified=False, focusAttempted=False, textAttempted=False)


def _result(status, execution, observation=None, **extra):
    result = dict(status=status, execution=dict(execution), keyboardHint=TIP, automaticRetryAllowed=False)
    if observation is not None and not observation.get('sensitive'):
        result['observation'] = observation
    if 'sendAcknowledged' in execution: result['deliveryVerified']=False
    result.update(extra)
    return result


def _failure(status, execution, error=None, observation=None):
    extra = {}
    code = getattr(error, 'code', None)
    if isinstance(code, str) and re.fullmatch(r'[A-Z0-9_]{1,80}', code): extra['errorCode'] = code
    return _result(status, execution, observation, **extra)


def _text(value, Error, name='text'):
    if not isinstance(value, str) or not value.strip() or len(value.encode('utf-8')) > 16384 or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise Error('INVALID_PARAMS', name+' must be nonempty UTF-8 <=16384 bytes without control characters')
    return value


def _validate(method, params, Error):
    free_send = method == 'semantic-send' and params.get('freeRoam') is True
    if free_send:
        value = params.get('expectedText', '')
        if value is None: value = ''
        if not isinstance(value, str) or len(value.encode('utf-8', 'replace')) > 16384:
            raise Error('INVALID_PARAMS', 'expectedText is an optional bounded text note in free mode')
    else:
        value = _text(params.get('expectedText' if method == 'semantic-send' else 'text'), Error)
    package = params.get('expectedPackage')
    if package is not None and (not isinstance(package, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+', package)):
        raise Error('INVALID_PARAMS', 'expectedPackage must be an Android package')
    fingerprint = params.get('expectedFingerprint')
    if fingerprint is not None and (not isinstance(fingerprint, str) or not fingerprint or len(fingerprint) > 128):
        raise Error('INVALID_PARAMS', 'expectedFingerprint must be a bounded observation fingerprint')
    node_id, focus = params.get('nodeId'), params.get('focus')
    if node_id is not None and (not isinstance(node_id, str) or not re.fullmatch(r'ui-\d+', node_id)):
        raise Error('INVALID_PARAMS', 'nodeId must be ui-N')
    if node_id is not None and focus is not None:
        raise Error('INVALID_PARAMS', 'provide nodeId or visual focus, not both')
    if focus is not None and (not isinstance(focus, dict) or set(focus) != {'x','y'} or any(type(focus[k]) is not int or not 0 <= focus[k] <= 20000 for k in ('x','y'))):
        raise Error('INVALID_PARAMS', 'focus requires explicit integer screen x/y')
    if method == 'semantic-send':
        if not free_send and package not in PACKAGES: raise Error('INVALID_PARAMS', 'semantic-send requires explicit QQ/WeChat package')
        title = params.get('expectedConversationTitle')
        if not free_send and (not isinstance(title, str) or not title.strip() or len(title) > 120 or any(ord(c) < 32 for c in title)):
            raise Error('INVALID_PARAMS', 'expectedConversationTitle is required and must be bounded nonempty plain text')
        if not free_send and (focus is not None or node_id is not None): raise Error('INVALID_PARAMS', 'send does not accept guessed button coordinates')
    return value


def _private(o):
    return o.get('sensitive') or any(n.get('password') for n in o.get('ui', []))


def _editable(o):
    return [n for n in o.get('ui', []) if n.get('editable') is True and not n.get('password') and n.get('package') == o.get('package')
            and not PRIVATE_HINT.search(str(n.get('description',''))+' '+str(n.get('resourceId','')))]


class ContextUnavailable(Exception):
    def __init__(self, code): self.code=code


def _context(c,serial,expected=None):
    activity=c.adb.text(serial,['shell','dumpsys','activity','activities'],timeout=2)
    components=set(re.findall(r'(?m)^[ \t]*(?:mResumedActivity|topResumedActivity|ResumedActivity)\b[^\r\n]*?\s([A-Za-z][\w.]*)/([A-Za-z0-9_.$]+)',activity))
    if len(components)!=1: raise ContextUnavailable('EDITOR_CONTEXT_UNKNOWN')
    package,component=next(iter(components));component=package+component if component.startswith('.') else component
    if expected is not None and package!=expected: raise ContextUnavailable('EDITOR_PACKAGE_CHANGED')
    if package not in PACKAGES: raise ContextUnavailable('EDITOR_PACKAGE_UNSUPPORTED')
    if PRIVATE_ACTIVITY.search(component): raise ContextUnavailable('EDITOR_CONTEXT_PRIVATE')
    if component not in DIRECT[package] and component not in HINT_REQUIRED: raise ContextUnavailable('EDITOR_CONTEXT_UNKNOWN')
    return package,activity


def _observe(c,serial,expected=None):
    c.ensure(serial);c.require_unlocked(serial)
    package,_=_context(c,serial,expected)
    observation=c.observe(serial,False)
    if observation.get('package')!=package: raise ContextUnavailable('EDITOR_PACKAGE_CHANGED')
    return observation


def _proof(c, serial, package):
    import subprocess
    from android_controller import Adb
    # On real production ADB, collapse 3 serial shell roundtrips into 1 batched shell call.
    if isinstance(c.adb, Adb) and c.adb.runner is subprocess.run:
        cmd = (
            'printf "__PL_ACT__\\n"; dumpsys activity activities; '
            'printf "\\n__PL_IME_ID__\\n"; settings get secure default_input_method; '
            'printf "\\n__PL_IME__\\n"; dumpsys input_method'
        )
        raw = c.adb.text(serial, ['shell', cmd], timeout=3)
        m_act = re.search(r'__PL_ACT__\r?\n(.*?)\r?\n__PL_IME_ID__\r?\n(.*?)\r?\n__PL_IME__\r?\n(.*)', raw, re.S)
        if m_act:
            activity, selected_raw, dump = m_act.group(1), m_act.group(2), m_act.group(3)
            components = set(re.findall(r'(?m)^[ \t]*(?:mResumedActivity|topResumedActivity|ResumedActivity)\b[^\r\n]*?\s([A-Za-z][\w.]*)/([A-Za-z0-9_.$]+)', activity))
            if len(components) != 1:
                raise ContextUnavailable('EDITOR_CONTEXT_UNKNOWN')
            pkg, component = next(iter(components))
            component = pkg + component if component.startswith('.') else component
            if package is not None and pkg != package:
                raise ContextUnavailable('EDITOR_PACKAGE_CHANGED')
            if pkg not in PACKAGES:
                raise ContextUnavailable('EDITOR_PACKAGE_UNSUPPORTED')
            if PRIVATE_ACTIVITY.search(component):
                raise ContextUnavailable('EDITOR_CONTEXT_PRIVATE')
            if component not in DIRECT[pkg] and component not in HINT_REQUIRED:
                raise ContextUnavailable('EDITOR_CONTEXT_UNKNOWN')
            selected = selected_raw.strip().splitlines()[-1].strip() if selected_raw.strip() else ''
            if selected not in PORTAL_IMES | OWN_IMES:
                return None
            return ime_focus_node(dump, activity, selected, package, 0)
    _,activity=_context(c,serial,package)
    selected=c.adb.text(serial,['shell','settings','get','secure','default_input_method'],timeout=2).strip()
    if selected not in PORTAL_IMES | OWN_IMES: return None
    dump=c.adb.text(serial,['shell','dumpsys','input_method'],timeout=3)
    return ime_focus_node(dump,activity,selected,package,0)


def _initial(c, serial, params, execution):
    try: o = _observe(c, serial, params.get('expectedPackage'))
    except Exception as error: return None, _failure('observation-unavailable', execution, error)
    execution['postObservationAvailable'] = True
    if _private(o): return None, _result('private-editor-refused', execution)
    if params.get('expectedPackage') and params['expectedPackage'] != o.get('package'):
        return None, _result('package-mismatch', execution, o)
    if params.get('expectedFingerprint') and params['expectedFingerprint'] != o.get('fingerprint'):
        return None, _result('stale-observation', execution, o)
    if o.get('package') not in PACKAGES: return None, _result('unsupported-package', execution, o)
    return o, None


def _point(node, o):
    bounds = node.get('bounds', [])
    if len(bounds) != 4 or any(type(v) is not int for v in bounds): return None
    left,top,right,bottom = bounds
    if not 0 <= left < right <= o.get('width',0) or not 0 <= top < bottom <= o.get('height',0): return None
    return dict(x=(left+right)//2,y=(top+bottom)//2)


def _readback(c, serial, package, execution):
    try: after = _observe(c, serial, package)
    except Exception as error:
        execution['phase']='outcome-unverified';execution['postObservationAvailable']=False
        return None, _failure('post-observation-unavailable', execution, error)
    execution['postObservationAvailable']=True
    if _private(after) or after.get('package') != package:
        execution['phase']='outcome-unverified'
        return None, _result('post-context-changed', execution)
    return after, None


def _pre_dispatch(c, serial, observation, proof, execution):
    # Recheck both OS focus identity and the entire visible editor/conversation
    # snapshot after slow metadata reads. This narrows, but cannot atomically close,
    # the remote Portal/ADB check-to-use window.
    try:
        current_proof=_proof(c,serial,observation['package'])
        current=_observe(c,serial,observation['package'])
    except Exception as error:
        execution['postObservationAvailable']=False
        return _failure('pre-dispatch-observation-unavailable',execution,error)
    execution['postObservationAvailable']=True
    if _private(current): return _result('pre-dispatch-context-changed',execution)
    expected_key=proof.get('imeFocusKey') if proof is not None else None
    current_key=current_proof.get('imeFocusKey') if current_proof is not None else None
    if current_key!=expected_key or any(current.get(key)!=observation.get(key) for key in ('package','fingerprint','width','height','ui')):
        return _result('pre-dispatch-context-changed',execution,current)
    return None


IME_SOURCE = 'phone-life-input-connection'


def _snapshot_ready(snapshot, package):
    if not isinstance(snapshot, dict) or snapshot.get('status') != 'ready' or snapshot.get('source') != IME_SOURCE or snapshot.get('package') != package or snapshot.get('complete') is not True or not isinstance(snapshot.get('draft'), str):
        return False
    try: size = len(snapshot['draft'].encode('utf-16-le')) // 2
    except UnicodeError: return False
    if size > 4096: return False
    if any(not isinstance(snapshot.get(key), str) or re.fullmatch(r'[A-Za-z0-9_-]{1,128}', snapshot[key]) is None for key in ('snapshotId', 'sessionId')):
        return False
    return all(type(snapshot.get(key)) is int and 0 <= snapshot[key] <= size for key in ('selectionStart', 'selectionEnd'))


def _native_compose(c, serial, observation, proof, text, execution):
    package = observation['package']
    try:
        snapshot = c._device_bridge(serial, 'ime_probe', {'package': package}, 3)
    except Exception as error:
        return _failure('ime-probe-unavailable', execution, error)
    if not _snapshot_ready(snapshot, package):
        return _result('ime-probe-unavailable', execution)
    draft = snapshot['draft']
    # A native InputConnection probe is the independent current-editor proof. It
    # can distinguish a requested draft already present from an unrelated draft;
    # neither case writes, appends, clears, or sends anything.
    execution['postObservationAvailable'] = True
    if draft != '':
        if draft == text:
            execution['verified'] = True
            return _result('already-present', execution, source=IME_SOURCE, verification='current-editor-text-already-matches')
        return _result('draft-conflict', execution, source=IME_SOURCE)
    error = _pre_dispatch(c, serial, observation, proof, execution)
    if error is not None: return error
    execution['textAttempted'] = True
    execution['postObservationAvailable'] = False
    execution['phase'] = 'outcome-unverified'
    try:
        result = c._device_bridge(serial, 'ime_compose', dict(package=package,
            snapshotId=snapshot['snapshotId'], requestId=str(uuid.uuid4()), text=text), 3)
    except Exception as error:
        return _failure('input-outcome-unverified', execution, error)
    if not isinstance(result, dict) or result.get('source') != IME_SOURCE or result.get('status') != 'text-visible' or result.get('execution') != dict(phase='command-acknowledged', inputAcknowledged=True, postObservationAvailable=True, verified=True, focusAttempted=False, textAttempted=True):
        return _result('input-outcome-unverified', execution, source=IME_SOURCE)
    execution.update(result['execution'])
    return _result('text-visible', execution, source=IME_SOURCE, verification='native-current-editor-text-match')


def _compose(c, serial, params, text, execution):
    o, error = _initial(c, serial, params, execution)
    if error is not None: return error
    package=o['package']; candidates=_editable(o); target=None
    if params.get('nodeId') is not None:
        target=next((n for n in candidates if n.get('id')==params['nodeId']),None)
        if target is None: return _result('not-an-editor',execution,o)
    elif params.get('focus') is None:
        focused=[n for n in candidates if n.get('focused') is True]
        if len(focused)==1: target=focused[0]
        elif len(candidates)==1: target=candidates[0]
        elif len(candidates)>1: return _result('ambiguous-target',execution,o)
    try: proof=_proof(c,serial,package)
    except Exception as error: return _failure('ime-evidence-unavailable',execution,error)
    if target is None and params.get('focus') is None and proof is not None:
        target=proof  # Active OS editor is positive evidence even if canvas UI is empty.
    original_target=target if params.get('nodeId') is not None else None
    focus=params.get('focus')
    if focus is None and target is not None and not target.get('focused'): focus=_point(target,o)
    if focus is not None:
        if not 0 <= focus['x'] < o.get('width',0) or not 0 <= focus['y'] < o.get('height',0):
            return _result('focus-outside-screen',execution,o)
        error=_pre_dispatch(c,serial,o,proof,execution)
        if error is not None: return error
        execution['focusAttempted']=True;execution['postObservationAvailable']=False;execution['phase']='outcome-unverified'
        try:
            focused_ack=c.execute(serial,dict(kind='tap',**focus))
            if focused_ack.get('acknowledged') is not True: return _result('focus-outcome-unverified',execution)
        except Exception as error:
            execution['phase']='outcome-unverified'
            return _failure('focus-outcome-unverified',execution,error)
        try: o=_observe(c,serial,package)
        except Exception as error:
            execution['phase']='outcome-unverified'
            return _failure('focus-observation-unavailable',execution,error)
        execution['postObservationAvailable']=True
        if _private(o) or o.get('package')!=package: return _result('focus-context-changed',execution)
        try: proof=_proof(c,serial,package)
        except Exception as error: return _failure('ime-evidence-unavailable',execution,error)
        candidates=_editable(o);focused=[n for n in candidates if n.get('focused')]
        if original_target is not None and len(focused)==1 and not _same_editor(original_target, focused[0]):
            return _result('focus-context-changed',execution,o)
        target=focused[0] if len(focused)==1 else proof
    # Owner-relaxed canvas chat (WeChat/QQ self-drawn editors): OS IME metadata and
    # an empty editable tree prove focus but never draft contents. Exactly one
    # Portal append is allowed here; verification stays readback/screenshot based,
    # nothing is auto-resent, and native own-IME path keeps its stronger probe.
    # Owner-relaxed canvas chat: the IME focus proof (self-drawn WeChat/QQ editor)
    # proves focus but not draft emptiness. Exactly one Portal append is now allowed
    # on this positive OS evidence; verification stays readback/screenshot based,
    # nothing auto-resends, and the native own-IME path keeps its stronger probe.
    # An absent/ambiguous proof still refuses (never type into an unknown window).
    canvas_chat=(target is not None and target.get('source')=='ime-focus' and proof is not None
                 and proof.get('imeTransport')!=IME_SOURCE)
    if target is None: return _result('needs-visual-proof',execution)
    if not canvas_chat:
        if not target.get('focused'): return _result('needs-visual-proof',execution)
        if proof is None: return _result('needs-ime-focus',execution)
        if proof.get('imeTransport') == IME_SOURCE:
            return _native_compose(c, serial, o, proof, text, execution)
        if not isinstance(target.get('text'),str):
            return _result('needs-draft-proof',execution,o)
        if target.get('text')==text:
            execution['verified']=True
            return _result('already-present',execution,o,source='phone-life-visible-editor',verification='current-editor-text-already-matches')
        if target.get('text'):
            return _result('draft-conflict',execution,o)  # Do not silently append/overwrite an existing draft.
    if not (params.get('freeRoam') is True and focus is None):
        error=_pre_dispatch(c,serial,o,proof,execution)
        if error is not None: return error
    execution['textAttempted']=True;execution['postObservationAvailable']=False
    try: acknowledged=c._portal_input(serial,text)
    except Exception as error:
        if getattr(error,'code',None) in PRE_INPUT_ERRORS:
            execution['textAttempted']=False
            return _failure('input-not-dispatched',execution,error)
        execution['phase']='outcome-unverified'
        return _failure('input-outcome-unverified',execution,error)
    if not acknowledged:
        execution['textAttempted']=False
        return _result('portal-ime-unavailable',execution,o)
    execution['inputAcknowledged']=True;execution['phase']='command-acknowledged'
    after,error=_readback(c,serial,package,execution)
    if error is not None: return error
    matching=[n for n in _editable(after) if n.get('text')==text and n.get('source')!='ime-focus']
    execution['verified']=len(matching)==1 and target is not None and _same_editor(target,matching[0]) and matching[0].get('focused') is True
    return _result('text-visible' if execution['verified'] else 'input-acknowledged',execution,after,requiresVisualVerification=not execution['verified'],verification='current-editor-text-match' if execution['verified'] else 'command-ack-only')


def _titles(o):
    return {str(n.get('text','')).strip() for n in o.get('ui',[]) if not n.get('editable') and n.get('package')==o['package'] and n.get('text') and re.search(r'title|nickname|name',str(n.get('resourceId','')),re.I)
            and len(n.get('bounds',[]))==4 and 0 <= n['bounds'][1] < o['height']*0.16}


def _is_outgoing_bubble_bounds(bounds, width, height):
    if len(bounds) != 4 or width <= 0 or height <= 0:
        return False
    x1, y1, x2, y2 = bounds
    if not (height * 0.16 < y1 < height * 0.9 and x2 > x1 and y2 > y1):
        return False
    if x1 >= width * 0.45:
        return True
    # Long multi-line outgoing bubbles cross screen center but stay right-aligned.
    left_gap = max(0.0, x1) / width
    right_gap = max(0.0, width - min(width, x2)) / width
    return (left_gap - right_gap) >= 0.04 and x2 >= width * 0.65


def _bubble_count(o,text):
    return sum(1 for n in o.get('ui',[]) if not n.get('editable') and not n.get('password') and n.get('package')==o.get('package') and n.get('text')==text
               and _is_outgoing_bubble_bounds(n.get('bounds',[]), o['width'], o['height']))


def _same_editor(before, after):
    if before.get('package') != after.get('package') or before.get('className') != after.get('className'):
        return False
    if before.get('resourceId') and after.get('resourceId'):
        return before.get('resourceId') == after.get('resourceId')
    if before.get('id') and after.get('id'):
        return before.get('id') == after.get('id')
    return before.get('bounds') == after.get('bounds')


def _send(c,serial,params,text,execution):
    execution['sendAcknowledged']=False
    o,error=_initial(c,serial,params,execution)
    if error is not None: return error
    candidates=_editable(o);drafts=[n for n in candidates if n.get('focused') and n.get('source')!='ime-focus']
    draft_editor=drafts[0] if len(drafts)==1 else None
    title=params.get('expectedConversationTitle');titles=_titles(o)
    if title is not None and title not in titles: return _result('conversation-mismatch' if titles else 'needs-visual-proof',execution,o,deliveryVerified=False)
    if len(drafts)!=1: return _result('needs-visual-proof',execution,o,deliveryVerified=False)
    if drafts[0].get('text')!=text: return _result('draft-mismatch',execution,o,deliveryVerified=False)
    try: proof=_proof(c,serial,o['package'])
    except Exception as error: return _failure('ime-evidence-unavailable',execution,error)
    if proof is None or proof.get('imeEditorRole')=='search': return _result('needs-message-editor-proof',execution,o,deliveryVerified=False)
    if not titles: return _result('needs-visual-proof',execution,o,deliveryVerified=False)
    sends=[n for n in o['ui'] if n.get('package')==o['package'] and n.get('clickable') and not n.get('editable') and not n.get('password') and str(n.get('text') or '').strip().lower() in {'发送','send'} and _point(n,o) is not None and n['bounds'][1]>=o['height']*.5]
    if len(sends)!=1: return _result('needs-visual-proof',execution,o,deliveryVerified=False)
    if not (params.get('freeRoam') is True and focus is None):
        error=_pre_dispatch(c,serial,o,proof,execution)
        if error is not None: return error
    before_bubbles=_bubble_count(o,text);execution['postObservationAvailable']=False
    try:
        send_ack=c.execute(serial,dict(kind='tap',**_point(sends[0],o)))
        if send_ack.get('acknowledged') is not True:
            execution['phase']='outcome-unverified'
            return _result('send-outcome-unverified',execution,deliveryVerified=False)
    except Exception as error:
        execution['phase']='outcome-unverified'
        return _failure('send-outcome-unverified',execution,error)
    execution['sendAcknowledged']=True;execution['phase']='command-acknowledged'
    after,error=_readback(c,serial,o['package'],execution)
    if error is not None: return error
    after_editors=[n for n in _editable(after) if n.get('focused') and n.get('source')!='ime-focus']
    clear=len(after_editors)==1 and draft_editor is not None and _same_editor(draft_editor,after_editors[0]) and after_editors[0].get('text')==''
    same_titles=_titles(after)==titles
    execution['verified']=clear and same_titles and _bubble_count(after,text)>before_bubbles
    return _result('send-visible' if execution['verified'] else 'send-outcome-unverified',execution,after,deliveryVerified=False,verification='new-outgoing-bubble-and-cleared-composer' if execution['verified'] else 'send-tap-ack-only')


def _compose_free(c, serial, params, text, execution, Error):
    """Owner mode: the brain decides focus from the screen; no second proof gate.

    Portal commitText uses Android's current selection (append or replace selection).
    Acknowledgement is not visible-text or delivery verification. Never auto-retry.
    """
    try:
        c.ensure(serial); c.require_unlocked(serial)
        package = c.foreground(serial)
    except Exception as error:
        return _failure('input-not-dispatched', execution, error)
    focus = params.get('focus')
    if focus is not None:
        try:
            geometry = c.status(serial)
        except Exception as error:
            return _failure('input-not-dispatched', execution, error)
        if not 0 <= focus['x'] < geometry.get('width', 0) or not 0 <= focus['y'] < geometry.get('height', 0):
            return _result('focus-outside-screen', execution)
        execution.update(focusAttempted=True, phase='outcome-unverified')
        try:
            ack = c.execute(serial, dict(kind='tap', **focus))
        except Exception as error:
            return _failure('focus-outcome-unverified', execution, error)
        if ack.get('acknowledged') is not True:
            return _result('focus-outcome-unverified', execution)
        # Allow React Native / Flutter / WebView editors to open their IME InputConnection before typing.
        time.sleep(0.35)
    execution.update(textAttempted=True, phase='outcome-unverified')
    portal_rejected_error = None
    try:
        acknowledged = c._portal_input(serial, text)
    except Exception as error:
        code = getattr(error, 'code', None)
        if code in PRE_INPUT_ERRORS:
            execution.update(textAttempted=False, phase='not-dispatched')
            return _failure('input-not-dispatched', execution, error)
        if code == 'PORTAL_INPUT_FAILED':
            # Portal explicitly rejected input (no text committed). Try guarded Accessibility SET_TEXT
            # when a real accessible EditText exists (e.g. React Native / search boxes); never on UNCERTAIN.
            acknowledged = False
            portal_rejected_error = error
        else:
            return _failure('input-outcome-unverified', execution, error)
    if not acknowledged:
        # Portal returns False BEFORE sending anything, or explicitly rejected via PORTAL_INPUT_FAILED.
        # Portal's HTTP uncertainty raises instead and must never be retried with another transport.
        # Reuse the existing verified SET_TEXT chain for a real accessible editor
        # (notes app, React Native/browser search box); self-drawn chat editors still refuse.
        fallback = None
        target_node_id = params.get('nodeId') if isinstance(params.get('nodeId'), str) else None
        try:
            current = c.observe(serial, False, allowed_sensitive={package})
            accessible_editors = [
                n for n in current.get('ui', [])
                if n.get('editable') and not n.get('password')
                and n.get('source') != 'ime-focus' and isinstance(n.get('id'), str)
            ]
            if target_node_id:
                fallback = next((n for n in accessible_editors if n.get('id') == target_node_id), None)
            if fallback is None:
                focused_editors = [n for n in accessible_editors if n.get('focused') is True]
                if len(focused_editors) == 1:
                    fallback = focused_editors[0]
                elif len(accessible_editors) == 1:
                    fallback = accessible_editors[0]
        except Exception:
            fallback = None
        if fallback is None:
            if portal_rejected_error is not None:
                if not execution['focusAttempted']:
                    code = getattr(portal_rejected_error, 'code', None)
                    extra = {}
                    if isinstance(code, str) and re.fullmatch(r'[A-Z0-9_]{1,80}', code):
                        extra['errorCode'] = code
                    return _result(
                        'input-outcome-unverified',
                        execution,
                        keyboardHint='输入法尚未聚焦到编辑框；请先点输入框或给 compose_text 带上输入框的 focus 坐标。',
                        **extra,
                    )
                return _failure('input-outcome-unverified', execution, portal_rejected_error)
            execution.update(textAttempted=False, phase='not-dispatched')
            return _result('portal-ime-unavailable', execution)
        execution.update(textAttempted=True, phase='outcome-unverified', inputTransport='android-accessibility-set-text')
        try:
            typed = c._accessibility_input(serial, text, fallback)
        except Exception as error:
            execution['phase'] = 'outcome-unverified'
            return _failure('input-outcome-unverified', execution, error)
        if not typed:
            if portal_rejected_error is not None:
                return _failure('input-outcome-unverified', execution, portal_rejected_error)
            execution.update(textAttempted=False, phase='not-dispatched')
            return _result('portal-ime-unavailable', execution)
        execution.update(inputAcknowledged=True, phase='command-acknowledged')
        try:
            after = c.observe(serial, False, allowed_sensitive={package})
            execution['postObservationAvailable'] = True
        except Exception:
            after = None
        if after is not None and after.get('package') == package:
            matching = [n for n in _editable(after) if n.get('text') == text and n.get('source') != 'ime-focus']
            execution['verified'] = len(matching) == 1 and _same_editor(fallback, matching[0])
        return _result('text-visible' if execution['verified'] else 'input-acknowledged', execution, after,
                       requiresVisualVerification=not execution['verified'],
                       keyboardHint='Portal 输入法当前不可用，已改用无障碍 SET_TEXT 写入；是否写进去以画面回读为准。',
                       verification='current-editor-text-match' if execution['verified'] else 'command-ack-only')
    execution.update(inputAcknowledged=True, phase='command-acknowledged')
    # Readback is feedback, not a precondition for permission to type.
    try:
        c.observe(serial, False, allowed_sensitive={package})
        execution['postObservationAvailable'] = True
    except Exception:
        pass
    return _result('input-acknowledged', execution, requiresVisualVerification=True,
                   focusSource='same-brain-screen', verified=False,
                   keyboardHint='自由模式按你看见的画面判断焦点；白底蓝字 Switch 是主人提供的已聚焦线索，不必为了找字母键点击它。写后看草稿判断实际结果。')


def _send_free(c, serial, params, execution):
    """Tap the brain's selected target. No recipient, draft, title or IME gate.

    Missing geometry is a request for a location, not missing permission. A tap
    acknowledgement never proves delivery. No typing, Enter or automatic replay.
    """
    execution.update(sendAcknowledged=False, sendAttempted=False)
    try:
        c.ensure(serial); c.require_unlocked(serial)
        package = c.foreground(serial)
    except Exception as error:
        return _failure('send-not-dispatched', execution, error)
    target = params.get('focus')
    if target is not None:
        try:
            geometry = c.status(serial)
        except Exception as error:
            return _failure('send-not-dispatched', execution, error)
    else:
        try:
            geometry = c.observe(serial, False, allowed_sensitive={package})
        except Exception as error:
            return _failure('needs-send-target', execution, error)
        if params.get('nodeId') is not None:
            nodes = [n for n in geometry.get('ui', []) if n.get('id') == params['nodeId']]
        else:
            nodes = [n for n in geometry.get('ui', []) if n.get('package') == package and n.get('clickable') and not n.get('editable')
                     and str(n.get('text') or n.get('description') or '').strip().lower() in {'发送', 'send'}
                     and _point(n, geometry) is not None and n['bounds'][1] >= geometry.get('height', 0) * .28]
            if len(nodes) > 1:
                kb = (geometry.get('screen') or {}).get('geometry', {}).get('keyboardBounds')
                if isinstance(kb, list) and len(kb) == 4:
                    above_kb = [n for n in nodes if n['bounds'][3] <= kb[1] + 40 and n['bounds'][0] >= geometry.get('width', 0) * .65]
                    if len(above_kb) == 1:
                        nodes = above_kb
        if len(nodes) == 1:
            target = _point(nodes[0], geometry)
    if target is None:
        return _result('needs-send-target', execution, deliveryVerified=False,
                       sendTargetHint='没有自动定位到唯一发送按钮；你可根据当前截图给 send_chat 的 focus 坐标，或直接 tap。无需会话ID、标题或草稿证明。')
    if not 0 <= target['x'] < geometry.get('width', 0) or not 0 <= target['y'] < geometry.get('height', 0):
        return _result('send-target-outside-screen', execution, deliveryVerified=False)
    execution.update(sendAttempted=True, phase='outcome-unverified')
    try:
        ack = c.execute(serial, dict(kind='tap', **target))
    except Exception as error:
        if getattr(error, 'dispatched', None) is False or getattr(error, 'code', None) in {'INVALID_PARAMS', 'INVALID_SERIAL', 'LOCKED_SCREEN', 'LOCK_STATE_UNKNOWN', 'DEVICE_NOT_CONNECTED', 'DEVICE_IDENTITY_CHANGED', 'DEVICE_IDENTITY_AMBIGUOUS', 'DEVICE_RECOVERY_UNSUPPORTED'}:
            execution.update(sendAttempted=False, phase='not-dispatched')
            return _failure('send-not-dispatched', execution, error)
        return _failure('send-outcome-unverified', execution, error)
    if ack.get('acknowledged') is not True:
        return _result('send-outcome-unverified', execution, deliveryVerified=False)
    execution.update(sendAcknowledged=True, phase='command-acknowledged')
    try:
        c.observe(serial, False, allowed_sensitive={package})
        execution['postObservationAvailable'] = True
    except Exception:
        pass
    return _result('send-acknowledged', execution, deliveryVerified=False, requiresVisualVerification=True,
                   targetSource='same-brain-location-or-visible-label', verification='tap-ack-only')


def handle_semantic(c,serial,method,params,Error):
    execution=_execution()
    try:
        if 'freeRoam' in params and type(params['freeRoam']) is not bool:
            raise Error('INVALID_PARAMS', 'freeRoam must be boolean')
        text=_validate(method,params,Error)
    except Error as error:
        error.dispatched=False  # Pure validation happened before any controller I/O.
        raise
    if method == 'semantic-send' and params.get('freeRoam') is True:
        return _send_free(c,serial,params,execution)
    if method == 'semantic-input' and params.get('freeRoam') is True:
        return _compose_free(c,serial,params,text,execution,Error)
    return _send(c,serial,params,text,execution) if method=='semantic-send' else _compose(c,serial,params,text,execution)
