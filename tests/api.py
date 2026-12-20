"""Drive the HTTP API with an isolated copy of the SQLite state."""
import http.client
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

root=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as state:
    pwd=subprocess.check_output(['php',str(root/'scripts/init.php'),state,'http://127.0.0.1:8080'],text=True).strip()
    server=subprocess.Popen(['php','-S','127.0.0.1:8080','-t',str(root)],env={**os.environ,'Q2DM4_STATE':state},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    cookie=''
    csrf=''
    def call(action,expect=200,payload=None,origin='http://127.0.0.1:8080',token=None):
        global cookie,csrf
        h={'Cookie':cookie} if cookie else {}
        if payload is not None:h.update({'Content-Type':'application/json','Origin':origin,'X-CSRF-Token':csrf if token is None else token})
        c=http.client.HTTPConnection('127.0.0.1',8080,timeout=4)
        try:
            c.request('GET' if payload is None else 'POST','/api/index.php?action='+action,None if payload is None else json.dumps(payload),h)
            r=c.getresponse()
            result=json.loads(r.read())
            assert r.status==expect,(action,r.status,result)
            if r.getheader('Set-Cookie'):cookie=r.getheader('Set-Cookie').split(';')[0]
            if 'csrf' in result:csrf=result['csrf']
            return result
        finally:c.close()
    try:
        for _ in range(25):
            try:
                call('order')
                break
            except ConnectionRefusedError:
                time.sleep(.1)
        default=call('order')['order']
        assert default['invoiceAvailable'] and default['totalKopecks']==13178600
        call('seller',401)
        call('session')
        call('login',403,{'password':pwd},token='')
        call('login',403,{'password':pwd},origin='https://example.test')
        call('login',200,{'password':pwd})
        rows=call('seller')['order']['items']
        rows[0]['unitPriceKopecks']+=100
        patch={'revision':1,'stage':'invoice','payment':'unpaid','items':rows}
        call('save',422,patch)
        patch['reviseInvoice']=True
        result=call('save',200,patch)['order']
        assert result['revision']==2 and result['currentStage']=='review'
        assert call('order')['order']['totalKopecks']==13179400
        assert not call('order')['order']['invoiceAvailable']
        call('save',409,patch)
        # Earlier stages hide prices from buyers without undoing edits.
        patch.update(revision=2,stage='received')
        early=call('save',200,patch)['order']
        assert early['revision']==3 and early['items'][0]['unitPriceKopecks']==203900
        hidden=call('order')['order']
        assert hidden['revision']==3 and 'unitPriceKopecks' not in hidden['items'][0]
        assert call('seller')['order']['items'][0]['unitPriceKopecks']==203900
        patch.update(revision=3,stage='review')
        call('save',200,patch)
        assert call('order')['order']['items'][0]['unitPriceKopecks']==203900
        call('logout',200,{})
        call('seller',401)
        print('PASS: access, CSRF, optimistic locking, buyer sync, invoice versioning')
    finally:
        server.terminate()
        server.wait(timeout=5)
