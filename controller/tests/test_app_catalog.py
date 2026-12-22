import sys
import unittest
from pathlib import Path
from unittest.mock import Mock
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from android_controller import Controller, ControllerError

class AppCatalogTests(unittest.TestCase):
    def fixture(self):
        adb = Mock()
        adb.text.return_value = 'package:com.example.music\npackage:com.example.hidden\n'
        controller = Controller(adb)
        controller.ensure = Mock()
        return controller

    def test_real_labels_and_explicit_unavailable_metadata_are_preserved(self):
        controller = self.fixture()
        rows = [{'package': 'com.example.music', 'label': '音乐', 'labelStatus': 'available'},
                {'package': 'com.example.hidden', 'label': 'com.example.hidden', 'labelStatus': 'unavailable'}]
        controller._device_bridge = Mock(return_value={'status': 'completed', 'items': rows})
        self.assertEqual(controller.apps('FIXTURE'), rows)
        controller._device_bridge.assert_called_once_with('FIXTURE', 'app_labels', {'packages': ['com.example.music', 'com.example.hidden']}, 8)

    def test_wrong_package_binding_is_rejected(self):
        controller = self.fixture()
        controller._device_bridge = Mock(return_value={'status': 'completed', 'items': [{'package':'wrong'}, {}]})
        with self.assertRaises(ControllerError) as result:
            controller.apps('FIXTURE')
        self.assertEqual(result.exception.code, 'INVALID_APP_CATALOG')

    def test_missing_bridge_capability_is_not_reported_as_resolved_names(self):
        controller = self.fixture()
        controller._device_bridge = Mock(return_value={'status':'unsupported'})
        with self.assertRaises(ControllerError) as result:
            controller.apps('FIXTURE')
        self.assertEqual(result.exception.code, 'PHONE_BRIDGE_UPDATE_REQUIRED')

if __name__ == '__main__':
    unittest.main()
