import {money,stages} from './model.mjs?v=3';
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
  if(!res.ok)throw new Error(data.error||'Не удалось выполнить запрос.');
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
function edit(order){
  const form=el('form','','seller-form');
  const meta=el('section','','card seller-meta');
  const stage=el('select');stages.forEach(x=>stage.append(option(x.id,x.id==='invoice'?'Счёт готов':x.title)));stage.value=order.currentStage;
  const payment=add(el('select'),option('unpaid','Не оплачено'),option('paid','Оплачено (демо)'));payment.value=order.paymentStatus;
  const summary=el('p','','seller-summary');
  const submit=Object.assign(el('button','Сохранить заявку','button seller-primary'),{type:'submit'});
  const reload=Object.assign(el('button','Загрузить сохранённое','filter'),{type:'button'});
  const logout=Object.assign(el('button','Выйти','filter'),{type:'button'});
  reload.onclick=()=>{if(!dirty||confirm('Отменить несохранённые изменения?'))refresh().catch(e=>{status.textContent=e.message;});};
  logout.onclick=async()=>{if(dirty&&!confirm('Выйти без сохранения?'))return;try{await api('logout',{});location.reload();}catch(e){status.textContent=e.message;}};
  add(meta,el('p','Версия '+order.revision+' · изменения становятся видны покупателю после сохранения','muted'),
    field('Этап обработки',stage),field('Оплата',payment),
    el('p','Если состав или цены изменились, выберите «Предложение на проверке». Исходный PDF не будет выдаваться за новый счёт.','muted'));
  form.append(meta,summary);
  const controls=[];
  for(const item of order.items){
    const details=el('details','','card seller-row');
    const sum=el('summary',item.id+' · '+item.clientName);
    const name=inp(item.supplierName??'');const sku=inp(item.supplierSku??'','text',48);
    const qty=inp(String(item.quantity),'number');qty.min='1';qty.max='10000';qty.step='1';qty.required=true;
    const price=inp(item.unitPriceKopecks===null?'':String(item.unitPriceKopecks/100),'number');price.min='0';price.max='1000000';price.step='.01';
    const eta=inp(item.shippingEta??'','text',100);
    const detail=el('p','','seller-line-summary');
    add(details,sum,detail,add(el('div','','editor-grid'),field('Предложенный товар',name),field('Артикул',sku),
      field('Количество · '+item.unit,qty),field('Цена за единицу, ₽',price),field('Срок отгрузки',eta)));
    form.append(details);
    controls.push({id:item.id,name,sku,qty,price,eta,detail,details});
  }
  let dirty=false;
  const draft=()=>controls.map(({id,name,sku,qty,price,eta})=>({id,supplierName:name.value.trim(),
    supplierSku:sku.value.trim(),quantity:qty.valueAsNumber,unitPriceKopecks:price.value===''?null:Math.round(price.valueAsNumber*100),shippingEta:eta.value.trim()}));
  function update(){
    let count=0,total=0;
    draft().forEach((row,i)=>{
      const valid=row.supplierName&&Number.isInteger(row.unitPriceKopecks)&&Number.isInteger(row.quantity);
      if(valid){count++;total+=row.unitPriceKopecks*row.quantity;}
      controls[i].detail.textContent=valid?money(row.unitPriceKopecks*row.quantity):row.supplierName?'Укажите цену и количество':'Ожидает подбора';
    });
    summary.textContent='Предварительный итог: '+money(total)+' · оценено '+count+' из '+controls.length;
  }
  form.addEventListener('input',()=>{dirty=true;update();});
  form.append(add(el('div','','seller-actions'),submit,reload,logout));
  show('Заявка №'+order.number,form);update();
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    for(const entry of controls){if(!entry.qty.checkValidity()||!entry.price.checkValidity()){entry.details.open=true;form.reportValidity();return;}}
    submit.disabled=true;status.textContent='';
    try{
      const result=await api('save',{revision:order.revision,stage:stage.value,payment:payment.value,items:draft()});
      edit(result.order);status.textContent='Заявка сохранена. Покупатель увидит новую версию.';
      status.tabIndex=-1;status.focus();
    }catch(e){status.textContent=e.message;submit.disabled=false;}
  });
}
async function refresh(){
  const s=await api('session');
  if(!s.signedIn){login();return;}
  const {order}=await api('seller');edit(order);
}
refresh().catch(e=>{show('Редактор недоступен');status.textContent=e.message;});
