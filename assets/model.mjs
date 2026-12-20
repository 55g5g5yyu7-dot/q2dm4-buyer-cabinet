export const stages = [
  {id:'received', title:'Заявка принята', detail:'Список получен. Следующий шаг: начать подбор товаров.', action:'От вас ничего не требуется.'},
  {id:'matching', title:'Подбираем товары', detail:'Сверяем исходные позиции с предложениями поставщиков.', action:'От вас ничего не требуется. Следующий шаг: подготовить предложение.'},
  {id:'review', title:'Предложение на проверке', detail:'Можно сверить предложенные товары с исходной заявкой. Счёт ещё не выпущен.', action:'Проверьте наименования, количество и сроки.'},
  {id:'invoice', title:'Счёт готов на 9 позиций', detail:'Одну позицию ещё подбираем. Она не включена в счёт.', action:'Проверьте состав и скачайте учебный счёт. Оплачивать его не нужно.'},
];
export const money = (kopecks) => new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',minimumFractionDigits:kopecks%100?2:0,maximumFractionDigits:2}).format(kopecks/100);
export function summarize(items){
  return items.reduce((a,item)=>{
    if(item.status==='matched'){a.matched++;a.total+=item.lineTotalKopecks;}
    else a.pending++;
    return a;
  },{matched:0,pending:0,total:0});
}
export function viewAt(order,id){
  const index=stages.findIndex(s=>s.id===id);
  const stored=stages.findIndex(s=>s.id===order.currentStage);
  const step=index<0?(stored<0?stages.length-1:stored):index;
  // Early previews expose only facts that would be available at that stage.
  const items=id!=='live'&&step<2?order.items.map(({id,clientName,quantity,unit})=>({id,clientName,quantity,unit,status:'pending'})):order.items;
  return {step,stage:stages[step],items,summary:summarize(items),canDownload:step===stages.length-1 && order.invoiceAvailable!==false};
}

// A group describes the supplier's estimate, not a promised shipment.
export function offerBreakdown(items){
  const buckets=new Map();
  const waiting=[];
  for(const item of items){
    if(item.status!=='matched'){waiting.push(item);continue;}
    const eta=item.shippingEta?.trim()||'Без указанного срока';
    if(!buckets.has(eta))buckets.set(eta,{eta,rows:[],total:0});
    const group=buckets.get(eta);
    group.rows.push(item);
    group.total+=item.lineTotalKopecks;
  }
  return {groups:[...buckets.values()],waiting};
}

export function parseRubles(value){
  const clean=value.trim().replace(/[ \u00a0\u202f]/g,'').replace(',','.');
  if(clean==='')return null;
  if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(clean))return NaN;
  const [rub,kop='']=clean.split('.');
  const amount=Number(rub)*100+Number(kop.padEnd(2,'0'));
  return amount<=100000000?amount:NaN;
}
// A price change, or any change to the invoiced lines, invalidates the original PDF.
export function invoiceMatches(original,draft){
  const fields=['id','supplierName','supplierSku','quantity','unitPriceKopecks'];
  const signature=rows=>rows.filter(row=>row.supplierName).map(row=>fields.map(key=>row[key]||((key==='supplierSku')?null:row[key])));
  return JSON.stringify(signature(original))===JSON.stringify(signature(draft));
}
