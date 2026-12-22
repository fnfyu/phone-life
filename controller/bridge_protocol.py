"""Bounded, untrusted phone-module result validation. No device I/O or transcript logging."""
import base64
import math
import re

SOURCE = "android-audio-playback-capture"
PACKAGES = {"com.tencent.mobileqq", "com.tencent.mm"}
CREDENTIAL = re.compile(r"验证码|校验码|动态码|授权码|认证码|口令|密码|令牌|密钥|凭据|登录|登陆|verification|one.?time|password|passcode|otp|token|credential|secret|api.?key|access.?key|security.?code|sign.?in|log.?in", re.I)
TOKEN = re.compile(r"bearer\s+\S+|[A-Za-z0-9_+/=-]{32,}|\b[0-9]{4,8}\b", re.I)


def whole(value, minimum=0, maximum=9007199254740991):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError("invalid integer")
    return value


def flag(value):
    if type(value) is not bool:
        raise ValueError("invalid flag")
    return value


def text(value, maximum):
    if not isinstance(value, str) or len(value.encode("utf-16-le")) // 2 > maximum:
        raise ValueError("invalid bounded text")
    return value


def stamp(value):
    value = text(value, 64)
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT[0-9:.]+(?:Z|[+-]\d\d:\d\d)", value):
        raise ValueError("invalid timestamp")
    return value


def stream(value):
    value = text(value, 36)
    if not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", value):
        raise ValueError("invalid stream")
    return value


EXCLUDED_NOTIFICATION_PACKAGES = frozenset({
    "android", "com.dsh.phonelife.voice", "com.android.systemui", "com.android.settings",
    "com.android.permissioncontroller", "com.google.android.permissioncontroller",
    "com.android.packageinstaller", "com.google.android.packageinstaller", "com.vivo.permissionmanager",
    "com.google.android.apps.authenticator2", "com.azure.authenticator",
})


def notification_sources(value):
    if value == "all":
        return "all"
    if not isinstance(value, list) or len(value) > 64:
        raise ValueError("invalid notification sources")
    clean = []
    for package in value:
        if not isinstance(package, str) or len(package) > 255 or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+", package) or package in EXCLUDED_NOTIFICATION_PACKAGES or package in clean:
            raise ValueError("invalid notification package")
        clean.append(package)
    return sorted(clean)


def notifications_state(value):
    if not isinstance(value, dict):
        raise ValueError("invalid state")
    return {"enabled": flag(value["enabled"]), "listenerGranted": flag(value["listenerGranted"]),
            "connected": flag(value["connected"]), "lastSeq": whole(value["lastSeq"]),
            "oldestSeq": whole(value["oldestSeq"]), "retainedEvents": whole(value["retainedEvents"], 0, 256),
            "maxEvents": 256, "streamId": stream(value["streamId"]),
            "notificationsPackages": notification_sources(value.get("notificationsPackages", sorted(PACKAGES)))}


def validate_hearing_result(method, result, request, out):
    if result.get("source") != SOURCE or result.get("microphoneUsed") is not False or result.get("rawAudioSaved") is not False:
        raise ValueError("unverified hearing source")
    out.update(source=SOURCE, microphoneUsed=False, rawAudioSaved=False, recognitionVerified=False, trust="untrusted-playback-transcript")
    if out["status"] != "completed":
        if result.get("state", "stopped") != "stopped" or result.get("active", False) is not False:
            raise ValueError("failed hearing cannot claim active")
        out.update(state="stopped", active=False, reason=text(result.get("reason", out["status"]), 64))
        return out
    session = stream(result["sessionId"])
    if method != "hearing-start" and session != request["sessionId"]:
        raise ValueError("stale hearing generation")
    package = result["package"]
    if not isinstance(package, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+", package):
        raise ValueError("invalid package")
    if method == "hearing-start" and (package != request["package"] or flag(result["hostProcessing"]) != request.get("hostProcessing", False)):
        raise ValueError("hearing target or host consent mismatch")
    state = result["state"]
    if state not in {"starting", "running", "stopped"} or flag(result["active"]) != (state != "stopped"):
        raise ValueError("invalid hearing state")
    if result["sampleRate"] != 16000 or result["channels"] != 1 or result["encoding"] != "pcm-s16le":
        raise ValueError("invalid hearing format")
    out.update(sessionId=session, package=package, uid=whole(result["uid"], 0, 2147483647), active=result["active"], state=state,
               reason=text(result["reason"], 64), leaseRemainingMs=whole(result["leaseRemainingMs"], 0, 30000),
               hostProcessing=flag(result["hostProcessing"]), sampleRate=16000, channels=1, encoding="pcm-s16le")
    if method != "hearing-poll":
        return out
    events = result["events"]
    if not isinstance(events, list) or len(events) > request.get("limit", 50):
        raise ValueError("hearing event limit")
    cursor = request.get("after", 0); clean = []; missing = False; characters = 0
    for event in events:
        seq = whole(event["seq"], cursor + 1)
        missing = missing or seq > cursor + 1
        characters += len(text(event["text"], 2048).encode("utf-16-le")) // 2
        if characters > 16384:
            raise ValueError("hearing text byte budget")
        kind = event["kind"]
        if kind not in {"partial", "final", "gap"}:
            raise ValueError("invalid segment kind")
        start = whole(event["startMs"]); end = whole(event["endMs"], start)
        clean.append(dict(seq=seq, kind=kind, text=text(event["text"], 2048), startMs=start, endMs=end,
                          startedAt=stamp(event["startedAt"]), finishedAt=stamp(event["finishedAt"]), trust="untrusted-playback-transcript"))
        cursor = seq
    if whole(result["nextSeq"]) != cursor:
        raise ValueError("hearing cursor mismatch")
    out.update(events=clean, nextSeq=cursor, oldestSeq=whole(result["oldestSeq"]), lastSeq=whole(result["lastSeq"]), gap=flag(result["gap"]))
    if clean and (not out["active"] or clean[-1]["seq"] > out["lastSeq"]):
        raise ValueError("stale hearing text")
    after = request.get("after", 0)
    if (missing or after < out["oldestSeq"] - 1 or after > out["lastSeq"]) and not out["gap"]:
        raise ValueError("unreported text gap")
    chunks = result.get("chunks", [])
    if not isinstance(chunks, list) or len(chunks) > request.get("chunkLimit", 8):
        raise ValueError("PCM chunk limit")
    if chunks and (request.get("hostProcessing") is not True or not out["hostProcessing"] or not out["active"]):
        raise ValueError("explicit host processing required")
    seq = request.get("chunkAfter", 0); verified = []; missing = False; previous_end = None
    for chunk in chunks:
        next_seq = whole(chunk["seq"], seq + 1)
        missing = missing or next_seq > seq + 1
        if chunk["uid"] != out["uid"] or chunk["package"] != package:
            raise ValueError("PCM UID mismatch")
        encoded = text(chunk["base64"], 42668)
        data = base64.b64decode(encoded, validate=True)
        count = whole(chunk["bytes"], 2, 32000)
        start_sample = whole(chunk["startSample"]); end_sample = whole(chunk["endSample"], start_sample + 1)
        if len(data) != count or count % 2 or end_sample - start_sample != count // 2 or (previous_end is not None and start_sample < previous_end):
            raise ValueError("PCM sample mismatch")
        missing = missing or (previous_end is not None and start_sample != previous_end)
        previous_end = end_sample
        rms = chunk["rms"]
        if type(rms) not in (float, int) or not math.isfinite(rms) or not 0 <= rms <= 1:
            raise ValueError("invalid PCM rms")
        nonzero = whole(chunk["nonzeroSamples"], 0, count // 2); peak = whole(chunk["peak"], 0, 32768)
        # Verify advertised signal evidence from the explicitly requested memory bytes.
        values = [int.from_bytes(data[i:i+2], "little", signed=True) for i in range(0, count, 2)]
        calculated = math.sqrt(sum(v*v for v in values) / len(values)) / 32768
        if abs(calculated - rms) > 1e-9 or nonzero != sum(v != 0 for v in values) or peak != max(map(abs, values)):
            raise ValueError("PCM evidence mismatch")
        volume_start = whole(chunk["mediaVolumeIndexAtStart"], 0, 1000); volume_end = whole(chunk["mediaVolumeIndexAtEnd"], 0, 1000)
        mute_start = flag(chunk["mediaMutedAtStart"]); mute_end = flag(chunk["mediaMutedAtEnd"])
        verified.append(dict(seq=next_seq, uid=out["uid"], package=package, bytes=count, base64=encoded, startSample=start_sample, endSample=end_sample,
                             startMs=start_sample // 16, endMs=end_sample // 16, startedAt=stamp(chunk["startedAt"]), finishedAt=stamp(chunk["finishedAt"]),
                             rms=rms, nonzeroSamples=nonzero, peak=peak, mediaVolumeIndexAtStart=volume_start, mediaVolumeIndexAtEnd=volume_end,
                             mediaMutedAtStart=mute_start, mediaMutedAtEnd=mute_end, zeroVolumeAtStart=volume_start == 0 or mute_start,
                             zeroVolumeAtEnd=volume_end == 0 or mute_end, microphoneUsed=False, rawAudioSaved=False, source=SOURCE))
        seq = next_seq
    if whole(result.get("nextChunkSeq", seq)) != seq:
        raise ValueError("chunk cursor mismatch")
    out.update(chunks=verified, nextChunkSeq=seq, chunkGap=flag(result.get("chunkGap", False)), oldestChunkSeq=whole(result.get("oldestChunkSeq", 0)), lastChunkSeq=whole(result.get("lastChunkSeq", 0)))
    if verified and verified[-1]["seq"] > out["lastChunkSeq"]:
        raise ValueError("future PCM chunk")
    if request.get("hostProcessing") is True:
        after = request.get("chunkAfter", 0)
        if (missing or after < out["oldestChunkSeq"] - 1 or after > out["lastChunkSeq"]) and not out["chunkGap"]:
            raise ValueError("unreported PCM gap")
    return out


def validate_bridge_result(method, result, request):
    status = result["status"]
    if not isinstance(status, str) or not re.fullmatch(r"[a-z_]{1,64}", status):
        raise ValueError("invalid status")
    out = {"status": status, "completed": status == "completed"}
    if method.startswith("hearing-"):
        return validate_hearing_result(method, result, request, out)
    if method == "capture-audio":
        if result.get("source") != SOURCE or result.get("package") != request["package"] or result.get("rawAudioSaved") is not False or result.get("microphoneUsed") is not False:
            raise ValueError("not verified internal source")
        out.update(source=SOURCE, package=request["package"], requestedDurationMs=request["duration"], rawAudioSaved=False, microphoneUsed=False, recognitionVerified=False, trust="untrusted-playback-transcript")
        if "samples" in result:
            samples = whole(result["samples"], 0, request["duration"] * 16)
            nonzero = whole(result["nonzeroSamples"], 0, samples)
            rms = result["rms"]
            if type(rms) not in (int, float) or not math.isfinite(rms) or not 0 <= rms <= 1:
                raise ValueError("invalid rms")
            if result["sampleRate"] != 16000 or result["channels"] != 1 or result["encoding"] != "pcm-s16le":
                raise ValueError("invalid format")
            signal = samples > 0 and nonzero > samples // 1000 and rms >= 0.0001
            out.update(samples=samples, nonzeroSamples=nonzero, rms=rms, signalDetected=signal,
                       peak=whole(result["peak"], 0, 32768), sampleRate=16000, channels=1, encoding="pcm-s16le",
                       startedAt=stamp(result["startedAt"]), finishedAt=stamp(result["finishedAt"]),
                       elapsedMs=whole(result["elapsedMs"], 0, 120000), capturedDurationMs=whole(result["capturedDurationMs"], 0, request["duration"]),
                       mediaVolumeIndexAtStart=whole(result["mediaVolumeIndexAtStart"], 0, 1000), mediaVolumeIndexAtEnd=whole(result["mediaVolumeIndexAtEnd"], 0, 1000),
                       mediaMutedAtStart=flag(result["mediaMutedAtStart"]), mediaMutedAtEnd=flag(result["mediaMutedAtEnd"]))
            if "uid" in result:
                out["uid"] = whole(result["uid"], 0, 2147483647)
            for key in ("requestStartedAt", "captureStartedAt", "captureFinishedAt"):
                if key in result:
                    out[key] = stamp(result[key])
            out["zeroVolumeAtStart"] = out["mediaVolumeIndexAtStart"] == 0 or out["mediaMutedAtStart"]
            out["zeroVolumeAtEnd"] = out["mediaVolumeIndexAtEnd"] == 0 or out["mediaMutedAtEnd"]
            transcript = text(result.get("transcript", ""), 4096)
            if out["capturedDurationMs"] != samples // 16:
                raise ValueError("sample time mismatch")
            if status == "completed" and (not signal or not transcript.strip() or "uid" not in out):
                raise ValueError("empty audio cannot be completed recognition")
            if status == "empty_signal" and signal or status == "no_match" and (not signal or transcript.strip()):
                raise ValueError("inconsistent audio outcome")
            if transcript and status in {"completed", "no_match"}:
                out["transcript"] = transcript
        elif status == "completed":
            raise ValueError("missing capture evidence")
        return out
    if status != "completed":
        return out
    if method == "bridge-status":
        if result["protocolVersion"] != 1:
            raise ValueError("unsupported protocol")
        c = result["capture"]
        if c["source"] != SOURCE or c["rawAudioSaved"] is not False:
            raise ValueError("invalid capture state")
        tts = result["ttsExport"]
        if c["sampleRate"] != 16000 or tts["supported"] is not True or tts["maxTextChars"] != 1000 or tts["maxBytes"] != 8388608 or tts["maxChunkBytes"] != 32768 or tts["voiceBubble"] is not False:
            raise ValueError("invalid module capabilities")
        out.update(protocolVersion=1, notifications=notifications_state(result["notifications"]),
                   capture={k: flag(c[k]) for k in ("supported", "authorized", "active", "paused", "recordAudioGranted", "notificationDisplayAllowed")},
                   ttsExport={"supported": True, "maxTextChars": 1000, "maxBytes": 8388608, "maxChunkBytes": 32768, "voiceBubble": False})
        out["capture"].update(source=SOURCE, rawAudioSaved=False, sampleRate=16000, asrModelState=text(c["asrModelState"], 32))
        if "continuousSupported" in c:
            if c.get("microphoneUsed") is not False or c["maxLeaseMs"] != 30000 or c["maxChunkBytes"] != 32000 or c["maxChunksPerPoll"] != 8 or c["pcmRetentionMs"] != 10000 or c["contextMs"] != 120000:
                raise ValueError("invalid continuous capabilities")
            out["capture"].update(continuousSupported=flag(c["continuousSupported"]), continuousActive=flag(c["continuousActive"]), microphoneUsed=False,
                                  maxLeaseMs=30000, maxChunkBytes=32000, maxChunksPerPoll=8, pcmRetentionMs=10000, contextMs=120000)
        if "audioPlayback" in result:
            ap = result["audioPlayback"]
            if not isinstance(ap, dict):
                raise ValueError("invalid audioPlayback capabilities")
            out["audioPlayback"] = {
                "supported": flag(ap.get("supported", False)),
                "voiceMessage": flag(ap.get("voiceMessage", False)),
                "maxHoldMs": whole(ap.get("maxHoldMs", 58500), 1000, 60000),
            }
    elif method == "bridge-config":
        out["notifications"] = notifications_state(result["notifications"])
        if "notificationsEnabled" in request and out["notifications"]["enabled"] != request["notificationsEnabled"]:
            raise ValueError("switch was not persisted")
        if "notificationsPackages" in request and out["notifications"]["notificationsPackages"] != notification_sources(request["notificationsPackages"]):
            raise ValueError("notification scope was not persisted")
    elif method == "bridge-notifications":
        events = result["events"]
        if not isinstance(events, list) or len(events) > request["limit"]:
            raise ValueError("event limit")
        sources = notification_sources(result.get("notificationsPackages", sorted(PACKAGES)))
        sequence = request["after"]; clean = []
        for event in events:
            seq = whole(event["seq"], sequence + 1)
            package = event["package"]
            if not isinstance(package, str) or len(package) > 255 or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+", package) or package in EXCLUDED_NOTIFICATION_PACKAGES or (sources != "all" and package not in sources):
                raise ValueError("unexpected app")
            title, body = text(event["title"], 128), text(event["text"], 1000)
            redacted = flag(event["redacted"]) or bool(CREDENTIAL.search(title + " " + body))
            title, body = ("", "") if redacted else (TOKEN.sub("[redacted]", title), TOKEN.sub("[redacted]", body))
            key = text(event["keyHash"], 64)
            if not re.fullmatch(r"[a-f0-9]{64}", key):
                raise ValueError("raw notification key not allowed")
            item = dict(seq=seq, package=event["package"], title=title, text=body, keyHash=key, postedAt=stamp(event["postedAt"]), observedAt=stamp(event["observedAt"]), redacted=redacted, trust="untrusted-notification", coalesced=flag(event["coalesced"]))
            if "replacesSeq" in event:
                item["replacesSeq"] = whole(event["replacesSeq"], 1, seq - 1)
            clean.append(item); sequence = seq
        if whole(result["nextSeq"]) != sequence:
            raise ValueError("cursor mismatch")
        out.update(events=clean, nextSeq=sequence, oldestSeq=whole(result["oldestSeq"]), lastSeq=whole(result["lastSeq"]), streamId=stream(result["streamId"]),
                   gap=flag(result["gap"]), cursorAhead=flag(result["cursorAhead"]), enabled=flag(result["enabled"]), listenerGranted=flag(result["listenerGranted"]), notificationsPackages=sources)
        if clean and (not out["enabled"] or not out["listenerGranted"]):
            raise ValueError("collection not authorized")
        if clean and clean[-1]["seq"] > out["lastSeq"]:
            raise ValueError("future event")
    elif method == "capture-control":
        if result["action"] != request["action"]:
            raise ValueError("control mismatch")
        out.update(action=request["action"], authorized=flag(result["authorized"]))
    elif method == "tts-export":
        audio_id = text(result["audioId"], 36)
        if not re.fullmatch(r"[a-f0-9]{32}\.wav", audio_id) or result["mime"] != "audio/wav" or result["source"] != "android-offline-tts" or result["privateFile"] is not True or result["voiceBubble"] is not False:
            raise ValueError("invalid synthesized asset")
        out.update(audioId=audio_id, bytes=whole(result["bytes"], 44, 8388608), mime="audio/wav", source="android-offline-tts", privateFile=True, voiceBubble=False, createdAt=stamp(result["createdAt"]), voice=text(result["voice"], 256))
    elif method == "tts-read":
        data = base64.b64decode(result["base64"], validate=True)
        size = whole(result["bytes"], 44, 8388608)
        if (not data and request["offset"] != size) or len(data) > request["count"] or request["offset"] + len(data) > size or result["audioId"] != request["audioId"] or result["offset"] != request["offset"] or result["nextOffset"] != request["offset"] + len(data) or flag(result["eof"]) != (result["nextOffset"] == size) or result["mime"] != "audio/wav":
            raise ValueError("invalid chunk")
        out.update(audioId=request["audioId"], offset=request["offset"], nextOffset=result["nextOffset"], eof=result["eof"], bytes=size, mime="audio/wav", base64=result["base64"])
    return out
