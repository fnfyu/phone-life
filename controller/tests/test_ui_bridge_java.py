"""Compile/run the exact Android UI proof/ledger module with fake ports. No device calls."""
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class UiBridgeJavaTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which('javac') and shutil.which('java'), 'standalone JDK unavailable')
    def test_production_ui_ledger_with_fake_accessibility_port(self):
        output = ROOT / 'test-results' / 'ui-bridge-java'
        output.mkdir(parents=True, exist_ok=True)
        app = ROOT / 'android' / 'voice-bridge' / 'app'
        sources = [app / 'src' / tree / 'java/com/dsh/phonelife/voice' / name for tree, name in
                   [('main', 'UiActionSession.java'), ('test', 'UiActionSessionTest.java')]]
        compile_result = subprocess.run([shutil.which('javac'), '--release', '11', '-encoding', 'UTF-8', '-d', str(output), *map(str, sources)], capture_output=True, text=True, timeout=30)
        self.assertEqual(compile_result.returncode, 0, compile_result.stderr)
        run = subprocess.run([shutil.which('java'), '-cp', str(output), 'com.dsh.phonelife.voice.UiActionSessionTest'], capture_output=True, text=True, timeout=15)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('UI ledger contract checks passed', run.stdout)


if __name__ == '__main__':
    unittest.main()
