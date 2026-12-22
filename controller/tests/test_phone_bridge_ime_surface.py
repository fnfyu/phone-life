import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / 'android' / 'voice-bridge' / 'app' / 'src' / 'main' / 'AndroidManifest.xml'
COMMANDS = ROOT / 'android' / 'voice-bridge' / 'app' / 'src' / 'main' / 'java' / 'com' / 'dsh' / 'phonelife' / 'voice' / 'BridgeCommands.java'
INPUT_METHOD_XML = ROOT / 'android' / 'voice-bridge' / 'app' / 'src' / 'main' / 'res' / 'xml' / 'phone_life_input_method.xml'
SERVICE = ROOT / 'android' / 'voice-bridge' / 'app' / 'src' / 'main' / 'java' / 'com' / 'dsh' / 'phonelife' / 'voice' / 'PhoneLifeInputMethodService.java'


class PhoneBridgeImeSurfaceTests(unittest.TestCase):
    def test_manifest_registers_a_real_input_method_service_with_metadata(self):
        manifest = MANIFEST.read_text(encoding='utf-8')
        self.assertIn('android:name=".PhoneLifeInputMethodService"', manifest)
        self.assertIn('android.permission.BIND_INPUT_METHOD', manifest)
        self.assertIn('android.view.InputMethod', manifest)
        self.assertIn('@xml/phone_life_input_method', manifest)
        self.assertTrue(INPUT_METHOD_XML.is_file())

    def test_bridge_exposes_only_explicit_ime_probe_and_compose_methods(self):
        commands = COMMANDS.read_text(encoding='utf-8')
        self.assertIn('"ime_probe".equals(method)', commands)
        self.assertIn('"ime_compose".equals(method)', commands)
        self.assertIn('PhoneLifeInputMethodService.probe', commands)
        self.assertIn('PhoneLifeInputMethodService.compose', commands)
        self.assertTrue(SERVICE.is_file())

    def test_ime_composition_shares_native_mutation_gate_and_seals_abandoned_work(self):
        service = SERVICE.read_text(encoding='utf-8')
        self.assertIn('PhoneLifeAccessibilityService.mutationGate()', service)
        self.assertIn('mutations.acquire(ticket)', service)
        self.assertIn('mutations.release(ticket)', service)
        self.assertIn('ticket.timeout()', service)

    def test_accessibility_send_seam_is_semantic_not_coordinate_based(self):
        provider = (ROOT / 'android' / 'voice-bridge' / 'app' / 'src' / 'main' / 'java' / 'com' / 'dsh' / 'phonelife' / 'voice' / 'GestureContentProvider.java').read_text(encoding='utf-8')
        accessibility = (ROOT / 'android' / 'voice-bridge' / 'app' / 'src' / 'main' / 'java' / 'com' / 'dsh' / 'phonelife' / 'voice' / 'PhoneLifeAccessibilityService.java').read_text(encoding='utf-8')
        self.assertIn('"send_visible".equals(method)', provider)
        self.assertIn('PhoneLifeAccessibilityService.sendVisible', provider)
        self.assertIn('public static void sendVisible', accessibility)
        self.assertNotIn('input tap', provider)


if __name__ == '__main__':
    unittest.main()
