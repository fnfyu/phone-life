"""Public Controller.dispatch rejects invalid hearing requests before any device I/O."""
import unittest
from android_controller import Controller, ControllerError

class HearingRoutingTests(unittest.TestCase):
    def test_explicit_package_is_validated_before_device_access(self):
        with self.assertRaises(ControllerError) as error:
            Controller().dispatch('hearing-start', {'serial': 'fixture', 'package': 'not a package'})
        self.assertEqual(error.exception.code, 'INVALID_PARAMS')

    def test_phone_session_is_required_before_device_access(self):
        with self.assertRaises(ControllerError) as error:
            Controller().dispatch('hearing-poll', {'serial': 'fixture', 'sessionId': '../../foreign'})
        self.assertEqual(error.exception.code, 'INVALID_PARAMS')

if __name__ == '__main__':
    unittest.main()
