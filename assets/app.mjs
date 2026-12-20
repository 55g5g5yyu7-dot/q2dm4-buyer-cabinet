import {money,stages,viewAt,offerBreakdown} from './model.mjs?v=18';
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
const etaText=value=>value.replace(/(\d)-(\d)/g,'$1–$2');
const plurals=new Intl.PluralRules('ru');
const countText=n=>n+' '+({one:'позиция',few:'позиции',many:'позиций',other:'позиции'})[plurals.select(n)];
const download=(preview)=>{
  const a=link('Скачать счёт PDF',preview?'./materials/invoice-demo.pdf':'./api/index.php?action=invoice','button');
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
    const leadCell=cell(names[4],matched?etaText(item.shippingEta||'Уточняется'):'Уточняется');
    if(matched&&item.dispatchLead?.note)leadCell.append(el('small','dispatch-note',item.dispatchLead.note));
    add(tbody,add(el('tr',matched?'':'pending'),desc,cell(names[1],item.quantity+' '+item.unit+(matched&&item.requestedQuantity!=null&&item.requestedQuantity!==item.quantity?' · запрошено '+item.requestedQuantity:'')),
      cell(names[2],matched?money(item.unitPriceKopecks):'Не определена'),
      cell(names[3],matched?money(item.lineTotalKopecks):'Не включена'),
      leadCell));
  }
  const caption=el('caption','sr-only','Позиции заявки: исходные наименования и товары поставщика');
  return add(table,caption,add(el('thead'),head),tbody);
}
function productCards(items){
  return add(el('ul','product-deck'),...items.map(item=>{
    const matched=item.status==='matched';
    const card=el('li',matched?'product-card':'product-card product-waiting');
    const metrics=add(el('dl','product-metrics'),
      ...[['Количество',item.quantity+' '+item.unit],['Цена за ед.',matched?money(item.unitPriceKopecks):'Уточняется'],
      ['Сумма',matched?money(item.lineTotalKopecks):'Не входит в итог'],['Отгрузка',matched?etaText(item.shippingEta||'Уточняется'):'Уточняется']]
      .map(([label,value])=>add(el('div'),el('dt','',label),el('dd','',value))));
    const head=add(el('div','product-card-top'),el('span','product-index','№ '+String(item.id).padStart(2,'0')),
      el('span','product-tag',matched?(item.supplierSku||'Подобрано'):'Ожидает подбора'));
    add(card,head,el('h3','',matched?item.supplierName:item.clientName));
    if(matched)card.append(el('p','product-original','Запрос: '+item.clientName+(item.requestedQuantity!=null&&item.requestedQuantity!==item.quantity?' · '+item.requestedQuantity+' '+item.unit:'')));
    card.append(metrics);
    if(matched&&item.dispatchLead?.note)card.append(el('p','product-original',item.dispatchLead.note));
    return card;
  }));
}
function init(order,original){
  const form=el('nav','scenario');form.setAttribute('aria-label','Режим и этапы просмотра');
  const demoLabel=el('strong');
  const demoDescription=el('small');
  const bar=add(el('div','scenario-caption'),demoLabel,demoDescription);
  const buttons=el('div','scenario-buttons');
  const initialUrl=new URL(location.href);
  const requested=initialUrl.searchParams.get('demo');
  if(initialUrl.searchParams.has('stage')){
    initialUrl.searchParams.delete('stage');
    history.replaceState(null,'',initialUrl);
  }
  let mode=stages.some(s=>s.id===requested)?requested:'live';
  const optionsForMode=[['live','Текущая заявка'],['received','1. Принята'],['matching','2. Подбор'],['review','3. Проверка'],['invoice','4. Счёт']];
  for(const [key,label] of optionsForMode){
    const button=el('button','filter',label);button.type='button';button.dataset.mode=key;
    button.onclick=()=>{
      mode=key;activeFilter='all';
      const url=new URL(location.href);
      if(mode==='live')url.searchParams.delete('demo');else url.searchParams.set('demo',mode);
      url.hash='';history.replaceState(null,'',url);render();
      if(mode==='live')refreshOrder(true);
    };
    buttons.append(button);
  }
  add(form,bar,buttons);
  const body=el('div','buyer-layout');
  const layouts=[['classic','Основной','Текущий вид кабинета'],['flow','Маршрут','Пошаговый путеводитель'],['desk','Реестр','Таблица с поиском'],['cards','Карточки','Товары и документы крупным планом']];
  const layoutNav=document.querySelector('#buyer-layouts');
  let layout=new URL(location.href).searchParams.get('layout');
  if(!layouts.some(([id])=>id===layout))layout='classic';
  const layoutButtons=layouts.map(([id,name,hint])=>{
    const button=el('button','layout-button',name);
    button.type='button';button.title=hint;button.dataset.layout=id;
    button.onclick=()=>{
      if(layout===id)return;
      layout=id;
      const url=new URL(location.href);
      if(id==='classic')url.searchParams.delete('layout');else url.searchParams.set('layout',id);
      history.replaceState(null,'',url);
      render();
    };
    layoutNav.append(button);
    return button;
  });
  const live=el('p','sr-only');live.setAttribute('role','status');
  add(main,form,live,body);document.querySelector('#load')?.remove();

  let activeFilter='all',approving=false,approvalError='',deskQuery='';
  function render(){
    body.dataset.layout=layout;
    document.body.dataset.buyerTemplate=layout;
    for(const button of layoutButtons)button.setAttribute('aria-pressed',String(button.dataset.layout===layout));
    const isDemo=mode!=='live';
    form.hidden=!isDemo;
    buttons.hidden=!isDemo;
    demoLabel.textContent='Учебное демо · исходные цены';
    demoDescription.textContent='Это фиксированный пример. Изменения продавца видны в текущей заявке.';
    for(const button of buttons.children)button.setAttribute('aria-pressed',String(button.dataset.mode===mode));
    const data=mode==='live'?order:original;
    const paid=data.paymentStatus==='paid';
    const {step,stage,items,summary,canDownload}=viewAt(data,mode);
    const preview=mode!=='live';
    const revision=el('p',preview?'preview-label':'revision');
    if(preview)revision.append(el('span','','Демо · исходные данные'));
    if(!preview){
      const refresh=el('button','text-button','Обновить данные');refresh.type='button';
      refresh.onclick=()=>refreshOrder(true);
      revision.append(refresh);
    }
    live.textContent='Текущий этап: '+stage.title;
    const {groups,waiting}=offerBreakdown(items);
    const paymentLabel=!canDownload?'Счёт ещё не выставлен':paid?'Оплачено':'Не оплачено';
    const paymentTone=!canDownload?'idle':paid?'paid':'unpaid';
    const sumWarning=summary.matched&&waiting.length
      ? (canDownload?'Счёт на ':'Оценено ')+summary.matched+' из '+items.length+
        ' позиций. '+(waiting.length===1?'Одна позиция пока не учтена в сумме.':'Не все позиции учтены в сумме.')
      : '';
    function makeApproveButton(){
        const approve=el('button','button approval-trigger','Согласовать аналоги');approve.type='button';
        approve.onclick=async()=>{
          if(approving)return;
          approving=true; approvalError='';
          for(const trigger of body.querySelectorAll('.approval-trigger'))trigger.disabled=true;
          try{
            const session=await fetch('./api/index.php?action=session',{cache:'no-store'});
            if(!session.ok)throw Error('Не удалось открыть сеанс. Попробуйте ещё раз.');
            const {csrf}=await session.json();
            const response=await fetch('./api/index.php?action=approve',{
              method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
              body:JSON.stringify({revision:data.revision})
            });
            const result=await response.json();
            if(!response.ok){
              if(response.status===409){await refreshOrder(true);live.textContent='Предложение изменилось. Проверьте его заново.';return;}
              throw Error(result.error||'Не удалось согласовать предложение.');
            }
            if(result.order.revision>=order.revision)order=result.order;
            render();live.textContent='Аналоги согласованы.';
          }catch(error){approvalError=error.message;render();live.textContent=approvalError;}
          finally{approving=false;for(const trigger of body.querySelectorAll('.approval-trigger'))trigger.disabled=false;}
        };
        approve.disabled=approving;
        return approve;
    }
    const approvalAvailable=!preview&&step===2&&data.canApprove;
    const hero=add(el('section','hero'),
      add(el('div','hero-copy'),el('p','eyebrow','ЗАЯВКА ПОКУПАТЕЛЯ'),el('h1','','Заявка №'+order.number),
        el('p','hero-meta',order.payer.name),revision,el('p','hero-status',step===3?'Счёт готов':stage.title),el('p','description',step===3?(sumWarning?'Счёт можно скачать. Подбор ещё не завершён.':'Все позиции включены в счёт.'):stage.detail),
        el('p','action',paid&&canDownload?'Оплата отмечена продавцом в демо. Повторно платить не нужно.':!preview&&step===2?(data.buyerApproved?'Предложение согласовано. Дождитесь счёта.':'Сверьте позиции и согласуйте предложенные аналоги.'):stage.action)),
      add(el('aside','money-panel'),el('small','',canDownload?'СУММА ПО СЧЁТУ':'СУММА ПОДОБРАННЫХ ПОЗИЦИЙ'),
        el('strong','amount',summary.matched?money(summary.total):'Уточняется'),
        sumWarning?el('p','sum-warning',sumWarning):el('p','',summary.matched+' из '+items.length+' позиций подобрано'),
        el('span','badge payment payment--'+paymentTone,paymentLabel),
        ...(canDownload?[download(preview),el('small','fine','Учебный документ · не для оплаты')]:[]),
        ...(approvalAvailable&&layout!=='flow'?[add(el('div','hero-approval'),makeApproveButton(),...(approvalError?[el('p','fine',approvalError)]:[]))]:[])));
    const progress=add(el('section','card progress-card'),el('h2','','Как идёт обработка'),timeline(step));
    const top=el('div','overview');
    if(layout==='flow'){
      const current=add(el('section','flow-guide'),el('p','flow-kicker','ШАГ '+(step+1)+' ИЗ 4'),el('h2','',step===3?'Счёт готов':stage.title),
        el('p','',!preview&&step===2?(data.buyerApproved?'Предложение согласовано. Дождитесь счёта.':'Проверьте замену, цены и сроки. Затем согласуйте аналоги.'):paid&&canDownload?'Оплата отмечена. Платить повторно не нужно.':stage.action));
      if(approvalAvailable)current.append(makeApproveButton());
      else if(canDownload)current.append(download(preview));
      else current.append(link('Посмотреть позиции','#positions','flow-link'));
      add(top,progress,add(el('div','flow-work'),current,hero));
    }else add(top,hero,progress);
    const section=el('section','card item-section');section.id='positions';
    add(section,add(el('div','section-heading'),add(el('div'),el('p','eyebrow','СОСТАВ ЗАЯВКИ'),el('h2','','Товарные позиции')),
      el('span','badge',countText(items.length))));
    const filters=el('div','filters');
    const status=el('p','sr-only');status.setAttribute('role','status');
    const results=el('div');
    const filterTitle=el('p','filter-title');filterTitle.tabIndex=-1;
    const options=new Map([
      ['all',{label:'Все позиции',rows:items}],
      ['matched',{label:'Подобранные позиции',rows:items.filter(item=>item.status==='matched')}],
      ['pending',{label:'Ожидают подбора',rows:waiting}],
      ...groups.map((group,i)=>['eta-'+i,{label:'Срок: '+etaText(group.eta),rows:group.rows}])
    ]);
    const shortcuts=[];
    const search=el('input','desk-search');search.type='search';search.placeholder='Название или артикул';search.setAttribute('aria-label','Поиск по позициям');search.value=deskQuery;
    function filter(key,fromShortcut=false){
      activeFilter=options.has(key)?key:'all';
      const {label,rows:filtered}=options.get(activeFilter);
      const query=layout==='desk'?deskQuery.trim().toLocaleLowerCase('ru'):'';
      const rows=query?filtered.filter(item=>[item.clientName,item.supplierName,item.supplierSku].some(value=>value?.toLocaleLowerCase('ru').includes(query))):filtered;
      for(const b of [...filters.children,...shortcuts]) b.setAttribute('aria-pressed',String(b.dataset.key===activeFilter));
      filterTitle.textContent=label+' · '+rows.length+' из '+items.length;
      status.textContent=filterTitle.textContent;
      results.replaceChildren(rows.length?(layout==='cards'?productCards(rows):positions(rows,step>=2||(!preview&&summary.matched>0))):el('p','empty',query?'По этому запросу ничего не найдено.':'В этой группе пока нет позиций.'));
      if(fromShortcut)filterTitle.focus();
    }
    for(const [key,txt] of [['all','Все'],['matched','Подобраны · '+summary.matched],['pending','Ожидают · '+summary.pending]]){
      const b=el('button','filter',txt);b.type='button';b.dataset.key=key;b.onclick=()=>filter(key);filters.append(b);
    }
    search.oninput=()=>{deskQuery=search.value;filter(activeFilter);};
    if(layout==='desk')section.append(add(el('div','desk-tools'),filters,search));else section.append(filters);
    add(section,filterTitle,status,results);
    const visuals=[];
    if(summary.matched){
      const breakdown=add(el('section','card breakdown'),
        add(el('div','breakdown-head'),add(el('div'),el('p','eyebrow','ПОДОБРАННЫЕ ТОВАРЫ'),el('h2','','Из чего состоит предложение')),
          el('span','badge','Сроки по позициям')));
      const tiles=el('div','breakdown-tiles');
      function tile(key,heading,detail,amount,cls=''){
        const btn=el('button','breakdown-tile '+cls);btn.type='button';btn.dataset.key=key;
        btn.onclick=()=>filter(key,true);shortcuts.push(btn);
        const title=add(el('span','tile-title'),el('strong','',heading),el('span','tile-arrow','↓'));
        title.lastChild.setAttribute('aria-hidden','true');
        add(btn,title,el('span','tile-detail',detail),el('span','tile-value',amount));
        tiles.append(btn);
      }
      groups.forEach((group,i)=>tile('eta-'+i,etaText(group.eta),countText(group.rows.length),money(group.total)));
      if(waiting.length)tile('pending','Ещё подбираем',waiting.length===1?waiting[0].clientName:countText(waiting.length),'Не входит в сумму','waiting');
      add(breakdown,tiles,el('p','muted','Сроки отсчитываются после оплаты. Возможность отгрузки частями поставщик пока не подтвердил.'));
      visuals.push(breakdown);
    }
    filter(activeFilter);
    const payer=order.payer;
    const details=add(el('details','card payer'),el('summary','','Реквизиты покупателя / плательщика'),
      definitions([['Организация',payer.name],['ИНН',payer.inn],['КПП',payer.kpp],['Адрес',payer.address],['Почта',payer.email]]),
      el('p','muted',payer.note));
    details.open=true;
    if(!preview && step===2){
      const approval=el('section','card approval-card');
      const message=el('p','muted',data.buyerApproved?'Продавец может выставить счёт на согласованные позиции.':'В согласование входят только подобранные позиции с показанными ценами, количеством и сроками. Ожидающие подбора позиции не включены.');
      message.setAttribute('role','status');
      if(approvalError)message.textContent=approvalError;
      add(approval,el('h2','',data.buyerApproved?'Аналоги согласованы':'Согласование аналогов'),message);
      if(data.canApprove){
        approval.append(makeApproveButton());
      }
      visuals.unshift(approval);
    }

    if(canDownload){
      const docs=add(el('section','card invoice'),add(el('div'),el('p','eyebrow','ДОКУМЕНТЫ'),
        el('h2','','Счёт '+data.invoice.number),el('p','muted',countText(summary.matched)+' · '+money(summary.total)),el('span','badge payment payment--'+paymentTone,paymentLabel),
        el('p','muted','Учебный PDF. Не для реальных платежей.')),download(preview));
      docs.id='documents';visuals.push(docs);
    }
    details.id='payer';
    const payerWasOpen=body.querySelector('#payer')?.open;
    if(payerWasOpen!==undefined)details.open=payerWasOpen;
    const invoicePanel=visuals.find(node=>node.id==='documents');
    const approvalPanel=visuals.find(node=>node.classList.contains('approval-card'));
    const breakdownPanel=visuals.find(node=>node.classList.contains('breakdown'));
    const featured=layout==='desk'?[approvalPanel,section]:layout==='cards'?[invoicePanel,approvalPanel,breakdownPanel]:[];
    const panels=[...new Set([...featured.filter(Boolean),...visuals,section])];
    body.replaceChildren(top,...panels,details);
  }
  let loading=false;
  async function refreshOrder(force=false){
    if(mode!=='live'||loading||(!force&&document.hidden))return;
    loading=true;
    try{
      const response=await fetch('./api/index.php?action=order',{cache:'no-store'});
      if(!response.ok)throw new Error('Request failed');
      const {order:next}=await response.json();
      if(mode==='live'&&next.revision>order.revision){
        order=next;render();live.textContent='Данные заявки обновлены.';
        if(force)body.querySelector('.text-button')?.focus();
      }else if(force){live.textContent='Данные уже актуальны';const btn=body.querySelector('.text-button');if(btn)btn.textContent='Актуально';}
    }catch{
      if(force){live.textContent='Не удалось обновить заявку';const btn=body.querySelector('.text-button');if(btn)btn.textContent='Повторить обновление';}
    }finally{loading=false;}
  }
  document.addEventListener('visibilitychange',()=>refreshOrder());
  window.addEventListener('focus',()=>refreshOrder());
  window.setInterval(()=>refreshOrder(),4000);
  render();
}
// The walkthrough works even if the order API is temporarily unavailable.
function initGuide(){
  const dialog=document.querySelector('#review-guide');
  const trigger=document.querySelector('#open-guide');
  const title=document.querySelector('#guide-title');
  const invite=document.querySelector('#guide-invite');
  const steps=document.querySelector('#guide-steps');
  const optout=document.querySelector('#guide-optout');
  const read=document.querySelector('#read-guide');
  const optoutKey='q2dm4.guideOptOut';
  const promptedKey='q2dm4.guidePrompted';
  const stored=(storage,key)=>{try{return window[storage].getItem(key)==='1';}catch{return false;}};
  const remember=(storage,key)=>{try{window[storage].setItem(key,'1');}catch{/* Private or restricted browser. */}};
  function showSteps(){
    title.textContent='Как проходит заявка';
    invite.hidden=true;
    steps.hidden=false;
    title.focus();
  }
  trigger.onclick=()=>{
    showSteps();
    dialog.showModal();
    title.focus();
  };
  read.onclick=showSteps;
  optout.onchange=()=>{
    try {
      if(optout.checked)window.localStorage.setItem(optoutKey,'1');
      else window.localStorage.removeItem(optoutKey);
    }catch{/* The guide still opens if storage is unavailable. */}
  };
  for(const button of dialog.querySelectorAll('[data-guide-close]'))button.onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>trigger.focus());
  const direct=new URL(location.href).searchParams.get('guide')==='1';
  if(direct){
    remember('sessionStorage',promptedKey);
    trigger.click();
  }else if(!stored('localStorage',optoutKey)&&!stored('sessionStorage',promptedKey)){
    dialog.showModal();
    read.focus();
    remember('sessionStorage',promptedKey);
  }
}

initGuide();
if(main.id==='main')try {
  const [response,fixture]=await Promise.all([fetch('./api/index.php?action=order',{cache:'no-store'}),fetch('./materials/order.json')]);
  if(!response.ok||!fixture.ok)throw Error('Order unavailable');
  const [live,original]=await Promise.all([response.json(),fixture.json()]);
  init(live.order,original);
}catch{
  document.querySelector('#load').textContent='Не удалось загрузить заявку. Обновите страницу и попробуйте ещё раз.';
}
