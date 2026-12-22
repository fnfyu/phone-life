import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from android_controller import Controller, ControllerError

class FakeController(Controller):
    def __init__(self): self.calls=[]
    def ensure(self, serial): self.calls.append(('ensure',serial))
    def _device_bridge(self, serial, command, payload, timeout):
        self.calls.append((command,payload))
        return {'status':'completed','notifications':{'enabled':True,'listenerGranted':True,'connected':True,'lastSeq':0,'oldestSeq':0,'retainedEvents':0,'maxEvents':256,'streamId':'12345678-1234-1234-1234-123456789abc','notificationsPackages':payload.get('notificationsPackages',['com.tencent.mobileqq','com.tencent.mm'])}}

class NotificationConfigRoutingTests(unittest.TestCase):
    def test_explicit_source_scope_is_validated_and_forwarded(self):
        c=FakeController()
        c.bridge_rpc('bridge-config','fixture',{'notificationsEnabled':True,'notificationsPackages':'all'})
        self.assertIn(('bridge_config',{'notificationsEnabled':True,'notificationsPackages':'all'}),c.calls)

    def test_sensitive_or_malformed_scope_is_rejected_before_device_io(self):
        for scope in (['com.android.systemui'],['../escape'],['com.android.systemui','com.example.mail']):
            with self.subTest(scope=scope):
                c=FakeController()
                with self.assertRaises(ControllerError) as error:c.bridge_rpc('bridge-config','fixture',{'notificationsEnabled':True,'notificationsPackages':scope})
                self.assertEqual(error.exception.code,'INVALID_PARAMS');self.assertEqual(c.calls,[])

    def test_empty_scope_is_allowed_as_explicit_disable_of_sources(self):
        c=FakeController();c.bridge_rpc('bridge-config','fixture',{'notificationsEnabled':True,'notificationsPackages':[]})
        self.assertIn(('bridge_config',{'notificationsEnabled':True,'notificationsPackages':[]}),c.calls)

if __name__=='__main__':unittest.main()
