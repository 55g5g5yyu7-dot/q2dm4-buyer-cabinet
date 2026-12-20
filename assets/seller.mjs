import {money,stages,parseRubles,invoiceMatches} from './model.mjs?v=12';
const root=document.querySelector('#seller');
const status=document.createElement('p');
status.className='seller-status';status.setAttribute('role','status');
let csrf='';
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
  let selectedStage=order.currentStage;
  const currentIndex=stages.findIndex(step=>step.id===order.currentStage);
  const stageList=el('ol','','seller-steps');
  const stepTitles=['Принята','Подбор товаров','Проверка предложения','Счёт готов'];
  const stepButtons=stages.map(({id},index)=>{
    const item=el('li');
    const button=Object.assign(el('button','','seller-step'),{type:'button'});
    const description=el('small');
    add(button,el('span',String(index+1),'step-number'),add(el('span'),el('strong',stepTitles[index]),description));
    button.onclick=()=>{
      selectedStage=id;
      feedback('');update();
    };
    add(stageList,add(item,button));
    return {id,index,button,description};
  });
  const payment=add(el('select'),option('unpaid','Не оплачено'),option('paid','Оплачено (демо)'));payment.value=order.paymentStatus;
  const summary=el('p','','seller-summary');
  const review=el('div','','seller-diff');review.setAttribute('aria-live','polite');
  const consequence=el('p','','seller-consequence');consequence.setAttribute('role','status');
  const submit=Object.assign(el('button','Сохранить заявку','button seller-primary'),{type:'submit'});
  const issue=Object.assign(el('button','Выставить счёт','button seller-primary'),{type:'button'});
  issue.hidden=!order.canIssueInvoice;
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
  const checkApproval=Object.assign(el('button','Проверить согласование','filter'),{type:'button'});
  checkApproval.onclick=async()=>{
    if(dirty||saving)return;
    checkApproval.disabled=true;
    try{
      const {order:latest}=await api('seller');
      if(latest.revision!==order.revision)edit(latest);
      else feedback('Покупатель пока не согласовал предложение.');
    }catch(e){feedback(e.message,true);}finally{checkApproval.disabled=false;}
  };
  const logout=Object.assign(el('button','Выйти','filter'),{type:'button'});
  reload.onclick=()=>{if(!dirty||confirm('Загрузить свежую версию и сбросить правки в этой вкладке?'))refresh().catch(e=>feedback(e.message,true));};
  logout.onclick=async()=>{if(dirty&&!confirm('Выйти без сохранения?'))return;try{await api('logout',{});location.reload();}catch(e){status.textContent=e.message;}};
  const stepHeading=el('h2','Этап обработки');
  stepHeading.id='seller-stages-title';meta.setAttribute('aria-labelledby',stepHeading.id);
  add(meta,add(el('div','','seller-stage-heading'),stepHeading,el('p','Версия '+order.revision,'muted')),
    stageList,consequence,...(order.canIssueInvoice?[issue]:order.currentStage==='review'?[checkApproval]:[]),
    ...(order.currentStage==='invoice'?[field('Оплата',payment)]:[]));
  form.append(meta,summary);
  const rows=el('div','','seller-lines');
  const controls=[];
  form.append(add(el('section','','card seller-lines-card'),el('h2','Товарные позиции'),rows));
  if(order.currentStage==='received'){
    for(const item of order.items){
      rows.append(add(el('div','','received-item'),el('strong',item.clientName),el('span',item.requestedQuantity+' '+item.unit,'muted')));
    }
  }
  for(const item of order.currentStage==='received'?[]:order.items){
    const details=el('details','','card seller-row');
    const sum=el('summary','Товар поставщика, артикул и срок');
    const name=inp(item.supplierName??'');const sku=inp(item.supplierSku??'','text',48);
    const qty=inp(String(item.quantity),'number');qty.min='1';qty.max='10000';qty.step='1';qty.required=true;
    const price=inp(item.unitPriceKopecks===null?'':String(item.unitPriceKopecks/100),'text',22);price.inputMode='decimal';price.placeholder='Например, 2 038,50';
    const lead=item.dispatchLead;
    const day=value=>{const input=inp(value??'','number');input.min='0';input.max='365';input.step='1';return input;};
    const min=day(lead.min),max=day(lead.max),note=inp(lead.note,'text',160);
    const leadFields=add(el('fieldset','','lead-editor'),el('legend','Срок отгрузки · рабочие дни после оплаты'),
      add(el('div','','lead-days'),field('От',min),field('До',max)),
      field('Примечание (не влияет на расчёт)',note),
      el('small','Оставьте обе границы пустыми, если срок уточняется.','muted'));
    const detail=el('p','','seller-line-summary');
    add(details,sum,add(el('div','','editor-grid'),field('Предложенный товар',name),field('Артикул',sku)),leadFields);
    const heading=el('h3',item.clientName,'seller-item-title');
    const context=add(el('div','','seller-item-context'),el('span',String(item.id).padStart(2,'0'),'item-index'),add(el('div'),heading,
      el('p','Запрошено: '+item.requestedQuantity+' '+item.unit,'muted'),details));
    const row=add(el('section','','seller-item'),context,field('Предлагаем · '+item.unit,qty),field('Цена за ед. · ₽',price),
      add(el('div','','seller-line-total'),el('small','Сумма строки'),detail));
    rows.append(row);
    controls.push({id:item.id,name,sku,qty,price,min,max,note,detail,details});
  }
  let dirty=false,saving=false;
  const days=input=>input.value===''?null:input.valueAsNumber;
  const draft=()=>controls.map(({id,name,sku,qty,price,min,max,note})=>({id,supplierName:name.value.trim(),
    supplierSku:sku.value.trim(),offeredQuantity:qty.valueAsNumber,unitPriceKopecks:parseRubles(price.value),dispatchLead:{min:days(min),max:days(max),note:note.value.trim()}}));
  function update(){
    let count=0,total=0;
    const lines=draft();
    const revising=selectedStage==='invoice'&&!invoiceMatches(order.items,lines.map(row=>({...row,quantity:row.offeredQuantity})));
    const paid=order.paymentStatus==='paid';
    const early=selectedStage==='received'||selectedStage==='matching';
    consequence.textContent=order.currentStage==='received'?'Здесь только исходная заявка. Чтобы открыть подбор аналогов, выберите «Подбор товаров» и сохраните этап.':paid?'Оплаченные позиции защищены. Чтобы изменить цену или состав, сначала отдельно снимите учебную отметку оплаты.':early?'Сохранённые цены сразу видны покупателю. Пока идёт подбор, итог предварительный.':revising?'Выставленный счёт больше не будет доступен покупателю. После сохранения покупатель увидит новую сумму на этапе «Предложение на проверке».':order.currentStage==='review'?(order.buyerApproved?'Покупатель согласовал предложение. Можно выставить учебный счёт.':'Ожидаем согласования аналогов покупателем. До согласования счёт не выставляется.'):order.currentStage==='invoice'?'Покупателю доступен счёт на сохранённое предложение.':'Счёт можно выставить после проверки предложения.';
    consequence.classList.toggle('warning',revising);
    submit.textContent=revising?'Сохранить и отправить на проверку':'Сохранить заявку';
    lines.forEach((row,i)=>{
      const valid=row.supplierName&&Number.isInteger(row.unitPriceKopecks)&&Number.isInteger(row.offeredQuantity);
      if(valid){count++;total+=row.unitPriceKopecks*row.offeredQuantity;}
      controls[i].detail.textContent=valid?money(row.unitPriceKopecks*row.offeredQuantity):row.supplierName?'Укажите цену и количество':'Ожидает подбора';
    });
    const changed=lines.filter((row,i)=>{
      const saved=order.items[i];
      return row.offeredQuantity!==saved.quantity||row.unitPriceKopecks!==saved.unitPriceKopecks||
        row.supplierName!==(saved.supplierName??'')||row.supplierSku!==(saved.supplierSku??'')||JSON.stringify(row.dispatchLead)!==JSON.stringify({min:saved.dispatchLead.min,max:saved.dispatchLead.max,note:saved.dispatchLead.note});
    });
    dirty=changed.length>0||selectedStage!==order.currentStage||payment.value!==order.paymentStatus;
    for(const {id,index,button,description} of stepButtons){
      const current=id===order.currentStage;
      const selected=id===selectedStage&&!current;
      const available=order.allowedStages.includes(id);
      button.disabled=saving||!available;
      if(current)button.setAttribute('aria-current','step');else button.removeAttribute('aria-current');
      button.classList.toggle('stage-selected',selected);
      description.textContent=selected?'Выбран · не сохранён':current?'Текущий':available?(index<currentIndex?'Можно вернуться':'Можно выбрать'):index<currentIndex?'Пройден':id==='invoice'&&order.canIssueInvoice?'Кнопка ниже':id==='invoice'&&order.currentStage==='review'?'После согласования':'Пока недоступен';
    }
    if(selectedStage!==order.currentStage){
      consequence.textContent='Выбран этап «'+stepTitles[stages.findIndex(step=>step.id===selectedStage)]+'». Он изменится после нажатия «Сохранить заявку».';
    }
    submit.disabled=saving||!dirty;
    issue.disabled=saving||dirty;
    checkApproval.disabled=saving||dirty;
    summary.hidden=order.currentStage==='received';
    summary.textContent='Предварительный итог: '+money(total)+' · оценено '+count+' из '+controls.length;
    review.textContent=changed.length?'Строк изменено: '+changed.length+' · '+money(order.totalKopecks)+' → '+money(total):
      dirty?'Изменены этап или оплата.':'Нет несохранённых изменений.';
    review.classList.toggle('changed',dirty);
  }
  form.addEventListener('input',()=>{dirty=true;feedback('');update();});
  form.append(add(el('div','','sticky-actions'),messages,add(el('div','','seller-actions'),submit,reload)));
  form.prepend(add(el('div','','seller-session'),logout));
  show('Заявка №'+order.number,form);update();
  issue.onclick=async()=>{
    if(saving||dirty)return;
    saving=true;issue.textContent='Выставляем…';reload.hidden=true;
    const enabled=[...form.elements].filter(control=>!control.disabled);
    enabled.forEach(control=>{control.disabled=true;});
    try{
      const {order:saved}=await api('issue',{revision:order.revision});
      edit(saved,'Счёт '+saved.invoice.number+' выставлен. Покупатель может скачать PDF.');
      root.querySelector('.save-notice')?.focus({preventScroll:true});
    }catch(e){
      reload.hidden=e.status!==409;feedback(e.message,true);notice.focus({preventScroll:true});
    }finally{
      saving=false;issue.textContent='Выставить счёт';enabled.forEach(control=>{control.disabled=false;});update();
    }
  };
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(saving||!dirty)return;
    const items=draft();
    for(const [i,entry] of controls.entries()){
      const row=items[i];
      if(!entry.qty.reportValidity())return;
      for(const control of [entry.min,entry.max])if(!control.validity.valid){entry.details.open=true;control.reportValidity();return;}
      if(!Number.isFinite(row.unitPriceKopecks)&&row.unitPriceKopecks!==null || row.supplierName&&row.unitPriceKopecks===null){
        feedback('Строка '+row.id+': введите цену в рублях, до двух знаков после запятой.',true);
        entry.price.focus();return;
      }
      if(!row.supplierName&&(row.unitPriceKopecks!==null||row.supplierSku||row.dispatchLead.min!==null||row.dispatchLead.max!==null||row.dispatchLead.note)){
        entry.details.open=true;feedback('Строка '+row.id+': укажите товар поставщика или очистите его данные.',true);entry.name.focus();return;
      }
    }
    const reviseInvoice=selectedStage==='invoice'&&!invoiceMatches(order.items,items.map(row=>({...row,quantity:row.offeredQuantity})));
    if(reviseInvoice&&payment.value==='paid'){
      feedback('Сначала снимите учебную отметку оплаты: оплаченный счёт нельзя заменить правкой цены.',true);payment.focus();return;
    }
    saving=true;reload.hidden=true;submit.textContent='Сохраняем…';feedback('');
    const enabled=[...form.elements].filter(control=>!control.disabled);
    enabled.forEach(control=>{control.disabled=true;});
    try{
      const {order:saved}=await api('save',{revision:order.revision,stage:selectedStage,payment:payment.value,items,reviseInvoice});
      const early=saved.currentStage==='received'||saved.currentStage==='matching';
      const message='Сохранено · версия '+saved.revision+'. '+(early?'Покупатель видит сохранённые цены; итог предварительный.':reviseInvoice?'Покупатель видит новое предложение. Старый счёт скрыт.':'Покупатель видит актуальное предложение.');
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
  const {order}=await api('seller');edit(order);
}
refresh().catch(e=>{show('Редактор недоступен');status.textContent=e.message;});
