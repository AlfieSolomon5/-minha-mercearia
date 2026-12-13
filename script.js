const SUPABASE_URL = "https://xfjawmeowdjzqyxueoxr.supabase.co";
const SUPABASE_KEY = "sb_publishable_1d1F0v6KUu-iRnR6gaQeWA_cumnvIBO";
const db = window.supabase.createClient(SUPABASE_URL,SUPABASE_KEY);

const money=value=>Number(value||0).toLocaleString('pt-PT',{style:'currency',currency:'EUR'});

function todayISO(){
 const d=new Date();
 return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}

function setStatus(message){
 document.getElementById('status').textContent=message;
}

function isLowStock(item){
 const minimum=Number(item.minimum_quantity||0);
 return minimum>0&&Number(item.quantity||0)<=minimum;
}

function showTab(tab){
 ['painel','compras','stock','despesas','movimentos'].forEach(name=>{
  document.getElementById(name).hidden=name!==tab;
  document.getElementById('tab'+name.charAt(0).toUpperCase()+name.slice(1)).classList.toggle('active',name===tab);
 });
 if(tab==='painel')loadDashboard();
 if(tab==='movimentos')loadMovements();
}

async function loadDashboard(){
 const [s,e]=await Promise.all([
  db.from('stock_items').select('*'),
  db.from('expenses').select('*')
 ]);
 if(s.error||e.error){
  setStatus('Erro ao carregar o painel.');
  return;
 }

 const stock=s.data||[],expenses=e.data||[];
 const today=todayISO(),month=today.slice(0,7);
 const stockValue=stock.reduce((sum,x)=>sum+Number(x.quantity||0)*Number(x.purchase_price||0),0);
 const expired=stock.filter(x=>x.expiry_date&&x.expiry_date<today);
 const soon=stock.filter(x=>{
  if(!x.expiry_date)return false;
  const days=(new Date(x.expiry_date+'T00:00:00')-new Date(today+'T00:00:00'))/86400000;
  return days>=0&&days<=7;
 });
 const low=stock.filter(isLowStock);
 const monthly=expenses.filter(x=>(x.purchase_date||'').slice(0,7)===month);

 document.getElementById('dashStock').textContent=money(stockValue);
 document.getElementById('dashExpenses').textContent=money(monthly.reduce((a,x)=>a+Number(x.amount||0),0));
 document.getElementById('dashProducts').textContent=stock.length;
 document.getElementById('dashSoon').textContent=soon.length;
 document.getElementById('dashExpired').textContent=expired.length;
 document.getElementById('dashLow').textContent=low.length;

 const categories={};
 monthly.forEach(x=>{
  const c=x.category||'Outros';
  categories[c]=(categories[c]||0)+Number(x.amount||0);
 });

 const chart=document.getElementById('dashboardChart');
 chart.replaceChildren();
 const entries=Object.entries(categories).sort((a,b)=>b[1]-a[1]);

 if(!entries.length){
  chart.innerHTML='<p class="empty">Ainda não há despesas este mês.</p>';
  return;
 }

 const max=Math.max(...entries.map(x=>x[1]),1);
 entries.forEach(([name,value])=>{
  const row=document.createElement('div');
  row.className='chart-row';
  const label=document.createElement('div');
  label.className='chart-label';
  const category=document.createElement('span');
  category.textContent=name;
  const amount=document.createElement('strong');
  amount.textContent=money(value);
  label.append(category,amount);
  const bg=document.createElement('div');
  bg.className='bar-bg';
  const bar=document.createElement('div');
  bar.className='bar';
  bar.style.width=(value/max*100)+'%';
  bg.append(bar);
  row.append(label,bg);
  chart.append(row);
 });
}

async function loadShopping(){
 const {data,error}=await db.from('shopping_items').select('*').order('created_at',{ascending:false});
 if(error){
  setStatus('Erro nas compras: '+error.message);
  return;
 }

 const list=document.getElementById('shoppingList');
 list.replaceChildren();

 if(!data.length){
  list.innerHTML='<p class="empty">A lista de compras está vazia.</p>';
  return;
 }

 data.forEach(item=>{
  const row=document.createElement('div');
  row.className='item';
  const info=document.createElement('div');
  info.textContent=item.name+' — '+item.quantity;
  const del=document.createElement('button');
  del.className='delete';
  del.textContent='Apagar';
  del.onclick=()=>deleteShopping(item.id);
  row.append(info,del);
  list.append(row);
 });
}

async function addShopping(){
 const name=document.getElementById('shoppingName').value.trim();
 const quantity=Number(document.getElementById('shoppingQty').value);

 if(!name||!quantity||quantity<=0){
  alert('Indica o produto e uma quantidade válida.');
  return;
 }

 const {error}=await db.from('shopping_items').insert({name,quantity});
 if(error){
  setStatus('Erro: '+error.message);
  return;
 }

 document.getElementById('shoppingName').value='';
 document.getElementById('shoppingQty').value='1';
 await loadShopping();
 setStatus('Produto adicionado à lista.');
}

async function deleteShopping(id){
 const {error}=await db.from('shopping_items').delete().eq('id',id);
 if(error){
  setStatus('Erro: '+error.message);
  return;
 }
 await loadShopping();
 setStatus('Produto apagado.');
}

function expiryInfo(date){
 if(!date)return 'Sem data de validade';
 const today=new Date(todayISO()+'T00:00:00');
 const expiry=new Date(date+'T00:00:00');
 const days=Math.round((expiry-today)/86400000);
 if(days<0)return 'EXPIRADO há '+Math.abs(days)+' dia(s)';
 if(days===0)return 'EXPIRA HOJE';
 if(days<=7)return 'Expira dentro de '+days+' dia(s)';
 return 'Validade: '+expiry.toLocaleDateString('pt-PT');
}

async function loadStock(){
 const {data,error}=await db.from('stock_items').select('*').order('created_at',{ascending:false});
 if(error){
  setStatus('Erro no stock: '+error.message);
  return;
 }

 const list=document.getElementById('stockList');
 const alerts=document.getElementById('expiryAlerts');
 const lowAlerts=document.getElementById('lowStockAlerts');
 list.replaceChildren();
 alerts.replaceChildren();
 lowAlerts.replaceChildren();

 if(!data.length){
  list.innerHTML='<p class="empty">Ainda não há produtos no stock.</p>';
  document.getElementById('stockTotal').textContent=money(0);
  await refreshMovementProducts(data);
  return;
 }

 const expired=data.filter(x=>x.expiry_date&&x.expiry_date<todayISO());
 const soon=data.filter(x=>{
  if(!x.expiry_date)return false;
  const days=(new Date(x.expiry_date+'T00:00:00')-new Date(todayISO()+'T00:00:00'))/86400000;
  return days>=0&&days<=7;
 });
 const low=data.filter(isLowStock);

 if(expired.length){
  const box=document.createElement('div');
  box.className='alerts expired';
  box.textContent='⚠️ '+expired.length+' produto(s) expirado(s)!';
  alerts.append(box);
 }

 if(soon.length){
  const box=document.createElement('div');
  box.className='alerts';
  box.textContent='⏰ '+soon.length+' produto(s) a expirar nos próximos 7 dias.';
  alerts.append(box);
 }

 if(low.length){
  const box=document.createElement('div');
  box.className='alerts low';
  box.textContent='⚠️ Atenção: '+low.length+' produto(s) atingiram ou estão abaixo do stock mínimo.';
  lowAlerts.append(box);
 }

 let total=0;

 data.forEach(item=>{
  const price=Number(item.purchase_price||0);
  const minimum=Number(item.minimum_quantity||0);
  total+=Number(item.quantity||0)*price;

  const row=document.createElement('div');
  row.className='item';

  const info=document.createElement('div');
  info.textContent=item.name+' — '+item.quantity+' '+(item.unit||'unidade');

  const small=document.createElement('small');
  small.textContent=(item.location||'Despensa')+' · '+expiryInfo(item.expiry_date)+' · '+money(price)+' / unidade';
  info.append(small);

  const minimumInfo=document.createElement('small');
  minimumInfo.textContent='Stock mínimo: '+minimum;
  if(isLowStock(item))minimumInfo.className='low-stock';
  info.append(minimumInfo);

  if(isLowStock(item)){
   const warning=document.createElement('small');
   warning.className='low-stock';
   warning.textContent='⚠️ Necessita de reposição';
   info.append(warning);
  }

  const actions=document.createElement('div');
  actions.className='stock-actions';

  const edit=document.createElement('button');
  edit.className='edit';
  edit.textContent='Editar';
  edit.onclick=()=>editStock(item.id);

  const del=document.createElement('button');
  del.className='delete';
  del.textContent='Apagar';
  del.onclick=()=>deleteStock(item.id);

  actions.append(edit,del);
  row.append(info,actions);
  list.append(row);
 });

 document.getElementById('stockTotal').textContent=money(total);
 await refreshMovementProducts(data);
}

async function refreshMovementProducts(stock){
 const select=document.getElementById('movementProduct');
 select.replaceChildren();

 if(!stock.length){
  select.innerHTML='<option value="">Não existem produtos no stock</option>';
  return;
 }

 const option=document.createElement('option');
 option.value='';
 option.textContent='Escolhe um produto';
 select.append(option);

 stock.forEach(item=>{
  const o=document.createElement('option');
  o.value=item.id;
  o.textContent=item.name+' — disponível: '+item.quantity;
  select.append(o);
 });
}

async function addStock(){
 const name=document.getElementById('stockName').value.trim();
 const quantity=Number(document.getElementById('stockQty').value);
 const minimum_quantity=Number(document.getElementById('stockMinimum').value||0);
 const location=document.getElementById('stockLocation').value;
 const expiry_date=document.getElementById('expiryDate').value||null;
 const purchase_price=Number(document.getElementById('stockPrice').value||0);

 if(!name||!quantity||quantity<=0||minimum_quantity<0||purchase_price<0){
  alert('Verifica o nome, quantidade, stock mínimo e preço.');
  return;
 }

 const {data,error}=await db.from('stock_items').insert({
  name,quantity,minimum_quantity,unit:'unidade',location,expiry_date,purchase_price
 }).select().single();

 if(error){
  setStatus('Erro: '+error.message);
  return;
 }

 const movement=await db.from('stock_movements').insert({
  stock_item_id:data.id,
  product_name:name,
  movement_type:'Entrada',
  quantity
 });

 document.getElementById('stockName').value='';
 document.getElementById('stockQty').value='1';
 document.getElementById('stockMinimum').value='0';
 document.getElementById('expiryDate').value='';
 document.getElementById('stockPrice').value='';

 await loadStock();
 await loadDashboard();

 if(movement.error){
  setStatus('Produto adicionado, mas não foi possível registar o movimento: '+movement.error.message);
 }else{
  setStatus('Produto adicionado e entrada registada no histórico.');
 }
}

let editingStockId=null;

async function editStock(id){
 const {data:item,error}=await db.from('stock_items').select('*').eq('id',id).single();

 if(error||!item){
  setStatus('Não foi possível carregar o produto.');
  return;
 }

 editingStockId=id;
 document.getElementById('editStockName').value=item.name||'';
 document.getElementById('editStockQty').value=item.quantity??0;
 document.getElementById('editStockMinimum').value=item.minimum_quantity??0;
 document.getElementById('editStockLocation').value=item.location||'Despensa';
 document.getElementById('editExpiryDate').value=item.expiry_date||'';
 document.getElementById('editStockPrice').value=item.purchase_price??0;

 document.getElementById('editStockForm').hidden=false;
 document.getElementById('editStockForm').scrollIntoView({behavior:'smooth'});
}

function cancelStockEdit(){
 editingStockId=null;
 document.getElementById('editStockForm').hidden=true;
}

async function saveStockEdit(){
 if(editingStockId===null)return;

 const name=document.getElementById('editStockName').value.trim();
 const quantity=Number(document.getElementById('editStockQty').value);
 const minimum_quantity=Number(document.getElementById('editStockMinimum').value||0);
 const location=document.getElementById('editStockLocation').value;
 const expiry_date=document.getElementById('editExpiryDate').value||null;
 const purchase_price=Number(document.getElementById('editStockPrice').value);

 if(!name||!Number.isFinite(quantity)||quantity<0||!Number.isFinite(minimum_quantity)||minimum_quantity<0||!Number.isFinite(purchase_price)||purchase_price<0){
  alert('Verifica o nome, as quantidades e o preço.');
  return;
 }

 const id=editingStockId;
 const {data:item,error}=await db.from('stock_items').select('*').eq('id',id).single();

 if(error||!item){
  setStatus('Não foi possível encontrar o produto.');
  return;
 }

 const oldQuantity=Number(item.quantity);
 const difference=quantity-oldQuantity;

 const changes={
  name,quantity,minimum_quantity,location,expiry_date,purchase_price,
  updated_at:new Date().toISOString()
 };

 const update=await db.from('stock_items').update(changes).eq('id',id);

 if(update.error){
  setStatus('Erro ao guardar alterações: '+update.error.message);
  return;
 }

 if(difference!==0){
  const movement=await db.from('stock_movements').insert({
   stock_item_id:id,
   product_name:name,
   movement_type:difference>0?'Ajuste (+)':'Ajuste (-)',
   quantity:Math.abs(difference)
  });

  if(movement.error){
   const rollback=await db.from('stock_items').update({
    name:item.name,
    quantity:item.quantity,
    minimum_quantity:item.minimum_quantity??0,
    location:item.location,
    expiry_date:item.expiry_date,
    purchase_price:item.purchase_price,
    updated_at:item.updated_at
   }).eq('id',id);

   if(rollback.error){
    setStatus('Erro no histórico e também ao repor os dados. Verifica o stock.');
   }else{
    setStatus('Erro no histórico. As alterações foram revertidas.');
   }
   return;
  }
 }

 cancelStockEdit();
 await loadStock();
 await loadDashboard();
 await loadMovements();
 setStatus('Produto atualizado com sucesso.');
}

async function deleteStock(id){
 const {error}=await db.from('stock_items').delete().eq('id',id);
 if(error){
  setStatus('Erro: '+error.message);
  return;
 }
 await loadStock();
 await loadDashboard();
 setStatus('Produto apagado.');
}

async function addMovement(){
 const id=document.getElementById('movementProduct').value;
 const quantity=Number(document.getElementById('movementQty').value);

 if(!id||!quantity||quantity<=0){
  alert('Escolhe um produto e indica uma quantidade válida.');
  return;
 }

 const {data:item,error}=await db.from('stock_items').select('*').eq('id',id).single();

 if(error||!item){
  setStatus('Não foi possível encontrar o produto.');
  return;
 }

 if(quantity>Number(item.quantity)){
  alert('Não há quantidade suficiente no stock. Disponível: '+item.quantity);
  return;
 }

 const newQuantity=Number(item.quantity)-quantity;

 const update=await db.from('stock_items').update({
  quantity:newQuantity,
  updated_at:new Date().toISOString()
 }).eq('id',id);

 if(update.error){
  setStatus('Erro ao atualizar stock: '+update.error.message);
  return;
 }

 const movement=await db.from('stock_movements').insert({
  stock_item_id:item.id,
  product_name:item.name,
  movement_type:'Saída',
  quantity
 });

 if(movement.error){
  await db.from('stock_items').update({quantity:item.quantity}).eq('id',id);
  setStatus('Não foi possível guardar o movimento. A quantidade foi reposta. '+movement.error.message);
  return;
 }

 document.getElementById('movementQty').value='1';
 await loadStock();
 await loadDashboard();
 await loadMovements();
 setStatus('Saída registada e stock atualizado.');
}

async function loadMovements(){
 const {data,error}=await db.from('stock_movements').select('*').order('created_at',{ascending:false}).limit(100);
 const list=document.getElementById('movementList');
 list.replaceChildren();

 if(error){
  list.innerHTML='<p class="empty">Erro ao carregar histórico: '+error.message+'</p>';
  return;
 }

 if(!data.length){
  list.innerHTML='<p class="empty">Ainda não existem movimentos registados.</p>';
  return;
 }

 data.forEach(item=>{
  const row=document.createElement('div');
  row.className='item';

  const info=document.createElement('div');
  info.textContent=item.product_name+' — '+item.quantity;

  const small=document.createElement('small');
  small.textContent=new Date(item.created_at).toLocaleString('pt-PT');

  const type=document.createElement('div');
  type.className=(item.movement_type==='Entrada'||item.movement_type==='Ajuste (+)')?'movement-in':'movement-out';
  type.textContent=item.movement_type;

  info.append(small);
  row.append(info,type);
  list.append(row);
 });
}

async function loadExpenses(){
 const {data,error}=await db.from('expenses').select('*').order('purchase_date',{ascending:false});

 if(error){
  setStatus('Erro nas despesas: '+error.message);
  return;
 }

 const list=document.getElementById('expenseList');
 list.replaceChildren();
 let total=0;

 data.forEach(item=>{
  total+=Number(item.amount);

  const row=document.createElement('div');
  row.className='item';

  const info=document.createElement('div');
  info.textContent=item.description+' — '+money(item.amount);

  const small=document.createElement('small');
  small.textContent=(item.category||'Mercearia')+' · '+(item.purchase_date||'Sem data');
  info.append(small);

  const del=document.createElement('button');
  del.className='delete';
  del.textContent='Apagar';
  del.onclick=()=>deleteExpense(item.id);

  row.append(info,del);
  list.append(row);
 });

 if(!data.length){
  list.innerHTML='<p class="empty">Ainda não há despesas registadas.</p>';
 }

 document.getElementById('expenseTotal').textContent=money(total);
}

async function addExpense(){
 const description=document.getElementById('expenseDescription').value.trim();
 const amount=Number(document.getElementById('expenseAmount').value);
 const category=document.getElementById('expenseCategory').value;
 const purchase_date=document.getElementById('expenseDate').value||todayISO();

 if(!description||!amount||amount<=0){
  alert('Indica uma descrição e um valor válido.');
  return;
 }

 const {error}=await db.from('expenses').insert({
  description,amount,category,purchase_date
 });

 if(error){
  setStatus('Erro: '+error.message);
  return;
 }

 document.getElementById('expenseDescription').value='';
 document.getElementById('expenseAmount').value='';
 document.getElementById('expenseDate').value='';

 await loadExpenses();
 await loadDashboard();
 setStatus('Despesa registada.');
}

async function deleteExpense(id){
 const {error}=await db.from('expenses').delete().eq('id',id);

 if(error){
  setStatus('Erro: '+error.message);
  return;
 }

 await loadExpenses();
 await loadDashboard();
 setStatus('Despesa apagada.');
}

async function startApp(){
 document.getElementById('expenseDate').value=todayISO();
 await loadShopping();
 await loadStock();
 await loadExpenses();
 await loadDashboard();
 await loadMovements();
 setStatus('Mercearia pronta.');
}

startApp();