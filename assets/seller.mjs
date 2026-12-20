import {money,stages,parseRubles,invoiceMatches} from './model.mjs?v=5';
const root=document.querySelector('#seller');
const status=document.createElement('p');
status.className='seller-status';status.setAttribute('role','status');
let csrf='';
let original=[];
const el=(tag,text='',className='')=>Object.assign(document.createElement(tag),{className,textContent:text});
const add=(node,...items)=>{node.append(...items);return node;};
async function api(action,body){
  const opts={cache:'no-store'};
  if(body!==undefined)Object.assign(opts,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(body)});
  const res=await fetch('../api/index.php?action='+action,opts);
  const data=await res.json();
  if(!res.ok)throw Object.assign(new Error(data.error||'Не удалось выполнить запрос.'),{status:res.status});
  if(data.csrf)csrf=data.csrf;
  return data;
}
function option(value,text){return Object.assign(el('option',text),{value});}
function field(label,input){return add(el('label',label),input);}
function inp(value='',type='text',max=200){return Object.assign(el('input'),{value,type,maxLength:max});}
function show(title,...children){root.replaceChildren(el('h1',title),status,...children);}
function login(){
  const form=el('form','','card seller-form');
  const pass=inp('','password',72);pass.autocomplete='current-password';pass.required=true;
  const enter=Object.assign(el('button','Войти','button seller-primary'),{type:'submit'});
  add(form,el('p','Редактор закрыт. Покупателю для просмотра вход не нужен.','muted'),field('Пароль продавца',pass),enter);
  show('Вход продавца',form);
  form.addEventListener('submit',async e=>{
    e.preventDefault();enter.disabled=true;status.textContent='';
    try{await api('login',{password:pass.value});await refresh();}catch(err){status.textContent=err.message;enter.disabled=false;}
  });
}
function edit(order, savedMessage=''){
  const form=el('form','','seller-form');
  form.noValidate=true;
  const meta=el('section','','card seller-meta');
  const stage=el('select');stages.forEach(x=>stage.append(option(x.id,x.id==='invoice'?'Счёт готов':x.title)));stage.value=order.currentStage;
  const payment=add(el('select'),option('unpaid','Не оплачено'),option('paid','Оплачено (демо)'));payment.value=order.paymentStatus;
  const summary=el('p','','seller-summary');
  const review=el('div','','seller-diff');review.setAttribute('aria-live','polite');
  const consequence=el('p','','seller-consequence');consequence.setAttribute('role','status');
  const submit=Object.assign(el('button','Сохранить заявку','button seller-primary'),{type:'submit'});
  const reload=Object.assign(el('button','Загрузить свежую версию','filter'),{type:'button'});
  reload.hidden=true;
  const messages=el('div','','save-messages');
  const notice=el('p',savedMessage,'save-notice');
  notice.tabIndex=-1;notice.setAttribute('role','status');
  const buyer=Object.assign(el('a','Открыть заявку покупателя','text-button'),{href:'../',target:'_blank',rel:'noopener'});
  buyer.hidden=!savedMessage;
  add(messages,review,notice,buyer);
  function feedback(text,error=false){
    notice.textContent=text;notice.classList.toggle('save-error',error);buyer.hidden=true;
  }
  const logout=Object.assign(el('button','Выйти','filter'),{type:'button'});
  reload.onclick=()=>{if(!dirty||confirm('Загрузить свежую версию и сбросить правки в этой вкладке?'))refresh().catch(e=>feedback(e.message,true));};
  logout.onclick=async()=>{if(dirty&&!confirm('Выйти без сохранения?'))return;try{await api('logout',{});location.reload();}catch(e){status.textContent=e.message;}};
  add(meta,el('p','Версия '+order.revision+' · изменения становятся видны покупателю после сохранения','muted'),
    field('Этап обработки',stage),field('Оплата',payment),
    consequence);
  form.append(meta,summary);
  const rows=el('div','','seller-lines');
  const controls=[];
  form.append(add(el('section','','card seller-lines-card'),el('h2','Товарные позиции'),rows));
  for(const item of order.items){
    const details=el('details','','card seller-row');
    const sum=el('summary','Товар поставщика, артикул и срок');
    const name=inp(item.supplierName??'');const sku=inp(item.supplierSku??'','text',48);
    const qty=inp(String(item.quantity),'number');qty.min='1';qty.max='10000';qty.step='1';qty.required=true;
    const price=inp(item.unitPriceKopecks===null?'':String(item.unitPriceKopecks/100),'text',22);price.inputMode='decimal';price.placeholder='Например, 2 038,50';
    const eta=inp(item.shippingEta??'','text',100);
    const detail=el('p','','seller-line-summary');
    add(details,sum,add(el('div','','editor-grid'),field('Предложенный товар',name),field('Артикул',sku),field('Срок отгрузки',eta)));
    const heading=el('h3',item.clientName,'seller-item-title');
    const context=add(el('div','','seller-item-context'),el('span',String(item.id).padStart(2,'0'),'item-index'),add(el('div'),heading,
      el('p',item.supplierName||'Товар ещё подбирается','muted'),details));
    const row=add(el('section','','seller-item'),context,field('Количество · '+item.unit,qty),field('Цена за ед. · ₽',price),
      add(el('div','','seller-line-total'),el('small','Сумма строки'),detail));
    rows.append(row);
    controls.push({id:item.id,name,sku,qty,price,eta,detail,details});
  }
  let dirty=false,saving=false;
  const draft=()=>controls.map(({id,name,sku,qty,price,eta})=>({id,supplierName:name.value.trim(),
    supplierSku:sku.value.trim(),quantity:qty.valueAsNumber,unitPriceKopecks:parseRubles(price.value),shippingEta:eta.value.trim()}));
  function update(){
    let count=0,total=0;
    const lines=draft();
    const revising=stage.value==='invoice'&&!invoiceMatches(original,lines);
    const early=stage.value==='received'||stage.value==='matching';
    consequence.textContent=early?'На этом этапе покупатель видит заявку без цен. Чтобы показать сохранённые цены, выберите «Предложение на проверке».':revising?'Старый PDF останется неизменным. После сохранения покупатель увидит новую сумму на этапе «Предложение на проверке».':'Оригинал счёта доступен покупателю только на этапе «Счёт готов» и при совпадении состава и цен.';
    consequence.classList.toggle('warning',revising);
    submit.textContent=revising?'Сохранить и отправить на проверку':'Сохранить заявку';
    lines.forEach((row,i)=>{
      const valid=row.supplierName&&Number.isInteger(row.unitPriceKopecks)&&Number.isInteger(row.quantity);
      if(valid){count++;total+=row.unitPriceKopecks*row.quantity;}
      controls[i].detail.textContent=valid?money(row.unitPriceKopecks*row.quantity):row.supplierName?'Укажите цену и количество':'Ожидает подбора';
    });
    const changed=lines.filter((row,i)=>{
      const saved=order.items[i];
      return row.quantity!==saved.quantity||row.unitPriceKopecks!==saved.unitPriceKopecks||
        row.supplierName!==(saved.supplierName??'')||row.supplierSku!==(saved.supplierSku??'')||row.shippingEta!==(saved.shippingEta??'');
    });
    dirty=changed.length>0||stage.value!==order.currentStage||payment.value!==order.paymentStatus;
    submit.disabled=saving||!dirty;
    summary.textContent='Предварительный итог: '+money(total)+' · оценено '+count+' из '+controls.length;
    review.textContent=changed.length?'Строк изменено: '+changed.length+' · '+money(order.totalKopecks)+' → '+money(total):
      dirty?'Изменены этап или оплата.':'Нет несохранённых изменений.';
    review.classList.toggle('changed',dirty);
  }
  form.addEventListener('input',()=>{dirty=true;feedback('');update();});
  form.append(add(el('div','','sticky-actions'),messages,add(el('div','','seller-actions'),submit,reload)));
  form.prepend(add(el('div','','seller-session'),logout));
  show('Заявка №'+order.number,form);update();
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(saving||!dirty)return;
    const items=draft();
    for(const [i,entry] of controls.entries()){
      const row=items[i];
      if(!entry.qty.reportValidity())return;
      if(!Number.isFinite(row.unitPriceKopecks)&&row.unitPriceKopecks!==null || row.supplierName&&row.unitPriceKopecks===null){
        feedback('Строка '+row.id+': введите цену в рублях, до двух знаков после запятой.',true);
        entry.price.focus();return;
      }
      if(!row.supplierName&&(row.unitPriceKopecks!==null||row.supplierSku||row.shippingEta)){
        entry.details.open=true;feedback('Строка '+row.id+': укажите товар поставщика или очистите его данные.',true);entry.name.focus();return;
      }
    }
    const reviseInvoice=stage.value==='invoice'&&!invoiceMatches(original,items);
    if(reviseInvoice&&payment.value==='paid'){
      feedback('Сначала снимите учебную отметку оплаты: оплаченный счёт нельзя заменить правкой цены.',true);payment.focus();return;
    }
    saving=true;reload.hidden=true;submit.textContent='Сохраняем…';feedback('');
    const enabled=[...form.elements].filter(control=>!control.disabled);
    enabled.forEach(control=>{control.disabled=true;});
    try{
      const {order:saved}=await api('save',{revision:order.revision,stage:stage.value,payment:payment.value,items,reviseInvoice});
      const early=saved.currentStage==='received'||saved.currentStage==='matching';
      const message='Сохранено · версия '+saved.revision+'. '+(early?'Цены пока видны только продавцу.':reviseInvoice?'Покупатель видит новое предложение. Старый счёт скрыт.':'Покупатель видит актуальное предложение.');
      edit(saved,message);
      root.querySelector('.save-notice')?.focus({preventScroll:true});
    }catch(e){
      reload.hidden=e.status!==409;
      feedback(e.status===409?'Заявку изменили в другой вкладке. Ваши правки ещё здесь.':e.message,true);
      notice.focus({preventScroll:true});
    }finally{
      saving=false;enabled.forEach(control=>{control.disabled=false;});update();
    }
  });
}
async function refresh(){
  const s=await api('session');
  if(!s.signedIn){login();return;}
  const [{order},fixture]=await Promise.all([api('seller'),fetch('../materials/order.json')]);
  if(!fixture.ok)throw new Error('Не удалось сверить оригинал заявки.');
  original=(await fixture.json()).items;edit(order);
}
refresh().catch(e=>{show('Редактор недоступен');status.textContent=e.message;});
