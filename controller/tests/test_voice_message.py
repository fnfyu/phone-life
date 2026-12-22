import os
import tempfile
import unittest
import uuid
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from personal_assets import handle_assets


class DummyError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class FakeAdb:
    def __init__(self, volume_output=""):
        self.calls = []
        self.volume_output = volume_output

    def run(self, serial, args, **kwargs):
        self.calls.append((serial, args))
        return b""

    def text(self, serial, args, **kwargs):
        self.calls.append((serial, args))
        if "--get" in args:
            return self.volume_output
        return ""


class FakeController:
    def __init__(self, bridge_result=None, volume_output="", bridge_error=None):
        self.adb = FakeAdb(volume_output=volume_output)
        self.bridge_calls = []
        self.bridge_error = bridge_error
        self.bridge_result = bridge_result or {
            "status": "completed",
            "mode": "voice_message",
            "dispatched": True,
            "gestureStatus": "completed",
            "playbackStatus": "completed",
            "audioDurationMs": 4200,
            "playedDurationMs": 4200,
            "holdDurationMs": 5050,
        }

    def ensure(self, serial):
        pass

    def require_unlocked(self, serial):
        pass

    def _device_bridge(self, serial, method, payload, timeout):
        self.bridge_calls.append((serial, method, payload, timeout))
        if self.bridge_error:
            raise self.bridge_error
        return dict(self.bridge_result)


class VoiceMessageControllerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old_root = os.environ.get("PHONE_LIFE_ASSET_ROOT")
        os.environ["PHONE_LIFE_ASSET_ROOT"] = self.tmp.name
        self.filename = f"{uuid.uuid4()}.mp3"
        (Path(self.tmp.name) / self.filename).write_bytes(b"ID3-fake-mp3-data")

    def tearDown(self):
        if self.old_root is None:
            os.environ.pop("PHONE_LIFE_ASSET_ROOT", None)
        else:
            os.environ["PHONE_LIFE_ASSET_ROOT"] = self.old_root
        self.tmp.cleanup()

    def test_voice_message_stages_audio_and_invokes_play_audio_bridge(self):
        c = FakeController()
        out = handle_assets(
            c,
            "dev-1",
            "voice-message",
            {
                "filename": self.filename,
                "mime": "audio/mpeg",
                "x": 540,
                "y": 2170,
                "offsetMs": 1000,
                "maxDurationMs": 30000,
            },
            DummyError,
        )
        self.assertEqual(out["status"], "completed")
        push_calls = [args for _, args in c.adb.calls if args[0] == "push"]
        write_calls = [args for _, args in c.adb.calls if len(args) > 3 and "content write" in args[3]]
        self.assertEqual(len(push_calls), 1)
        self.assertEqual(len(write_calls), 1)
        self.assertEqual(len(c.bridge_calls), 1)
        serial, method, payload, _timeout = c.bridge_calls[0]
        self.assertEqual(serial, "dev-1")
        self.assertEqual(method, "play_audio")
        self.assertEqual(payload["holdX"], 540)
        self.assertEqual(payload["holdY"], 2170)
        self.assertEqual(payload["offsetMs"], 1000)
        self.assertEqual(payload["maxDurationMs"], 30000)

    def test_play_audio_without_hold_coordinates(self):
        c = FakeController({"status": "completed", "mode": "speaker", "dispatched": True})
        out = handle_assets(
            c,
            "dev-1",
            "play-audio",
            {"filename": self.filename, "mime": "audio/mpeg"},
            DummyError,
        )
        self.assertEqual(out["status"], "completed")
        self.assertEqual(c.bridge_calls[0][2], {"filename": self.filename})

    def test_unsupported_bridge_raises_update_required(self):
        c = FakeController({"status": "unsupported"})
        with self.assertRaises(DummyError) as ctx:
            handle_assets(
                c,
                "dev-1",
                "voice-message",
                {"filename": self.filename, "mime": "audio/mpeg", "x": 100, "y": 200},
                DummyError,
            )
        self.assertEqual(ctx.exception.code, "PHONE_BRIDGE_UPDATE_REQUIRED")

    def test_muted_phone_volume_is_boosted_and_restored_after_voice_message(self):
        c = FakeController(volume_output="[V] volume is 0 in range [0..15]\n")
        out = handle_assets(
            c,
            "dev-1",
            "voice-message",
            {"filename": self.filename, "mime": "audio/mpeg", "x": 540, "y": 2170},
            DummyError,
        )
        set_calls = [args for _, args in c.adb.calls if "--set" in args]
        self.assertEqual(set_calls, [
            ["shell", "cmd", "media_session", "volume", "--stream", "3", "--set", "7"],
            ["shell", "cmd", "media_session", "volume", "--stream", "3", "--set", "0"],
        ])
        self.assertEqual(out["volumeBefore"], 0)
        self.assertEqual(out["volumeUsed"], 7)
        self.assertTrue(out["volumeRestored"])

    def test_volume_is_still_restored_when_bridge_errors(self):
        c = FakeController(
            volume_output="[V] volume is 0 in range [0..15]\n",
            bridge_error=DummyError("BRIDGE_ERR", "boom"),
        )
        with self.assertRaises(DummyError):
            handle_assets(
                c,
                "dev-1",
                "play-audio",
                {"filename": self.filename, "mime": "audio/mpeg"},
                DummyError,
            )
        set_calls = [args for _, args in c.adb.calls if "--set" in args]
        self.assertEqual(set_calls[-1][-1], "0")


if __name__ == "__main__":
    unittest.main()
