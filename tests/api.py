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
    def pdf(expected, original=True):
        conn=http.client.HTTPConnection('127.0.0.1',8080,timeout=4)
        try:
            conn.request('GET','/api/index.php?action=invoice')
            res=conn.getresponse()
            body=res.read()
            assert res.status==expected,(res.status,body[:160])
            if expected==200:
                assert body.startswith(b'%PDF-') and body.rstrip().endswith(b'%%EOF')
                assert (body==(root/'materials/invoice-demo.pdf').read_bytes())==original
        finally:conn.close()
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
        pdf(200)
        seller=call('seller')['order']
        rows=seller['items']
        assert rows[0]['dispatchLead']=={'min':2,'max':3,'delay':None,'note':''}
        patch={'revision':1,'stage':'invoice','payment':'paid','items':rows}
        assert call('save',200,patch)['order']['paymentStatus']=='paid'
        rows[0]['unitPriceKopecks']+=100
        patch.update(revision=2,payment='unpaid',reviseInvoice=True)
        call('save',422,patch) # Cannot reset payment and edit invoiced fields simultaneously.
        rows[0]['unitPriceKopecks']-=100
        assert call('save',200,patch)['order']['revision']==3
        patch['revision']=3
        rows[0]['unitPriceKopecks']+=100
        rows[0]['dispatchLead']={'min':3,'max':2,'delay':5,'note':''}
        call('save',422,patch)
        rows[0]['dispatchLead']={'min':2,'max':3,'delay':5,'note':'Срок оценивается'}
        patch['reviseInvoice']=False
        call('save',422,patch)
        patch['reviseInvoice']=True
        result=call('save',200,patch)['order']
        assert result['revision']==4 and result['currentStage']=='review'
        buyer=call('order')['order']
        assert buyer['totalKopecks']==13179400 and buyer['items'][0]['dispatchLead']['delay'] is None
        assert not buyer['invoiceAvailable'] and buyer['items'][-1]['unitPriceKopecks'] is None
        pdf(404)
        call('save',409,patch)
        patch.update(revision=4,stage='received')
        call('save',422,patch)
        patch['stage']='matching'
        rows[0]['offeredQuantity']=9
        rows[1]['dispatchLead']={'min':None,'max':None,'delay':None,'note':'Может быть от двух до пяти'}
        assert call('save',200,patch)['order']['revision']==5
        during_matching=call('order')['order']
        assert during_matching['currentStage']=='matching'
        assert during_matching['items'][0]['requestedQuantity']==8 and during_matching['items'][0]['offeredQuantity']==9
        assert during_matching['items'][0]['unitPriceKopecks']==203900
        assert during_matching['totalKopecks']==13383300
        pdf(404)
        patch.update(revision=5,stage='review')
        call('save',200,patch)
        buyer=call('order')['order']
        assert buyer['items'][0]['requestedQuantity']==8 and buyer['items'][0]['offeredQuantity']==9
        assert buyer['items'][1]['shippingEta'] is None and buyer['items'][1]['dispatchLead']['note']=='Может быть от двух до пяти'
        assert buyer['currentStage']=='review'
        assert buyer['canApprove']
        call('issue',422,{'revision':6})
        call('approve',403,{'revision':6},token='')
        call('approve',409,{'revision':5})
        # Separate anonymous buyer session and write token.
        seller_session=(cookie,csrf)
        cookie=csrf=''
        call('session')
        approved=call('approve',200,{'revision':6})['order']
        assert approved['buyerApproved'] and approved['revision']==7
        call('issue',401,{'revision':7})
        cookie,csrf=seller_session
        rows[0]['unitPriceKopecks']+=100
        patch.update(revision=7,stage='review',payment='unpaid')
        revised=call('save',200,patch)['order']
        assert revised['revision']==8 and not revised['buyerApproved']
        call('issue',422,{'revision':8})
        cookie=csrf=''
        call('session')
        call('approve',200,{'revision':8})
        cookie,csrf=seller_session
        issued=call('issue',200,{'revision':9})['order']
        assert issued['currentStage']=='invoice' and issued['invoiceAvailable'] and issued['invoice']['number'].startswith('ДЕМО-')
        assert call('order')['order']['invoice']['number']==issued['invoice']['number']
        pdf(200,original=False)
        patch.update(revision=10,stage='invoice',payment='paid',items=issued['items'])
        assert call('save',200,patch)['order']['paymentStatus']=='paid'
        pdf(200,original=False)
        patch.update(revision=11,payment='unpaid')
        call('save',200,patch)
        patch.update(revision=12,stage='review')
        call('save',200,patch)
        patch.update(revision=13,stage='matching')
        call('save',200,patch)
        patch.update(revision=14,stage='received')
        call('save',200,patch)
        for action in ('seller','order'):
            hidden=call(action)['order']
            assert hidden['totalKopecks']==0 and all('supplierName' not in i for i in hidden['items'])
        call('save',200,{'revision':15,'stage':'matching','payment':'unpaid','items':[]})
        assert call('seller')['order']['items'][0]['unitPriceKopecks']==204000
        call('logout',200,{})
        call('seller',401)
        print('PASS: access, CSRF, optimistic locking, buyer sync, invoice versioning')
    finally:
        server.terminate()
        server.wait(timeout=5)
