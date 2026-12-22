"""Explicit leased playback bridge dispatch. No ASR engine, file writes, network or implicit lease pump.

The owner must renew before leaseMs (20 s default, 30 s max). Poll never renews or
starts capture. PCM crosses the phone/PC seam only when both start and poll
explicitly request hostProcessing; callers must not persist or cloud-upload it.
"""
from bridge_protocol import stream, validate_bridge_result

METHODS = frozenset({'hearing-start', 'hearing-renew', 'hearing-poll', 'hearing-stop'})


def dispatch_hearing(controller, command, args):
    # Lazy import avoids an import cycle when Controller.dispatch delegates here.
    from android_controller import ControllerError, integer, package_name, require_serial, VOICE_BRIDGE_PACKAGE
    if command not in METHODS or not isinstance(args, dict):
        raise ControllerError('INVALID_PARAMS', 'Invalid continuous hearing command')
    serial = require_serial(args.get('serial'))

    def boolean(key):
        value = args.get(key, False)
        if type(value) is not bool:
            raise ControllerError('INVALID_PARAMS', key + ' must be boolean')
        return value

    if command == 'hearing-start':
        package = package_name(args.get('package'))
        if package == VOICE_BRIDGE_PACKAGE:
            raise ControllerError('INVALID_PARAMS', 'An explicit external playback package is required')
        payload = dict(package=package, leaseMs=integer(args.get('leaseMs', 20000), 'leaseMs', 1000, 30000), hostProcessing=boolean('hostProcessing'))
    else:
        try:
            session = stream(args.get('sessionId'))
        except (ValueError, TypeError):
            raise ControllerError('INVALID_PARAMS', 'A phone-generated hearing sessionId is required') from None
        payload = dict(sessionId=session)
        if command == 'hearing-renew':
            payload['leaseMs'] = integer(args.get('leaseMs', 20000), 'leaseMs', 1000, 30000)
        elif command == 'hearing-poll':
            payload.update(after=integer(args.get('after', 0), 'after', 0, 9007199254740991), limit=integer(args.get('limit', 50), 'limit', 1, 100),
                           hostProcessing=boolean('hostProcessing'), chunkAfter=integer(args.get('chunkAfter', 0), 'chunkAfter', 0, 9007199254740991),
                           chunkLimit=integer(args.get('chunkLimit', 8), 'chunkLimit', 1, 8))
    controller.ensure(serial)
    if command == 'hearing-start':
        controller.require_unlocked(serial)
    # Exactly one call, including ambiguous failures; no retries, permission changes or mic fallback.
    result = controller._device_bridge(serial, command.replace('-', '_'), payload, 8)
    if result.get('status') == 'unsupported':
        raise ControllerError('PHONE_BRIDGE_UPDATE_REQUIRED', 'Installed bridge lacks continuous hearing; update the unified APK')
    try:
        return validate_bridge_result(command, result, payload)
    except (ValueError, TypeError, KeyError, OverflowError):
        raise ControllerError('PHONE_BRIDGE_INVALID_RESULT', 'Invalid bounded hearing result; do not automatically retry') from None
