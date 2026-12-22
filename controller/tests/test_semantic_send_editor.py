import unittest

try:
    from test_semantic_input import SemanticSendTests, PKG, TEXT, node
except ModuleNotFoundError:
    from controller.tests.test_semantic_input import SemanticSendTests, PKG, TEXT, node


class SemanticSendEditorTests(unittest.TestCase):
    def test_hidden_or_search_editor_cannot_supply_clear_composer_proof(self):
        c = SemanticSendTests().ready()

        def sent(*args, **kwargs):
            c.current['ui'][0]['focused'] = False
            c.current['ui'][0]['text'] = TEXT
            c.current['ui'].append(node('ui-search', text='', resourceId=PKG + ':id/search',
                                        className='android.widget.EditText', focused=True,
                                        bounds=[80, 300, 900, 450]))
            c.current['ui'].append(node('ui-3', text=TEXT, editable=False, focused=False,
                                        clickable=False, bounds=[600, 1500, 1000, 1700]))
            return {'performed': True, 'acknowledged': True}

        c.execute.side_effect = sent
        result = c.dispatch('semantic-send', {
            'serial': 'SEMANTIC_FIXTURE', 'expectedPackage': PKG,
            'expectedText': TEXT, 'expectedConversationTitle': 'alice',
        })
        self.assertFalse(result['execution']['verified'])
        self.assertEqual(result['status'], 'send-outcome-unverified')
        self.assertFalse(result['deliveryVerified'])


if __name__ == '__main__':
    unittest.main()
