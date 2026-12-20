import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {stages,viewAt,summarize,offerBreakdown,parseRubles,invoiceMatches} from '../assets/model.mjs';
const read = file => readFile(new URL('../materials/'+file,import.meta.url));
const order = JSON.parse(await read('order.json'));
test('nine lines total 131 786 rubles; unquoted line has no money fields',()=>{
  assert.deepEqual(summarize(order.items),{matched:9,pending:1,total:13178600});
  assert.equal(order.totalKopecks,13178600);
  for(const line of order.items) {
    if(line.status==='matched')assert.equal(line.lineTotalKopecks,line.quantity*line.unitPriceKopecks);
    else assert.equal(line.lineTotalKopecks,null);
  }
});
test('all four steps render with the invoice available only in the last one',()=>{
  for(const [i,stage] of stages.entries()){
    const view=viewAt(order,stage.id);
    assert.equal(view.step,i);
    assert.equal(view.canDownload,i===3);
    assert.equal(view.summary.matched,i<2?0:9);
    assert.equal(view.items.length,10);
  }
  assert.equal(viewAt(order,'not-a-stage').stage.id,'invoice');
});
test('the supplied PDF is packaged intact',async()=>{
  const {createHash}=await import('node:crypto');
  const pdf=await read('invoice-demo.pdf');
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  assert.equal(createHash('sha256').update(pdf).digest('hex'),'2ef1a0789df8505bd1e3615409a79b0af3f1978f07ba7931021730a383d8c7fd');
});

test('shipment estimates split into seven and two rows without counting the pending row',()=>{
  const {groups,waiting}=offerBreakdown(order.items);
  assert.deepEqual(groups.map(g=>[g.rows.length,g.total]),[[7,6584400],[2,6594200]]);
  assert.deepEqual(waiting.map(row=>row.id),[10]);
  assert.equal(groups.reduce((t,g)=>t+g.total,0),order.totalKopecks);
});

test('seller accepts Russian money format and detects a price change to the invoice',()=>{
  assert.equal(parseRubles('2 038,50'),203850);
  assert.equal(parseRubles('2038.50'),203850);
  assert.equal(parseRubles('0'),0);
  assert.equal(parseRubles(''),null);
  assert.ok(Number.isNaN(parseRubles('2,345')));
  const edit=structuredClone(order.items);
  edit[0].shippingEta='Уточняется';
  assert.ok(invoiceMatches(order.items,edit));
  edit[0].unitPriceKopecks++;
  assert.ok(!invoiceMatches(order.items,edit));
});

test('live prices stay visible during matching without showing the invoice',()=>{
  const stored={...order,currentStage:'matching',invoiceAvailable:false};
  const live=viewAt(stored,'live');
  assert.equal(live.summary.total,13178600);
  assert.equal(live.canDownload,false);
  assert.equal(viewAt(order,'matching').summary.total,0);
});
