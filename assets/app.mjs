import {money,stages,viewAt} from './model.mjs';
const main=document.querySelector('main');
const el=(tag,cls='',txt='')=>{
  const n=document.createElement(tag);
  if(cls)n.className=cls;
  if(txt)n.textContent=txt;
  return n;
};
function add(parent,...children){parent.append(...children);return parent;}
function link(txt,href,cls=''){
  const a=el('a',cls,txt);a.href=href;return a;
}
function choice(value,label){
  const option=el('option','',label);option.value=value;return option;
}
const definitions=(pairs)=>add(el('dl','definitions'),...pairs.map(([key,value])=>add(el('div'),el('dt','',key),el('dd','',value))));
const download=()=>{
  const a=link('Скачать счёт PDF','./materials/invoice-demo.pdf','button');
  a.download='invoice-demo.pdf';
  return a;
};
function timeline(step){
  const list=el('ol','steps');
  for(const [i,s] of stages.entries()){
    const title=['Заявка получена','Подбор товаров','Проверка предложения','Счёт'][i];
    const li=el('li',i<step?'done':i===step?'active':'future');
    if(i===step)li.setAttribute('aria-current','step');
    add(li,el('span','step-number',i<step?'✓':String(i+1)),
      add(el('div'),el('strong','',title),el('small','',i<step?'Пройден':i===step?'Сейчас':'Далее')));
    list.append(li);
  }
  return list;
}
function positions(items, hasOffer){
  const table=el('table','positions');
  const names=['Исходная позиция / предложение','Количество','Цена за ед.','Сумма','Срок отгрузки'];
  const head=el('tr');
  for(const name of names){const th=el('th','',name);th.scope='col';head.append(th);}
  const tbody=el('tbody');
  for(const item of items){
    const matched=item.status==='matched';
    const desc=add(el('th','item'),el('span','original',String(item.id).padStart(2,'0')+' / '+item.clientName));
    desc.scope='row';
    if(matched) add(desc,el('strong','supplier',item.supplierName),el('span','sku',item.supplierSku));
    else add(desc,el('span','badge amber',hasOffer?'Ожидает подбора':'Предложение ещё не готово'));
    const cell=(label,value)=>{
      const td=el('td');td.dataset.label=label;td.textContent=value;return td;
    };
    add(tbody,add(el('tr',matched?'':'pending'),desc,cell(names[1],item.quantity+' '+item.unit),
      cell(names[2],matched?money(item.unitPriceKopecks):'Не определена'),
      cell(names[3],matched?money(item.lineTotalKopecks):'Не включена'),
      cell(names[4],matched?(item.shippingEta||'Уточняется').replace(/(\d)-(\d)/g,'$1–$2'):'Уточняется')));
  }
  const caption=el('caption','sr-only','Позиции заявки: исходные наименования и товары поставщика');
  return add(table,caption,add(el('thead'),head),tbody);
}
function init(order){
  const form=el('div','scenario');
  const selector=el('select');selector.id='scenario';
  const label=el('label','','Этап демо');label.htmlFor=selector.id;
  stages.forEach((s,i)=>selector.append(choice(s.id,(i+1)+' · '+s.title)));
  selector.value=viewAt(order,new URLSearchParams(location.search).get('stage')).stage.id;
  add(form,label,selector);
  const body=el('div');
  const live=el('p','sr-only');live.setAttribute('role','status');
  add(main,form,live,body);document.querySelector('#load')?.remove();

  function render(){
    const {step,stage,items,summary,canDownload}=viewAt(order,selector.value);
    live.textContent='Текущий этап: '+stage.title;
    const hero=add(el('section','hero'),
      add(el('div','hero-copy'),el('p','eyebrow','ЗАЯВКА ПОКУПАТЕЛЯ'),el('h1','','Заявка №'+order.number),
        el('p','hero-meta',order.payer.name),el('p','hero-status',stage.title),el('p','description',stage.detail),
        el('p','action',stage.action)),
      add(el('aside','money-panel'),el('small','',canDownload?'СУММА ПО СЧЁТУ':'СУММА ПОДОБРАННЫХ ПОЗИЦИЙ'),
        el('strong','amount',summary.matched?money(summary.total):'Уточняется'),
        el('p','',summary.matched+' из '+items.length+' позиций подобрано'),
        el('span','badge payment',canDownload?'Оплата: не оплачено':'Оплата: счёт ещё не выставлен'),
        ...(canDownload?[download(),el('small','fine','Учебный документ · не для оплаты')]:[])));
    const top=add(el('div','overview'),hero,add(el('section','card progress-card'),el('h2','','Как идёт обработка'),timeline(step)));
    const section=el('section','card item-section');section.id='positions';
    add(section,add(el('div','section-heading'),add(el('div'),el('p','eyebrow','СОСТАВ ЗАЯВКИ'),el('h2','','Товарные позиции')),
      el('span','badge',items.length+' позиций')));
    const filters=el('div','filters');
    const status=el('p','sr-only');status.setAttribute('role','status');
    const results=el('div');
    function filter(key){
      const rows=key==='all'?items:items.filter(item=>item.status===key);
      for(const b of filters.children)b.setAttribute('aria-pressed',String(b.dataset.key===key));
      status.textContent='Показано '+rows.length+' из '+items.length;
      results.replaceChildren(rows.length?positions(rows,step>=2):el('p','empty','В этой группе пока нет позиций.'));
    }
    for(const [key,txt] of [['all','Все'],['matched','Подобраны · '+summary.matched],['pending','Ожидают · '+summary.pending]]){
      const b=el('button','filter',txt);b.type='button';b.dataset.key=key;b.onclick=()=>filter(key);filters.append(b);
    }
    add(section,filters,status,results);
    if(summary.matched && summary.pending) section.append(el('p','pending-note','Итог '+money(summary.total)+' относится только к '+summary.matched+' оценённым позициям. Он может измениться после подбора оставшейся позиции.'));
    filter('all');
    const payer=order.payer;
    const details=add(el('details','card payer'),el('summary','','Реквизиты покупателя / плательщика'),
      definitions([['Организация',payer.name],['ИНН',payer.inn],['КПП',payer.kpp],['Адрес',payer.address],['Почта',payer.email]]),
      el('p','muted',payer.note));
    details.open=true;
    body.replaceChildren(top,section,details);
  }
  selector.addEventListener('change',()=>{
    const url=new URL(location.href);url.searchParams.set('stage',selector.value);history.replaceState(null,'',url);
    render();
  });
  render();
}
try {
  const response=await fetch('./materials/order.json');
  if(!response.ok)throw Error('Order unavailable');
  init(await response.json());
}catch{
  document.querySelector('#load').textContent='Не удалось загрузить заявку. Обновите страницу и попробуйте ещё раз.';
}
