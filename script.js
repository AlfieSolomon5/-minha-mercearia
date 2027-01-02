const SUPABASE_URL = "https://xfjawmeowdjzqyxueoxr.supabase.co";
const SUPABASE_KEY = "sb_publishable_1d1F0v6KUu-iRnR6gaQeWA_cumnvIBO";
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = id => document.getElementById(id);
const money = v => Number(v || 0).toLocaleString('pt-PT', {style:'currency', currency:'EUR'});
const round = v => Math.round(Number(v) * 1000) / 1000;
const num = v => round(v).toLocaleString('pt-PT');
const todayISO = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const daysTo = date => Math.round((new Date(date) - new Date(todayISO())) / 86400000);
// Um produto está a acabar quando chega ao mínimo (com mínimo 0, quando acaba).
const isLow = p => Number(p.quantity) <= Number(p.minimum_quantity || 0);
const expiring = p => p.expiry_date && Number(p.quantity) > 0 && daysTo(p.expiry_date) <= 7;
const same = (a, b) => a.trim().toLocaleLowerCase('pt') === b.trim().toLocaleLowerCase('pt');

let stock = [], shopping = [], expenses = [], aliases = {}, lots = [], editLots = [], lotsFresh = false;
let lastSuccessfulLoadAt = null, lastLoadError = null;
let filter = 'Tudo', screen = 'inicio', editing = null, busy = false, barcode = null;
let billSaveKey = null, billMeta = {supplier:'', date:''};
let shoppingSaveKey = null;
const ticked = new Set(); // sugestões automáticas já no carrinho

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const empty = text => el('p', {className:'empty', textContent:text});

let toastTimer;
function toast(message, undo) {
  const box = $('toast');
  box.replaceChildren(el('span', {textContent:message}));
  if (undo) box.append(el('button', {textContent:'Anular', onclick:() => { box.hidden = true; run(undo); }}));
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.hidden = true, 5000);
}

// Avisos automáticos: sincronização, preços e leitura de faturas.
const appAlerts = new Map();
const appAlertNotified = new Set();
let priceFreshnessCheckedAt = 0;
function renderAppAlerts() {
  const panel = $('appAlerts');
  const list = $('appAlertList');
  if (!panel || !list) return;
  const items = [...appAlerts.values()];
  panel.hidden = !items.length;
  list.replaceChildren(...items.map(item => {
    const row = el('div',{className:'app-alert-item'});
    const dot = el('span',{className:'app-alert-dot','aria-hidden':'true'});
    const copy = el('div');
    copy.append(el('strong',{textContent:item.title}),el('small',{textContent:item.detail}));
    row.append(dot,copy);
    return row;
  }));
}
function clearAppAlert(key) {
  appAlerts.delete(key);
  appAlertNotified.delete(key);
  renderAppAlerts();
}
function reportAppAlert(key,title,detail) {
  const isNew = !appAlerts.has(key);
  appAlerts.set(key,{title,detail});
  renderAppAlerts();
  if (isNew && !appAlertNotified.has(key) && 'Notification' in window && Notification.permission === 'granted') {
    appAlertNotified.add(key);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration().then(reg => {
        reg?.showNotification(title,{body:detail,tag:'mercearia-'+key,icon:'icons/brand-mark.svg',silent:true});
      }).catch(()=>{});
    }
  }
}
$('dismissAppAlerts').onclick = () => {
  appAlerts.clear();
  appAlertNotified.clear();
  renderAppAlerts();
};
async function checkPriceFreshness(force=false) {
  if (!force && Date.now()-priceFreshnessCheckedAt < 10*60*1000) return;
  priceFreshnessCheckedAt = Date.now();
  try {
    const data = await q(db.from('promotions').select('source_updated_at')
      .not('source_updated_at','is',null).order('source_updated_at',{ascending:false}).limit(1));
    const latest = data?.[0]?.source_updated_at;
    if (!latest) {
      reportAppAlert('prices','Não foi possível confirmar a atualização dos preços','O catálogo não disponibilizou uma data de atualização.');
      return;
    }
    const ageHours = (Date.now()-new Date(latest).getTime())/3600000;
    if (!Number.isFinite(ageHours) || ageHours > 72) {
      reportAppAlert('prices','Os preços podem estar desatualizados','Última atualização registada: '+new Date(latest).toLocaleString('pt-PT')+'. Confirma os preços na loja.');
    } else clearAppAlert('prices');
  } catch (error) {
    reportAppAlert('prices','Não foi possível verificar os preços',error?.message||'Verifica a ligação e tenta novamente.');
  }
}


async function q(request) {
  const {data, error} = await request;
  if (error) throw error;
  return data;
}

// Executa as ações em fila, uma de cada vez (nenhum toque se perde) e volta a ler os dados.
let queue = Promise.resolve();
function run(action) {
  queue = queue.then(async () => {
    busy = true;
    try { await action(); }
    catch (e) { toast('Não foi possível guardar: ' + e.message); }
    try { await load(); }
    catch (e) { toast('Sem ligação à mercearia: ' + e.message); }
    busy = false;
  });
  return queue;
}

async function load() {
  let names = [];
  lotsFresh = false;
  try {
    [stock, shopping, expenses, names, lots] = await Promise.all([
      q(db.from('stock_items').select('*').order('name')),
      q(db.from('shopping_items').select('*').order('created_at')),
      q(db.from('expenses').select('*').order('purchase_date', {ascending:false})),
      q(db.from('alias_fatura').select('original,nome')),
      q(db.from('stock_lots').select('*'))
    ]);
    lotsFresh = true;
    lastSuccessfulLoadAt = new Date();
    lastLoadError = null;
    clearAppAlert('sync');
    aliases = Object.fromEntries(names.map(a => [a.original, a.nome]));
    render();
    checkPriceFreshness().catch(()=>{});
    if (screen === 'historico') await renderHistory();
  } catch (error) {
    lastLoadError = error?.message || 'Erro desconhecido';
    reportAppAlert('sync','A sincronização falhou',lastLoadError+' Verifica a ligação e tenta atualizar novamente.');
    throw error;
  }
}

const movement = (id, name, type, quantity) =>
  q(db.from('stock_movements').insert({stock_item_id:id, product_name:name, movement_type:type, quantity:round(quantity)}));

// Lê a quantidade atual antes de mudar, para não apagar alterações de outra pessoa.
async function changeQty(id, delta) {
  const result = await q(db.rpc('adjust_stock_atomic', {p_stock_id:id, p_delta:delta, p_movement_type:null}));
  return Number(result?.delta || 0);
}

// Ao tirar unidades, gasta primeiro as que expiram mais cedo e atualiza a validade do produto.
async function useLots(id, amount) {
  const rows = await q(db.from('stock_lots').select('*').eq('stock_item_id', id).order('expiry_date'));
  if (!rows.length) return;
  let left = amount;
  const remaining = [];
  for (const l of rows) {
    if (left <= 0) { remaining.push(l); continue; }
    if (Number(l.quantity) <= left) { left = round(left - Number(l.quantity)); await q(db.from('stock_lots').delete().eq('id', l.id)); }
    else { const quantity = round(Number(l.quantity) - left); left = 0; await q(db.from('stock_lots').update({quantity}).eq('id', l.id)); remaining.push({...l, quantity}); }
  }
  await q(db.from('stock_items').update({expiry_date:remaining.length ? remaining[0].expiry_date : null}).eq('id', id));
}

function step(p, delta) {
  run(async () => {
    const real = await changeQty(p.id, delta);
    if (real) toast(p.name + (real > 0 ? ': entrou ' : ': saiu ') + num(Math.abs(real)), () => changeQty(p.id, -real));
  });
}

function shoppingEntries() {
  const manual = shopping.map(s => ({key:'m' + s.id, id:s.id, name:s.name, quantity:Number(s.quantity), done:s.purchased, why:'Juntado à mão'}));
  const auto = stock.filter(p => isLow(p) && !shopping.some(s => same(s.name, p.name))).map(p => ({
    key:'a' + p.id, stockId:p.id, name:p.name, done:ticked.has(p.id),
    quantity:Math.max(1, Math.ceil(Number(p.minimum_quantity || 0) - Number(p.quantity) + 1)),
    why:'Entrou sozinho: a acabar'
  }));
  return [...auto, ...manual];
}

function render() {
  const exp = stock.filter(expiring).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
  const low = stock.filter(isLow);
  const entries = shoppingEntries();
  const names = list => list.slice(0, 3).map(p => p.name).join(', ') + (list.length > 3 ? '...' : '');

  $('nExpiry').textContent = exp.length;
  $('tExpiry').textContent = names(exp.map(p => ({name:p.name + ' (' + expiryText(p.expiry_date).toLowerCase() + ')'}))) || 'Nada nos próximos 7 dias';
  $('nLow').textContent = low.length;
  $('tLow').textContent = names(low) || 'Não falta nada';
  $('tList').textContent = entries.length + (entries.length === 1 ? ' produto na lista' : ' produtos na lista');

  renderStock();
  renderShopping(entries);
  renderExpenses();
}

function expiryText(date) {
  const d = daysTo(date);
  if (d < 0) return 'Expirado';
  if (d === 0) return 'Expira hoje';
  if (d <= 7) return 'Expira em ' + d + (d === 1 ? ' dia' : ' dias');
  return 'Validade: ' + new Date(date + 'T00:00:00').toLocaleDateString('pt-PT');
}

function renderStock() {
  $('filters').replaceChildren(...['Tudo', 'Despensa', 'Frigorífico', 'Congelador'].map(f =>
    el('button', {textContent:f, className:f === filter ? 'on' : '', onclick:() => { filter = f; renderStock(); }})));
  const term = $('search').value.trim().toLocaleLowerCase('pt');
  const shown = stock.filter(p => (filter === 'Tudo' || p.location === filter) && p.name.toLocaleLowerCase('pt').includes(term))
    .sort((a, b) => (expiring(b) ? 1 : 0) - (expiring(a) ? 1 : 0) || (expiring(a) && expiring(b) ? a.expiry_date.localeCompare(b.expiry_date) : 0) || a.name.localeCompare(b.name, 'pt'));

  $('stockList').replaceChildren(...shown.map(p => {
    const notes = [p.location || 'Despensa'];
    if (Number(p.quantity) === 0) notes.push('Acabou');
    else if (isLow(p)) notes.push('A acabar');
    const d = p.expiry_date ? daysTo(p.expiry_date) : null;
    const tag = d === null ? null : d <= 7 && Number(p.quantity) > 0
      ? el('span', {className:'tag ' + (d <= 2 ? 'hot' : 'warm'), textContent:expiryText(p.expiry_date)})
      : el('span', {textContent:expiryText(p.expiry_date)});
    return el('div', {className:'item'},
      el('button', {className:'info', title:'Editar', onclick:() => openProduct(p)},
        el('strong', {textContent:p.name}),
        el('small', {}, notes.join(' · '), ...(tag ? [' · ', tag] : []))),
      el('button', {className:'round', textContent:'−', ariaLabel:'Retirar um ' + p.name, onclick:() => step(p, -1)}),
      el('strong', {className:'qty', textContent:num(p.quantity)}),
      el('button', {className:'round fill', textContent:'+', ariaLabel:'Juntar um ' + p.name, onclick:() => step(p, 1)}));
  }));
  if (!shown.length) $('stockList').append(empty(stock.length ? 'Nenhum produto encontrado.' : 'A despensa está vazia. Toca em + para começar.'));
  $('stockTotal').textContent = money(stock.reduce((s, p) => s + Number(p.quantity) * Number(p.purchase_price || 0), 0));
}

function renderShopping(entries) {
  $('shopList').replaceChildren(...entries.map(e => {
    const toggle = () => {
      if (e.stockId) { ticked.has(e.stockId) ? ticked.delete(e.stockId) : ticked.add(e.stockId); render(); }
      else run(() => q(db.from('shopping_items').update({purchased:!e.done}).eq('id', e.id)));
    };
    const row = el('div', {className:'item' + (e.done ? ' done' : '')},
      el('button', {className:'tick', textContent:e.done ? '✓' : '', ariaLabel:'Comprado: ' + e.name, ariaPressed:String(e.done), onclick:toggle}),
      el('button', {className:'info', onclick:toggle}, el('strong', {textContent:e.name}), el('small', {textContent:e.why})),
      el('span', {textContent:'× ' + num(e.quantity)}));
    if (!e.stockId) row.append(el('button', {className:'close', textContent:'×', ariaLabel:'Tirar da lista: ' + e.name, onclick:() => {
      if (confirm('Tirar "' + e.name + '" da lista?')) run(() => q(db.from('shopping_items').delete().eq('id', e.id)));
    }}));
    return row;
  }));
  if (!entries.length) $('shopList').append(empty('A lista está vazia.'));
  const done = entries.filter(e => e.done);
  $('stockUp').hidden = !done.length;
  $('stockUp').textContent = 'Guardar na despensa (' + done.length + ')';
  $('clearDone').hidden = !done.length;
}

async function stockUp(total) {
  const selected = shoppingEntries().filter(e => e.done);
  if (!selected.length) return;
  if (!shoppingSaveKey) shoppingSaveKey = crypto.randomUUID();
  const result = await q(db.rpc('complete_shopping_atomic', {
    p_idempotency_key:shoppingSaveKey,
    p_entries:selected.map(e => ({
      name:e.name,
      quantity:round(e.quantity),
      stock_id:e.stockId || null,
      shopping_id:e.stockId ? null : e.id
    })),
    p_total:Math.max(0,Number(total)||0)
  }));
  selected.forEach(e => { if (e.stockId) ticked.delete(e.stockId); });
  shoppingSaveKey = null;
  toast(result?.duplicate
    ? 'Esta compra já tinha sido guardada. Não foram criados registos duplicados.'
    : (selected.length + (selected.length===1?' produto guardado':' produtos guardados') +
      (Number(total)>0 ? ' e despesa de '+money(total)+' registada.' : ' na despensa.')));
}

function renderExpenses() {
  const month = expenses.filter(x => (x.purchase_date || '').startsWith(todayISO().slice(0, 7)));
  const total = money(month.reduce((s, x) => s + Number(x.amount), 0));
  $('homeMonth').textContent = total;
  $('monthTotal').textContent = total;

  const cats = {};
  month.forEach(x => cats[x.category || 'Outros'] = (cats[x.category || 'Outros'] || 0) + Number(x.amount));
  const max = Math.max(...Object.values(cats), 1);
  $('chart').replaceChildren(...Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([name, value]) => {
    const bar = el('div', {className:'bar'});
    bar.style.width = value / max * 100 + '%';
    return el('div', {}, el('div', {className:'between'}, el('span', {textContent:name}), el('strong', {textContent:money(value)})), bar);
  }));

  $('expenseList').replaceChildren(...expenses.map(x => el('div', {className:'item'},
    el('div', {className:'info'}, el('strong', {textContent:x.description}),
      el('small', {textContent:(x.category || 'Outros') + ' · ' + (x.purchase_date ? new Date(x.purchase_date + 'T00:00:00').toLocaleDateString('pt-PT') : 'Sem data')})),
    el('strong', {textContent:money(x.amount)}),
    el('button', {className:'close', textContent:'×', ariaLabel:'Apagar despesa: ' + x.description, onclick:() => {
      if (confirm('Apagar a despesa "' + x.description + '"?')) run(() => q(db.from('expenses').delete().eq('id', x.id)));
    }}))));
  if (!expenses.length) $('expenseList').append(empty('Ainda não há despesas. Toca em + para registar.'));
}

async function renderHistory() {
  const rows = await q(db.from('stock_movements').select('*').order('created_at', {ascending:false}).limit(100));
  $('movementList').replaceChildren(...rows.map(m => {
    const type = String(m.movement_type || '');
    const movementClass = /sa[ií]da|ajuste\s*\(-\)/i.test(type)
      ? 'movement-out'
      : /ajuste/i.test(type) ? 'movement-adjustment' : 'movement-in';
    return el('div', {className:'item'},
      el('div', {className:'info'}, el('strong', {textContent:m.product_name}),
        el('small', {textContent:new Date(m.created_at).toLocaleString('pt-PT')})),
      el('span', {className:'movement-badge ' + movementClass, textContent:type + ' ' + num(m.quantity)}));
  }));
  if (!rows.length) $('movementList').append(empty('Ainda não há movimentos.'));
}

function show(name) {
  screen = name;
  document.querySelectorAll('.screen').forEach(s => s.hidden = s.id !== name);
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.go === name));
  $('fab').hidden = name === 'lista' || name === 'historico' || name === 'promocoes';
  window.scrollTo(0, 0);
  if (name === 'historico') renderHistory().catch(e => toast(e.message));
  if (name === 'promocoes') renderPromotions().catch(() => toast('Não foi possível carregar as promoções.'));
}



// ---------- Promoções: fontes oficiais e catálogo atualizado ----------
const promoSources = [
  {id:'continente',name:'Continente',mark:'C',kind:'Folhetos e campanhas',url:'https://www.continente.pt/folhetos/',description:'Folhetos semanais, campanhas e ofertas da loja.'},
  {id:'pingo-doce',name:'Pingo Doce',mark:'PD',kind:'Campanhas da loja',url:'https://www.pingodoce.pt/',description:'Campanhas e informação oficial; sem feed público estruturado confirmado.'},
  {id:'aldi',name:'ALDI',mark:'A',kind:'Oportunidades da semana',url:'https://www.aldi.pt/oportunidades-da-semana.html',description:'Produtos e preços publicados nas oportunidades semanais.'},
  {id:'lidl',name:'Lidl',mark:'L',kind:'Ofertas e folhetos',url:'https://www.lidl.pt/c/c831',description:'Promoções semanais, ofertas de fim de semana e folhetos especiais.'},
  {id:'mercadona',name:'Mercadona',mark:'M',kind:'Preços e novidades',url:'https://www.mercadona.pt/',description:'Catálogo e novidades; não publica um folheto promocional regular.'}
];
let promoFilter = 'todos';
const promoDate = value => value ? new Date(value+'T12:00:00').toLocaleDateString('pt-PT') : '';
const promoStatusLabel = source => {
  if(!source) return 'Fonte oficial';
  if(source.status==='ok') return source.item_count+' produtos recolhidos';
  if(source.status==='unsupported') return 'Sem folheto promocional regular';
  if(source.status==='error') return 'Última atualização com erro';
  if(source.status==='partial') return source.message || 'Folheto oficial — extração parcial';
  return 'A aguardar recolha';
};
function promotionCompareKey(p){
  const name=String(p.product_name||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt').replace(/[^a-z0-9]+/g,' ').trim();
  const unit=String(p.unit_label||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt').replace(/\s+/g,' ').trim();
  return name+'|'+unit;
}
function renderPromotionComparisons(items){
  const groups=new Map();
  items.filter(p=>p.current_price!=null && Number(p.current_price)>0 && p.product_name && !/folheto|campanha/i.test(p.category||'')).forEach(p=>{
    const key=promotionCompareKey(p);
    if(!groups.has(key)) groups.set(key,[]);
    const rows=groups.get(key);
    if(!rows.some(x=>x.store===p.store)) rows.push(p);
  });
  const comparable=[...groups.values()].filter(g=>new Set(g.map(p=>p.store)).size>1);
  const host=$('promoComparisons');
  if(!host) return;
  if(!comparable.length){host.replaceChildren(empty('Ainda não há o mesmo produto, com unidade compatível e preços confirmados, em duas ou mais lojas. À medida que forem integradas novas fontes, as comparações aparecem aqui.'));return;}
  host.replaceChildren(...comparable.map(group=>{
    const sorted=[...group].sort((a,b)=>Number(a.current_price)-Number(b.current_price));
    const cheapest=sorted[0];
    return el('article',{className:'promo-comparison'},
      el('div',{className:'promo-comparison-heading'},el('strong',{textContent:cheapest.product_name}),el('small',{textContent:cheapest.unit_label||'Unidade não especificada'})),
      el('div',{className:'promo-comparison-prices'},...sorted.map(p=>{
        const store=promoSources.find(s=>s.id===p.store);
        return el('div',{className:'promo-comparison-price'+(p===cheapest?' is-cheapest':'')},el('span',{textContent:store?.name||p.store}),el('strong',{textContent:money(p.current_price)}),...(p===cheapest?[el('small',{textContent:'Preço mais baixo'})]:[]));
      }))
    );
  }));
}
function addPromotionToShopping(p){
  const existingStock=stock.find(x=>same(x.name,p.product_name)&&isLow(x));
  if(existingStock){toast(p.product_name+' já está na lista por estar a acabar.');return;}
  const existing=shopping.find(x=>same(x.name,p.product_name));
  run(async()=>{
    if(existing) await q(db.from('shopping_items').update({quantity:Number(existing.quantity||1)+1,purchased:false}).eq('id',existing.id));
    else await q(db.from('shopping_items').insert({name:p.product_name,quantity:1}));
    const store=promoSources.find(s=>s.id===p.store);
    toast(p.product_name+' adicionado à lista'+(store?' · '+store.name:'')+'.');
  });
}
// Cache temporária: os preços só são reutilizados durante 5 minutos.
const LIVE_PRICE_CACHE_TTL = 5 * 60 * 1000;
const LIVE_PRICE_CACHE_MAX = 50;
let livePriceCache = new Map();
async function renderPromotions(){
  const rawTerm = ($('promoSearch')?.value || '').trim();
  const normalizeSearch = value => String(value || '').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const queryTokens = normalizeSearch(rawTerm).split(' ').filter(Boolean);
  const filters = [{id:'todos',label:'Todos'},{id:'aldi',label:'ALDI'},{id:'continente',label:'Continente'},{id:'pingo-doce',label:'Pingo Doce'},{id:'lidl',label:'Lidl'},{id:'mercadona',label:'Mercadona'}];
  $('promoFilters').replaceChildren(...filters.map(f => el('button',{
    type:'button',textContent:f.label,className:promoFilter===f.id?'on':'',
    onclick:()=>{promoFilter=f.id;renderPromotions().catch(e=>toast(e.message||'Não foi possível carregar os preços.'));}
  })));
  $('promoProducts').replaceChildren(empty(queryTokens.length?'A pesquisar nos catálogos dos supermercados...':'Pesquisa um produto para consultar os preços disponíveis.'));
  $('promoCount').textContent='PESQUISA';
  if(!queryTokens.length){
    $('promoResultsTitle').textContent='Produtos disponíveis';
    $('promoSyncMeta').textContent='Escreve o nome de um produto. A pesquisa consulta preços atuais onde existe catálogo digital.';
    return;
  }
  if(queryTokens.join('').length < 2){
    $('promoProducts').replaceChildren(empty('Escreve pelo menos duas letras para pesquisar.'));
    return;
  }

  const cacheKey = normalizeSearch(rawTerm);
  const cached = livePriceCache.get(cacheKey);
  let liveData = cached && (Date.now() - cached.fetchedAt) < LIVE_PRICE_CACHE_TTL ? cached.data : null;
  if(!liveData){
    livePriceCache.delete(cacheKey);
    const {data:{session}} = await db.auth.getSession();
    if(!session?.access_token) throw new Error('A sessão expirou. Entra novamente na aplicação.');
    const response = await fetch(SUPABASE_URL + '/functions/v1/comparar-precos-pesquisa',{
      method:'POST',
      headers:{'Content-Type':'application/json','apikey':SUPABASE_KEY,'Authorization':'Bearer '+session.access_token},
      body:JSON.stringify({query:rawTerm,store:'todos'})
    });
    liveData = await response.json().catch(()=>({}));
    if(!response.ok || !liveData.ok) throw new Error(liveData.error || 'Não foi possível pesquisar os catálogos.');
    livePriceCache.set(cacheKey,{data:liveData,fetchedAt:Date.now()});
    while(livePriceCache.size > LIVE_PRICE_CACHE_MAX) livePriceCache.delete(livePriceCache.keys().next().value);
  }
  clearAppAlert('prices');

  const searchTokens = queryTokens.filter(t => !['fruta','fruto','fresca','fresco','frescas','frescos'].includes(t));
  const matchesToken = (queryToken, productToken) =>
    productToken === queryToken ||
    (queryToken.length >= 4 && productToken.startsWith(queryToken) && productToken.length-queryToken.length <= 3) ||
    (productToken.length >= 4 && queryToken.startsWith(productToken) && queryToken.length-productToken.length <= 3);

  // Produtos frescos: a palavra tem de identificar o produto principal,
  // nunca apenas um ingrediente, aroma ou parte da descrição.
  const produceProfiles = {
    laranja: { terms:['laranja','laranjas'], excluded:['sumo','suco','nectar','néctar','iogurte','bolo','bolacha','compota','doce','geleia','refrigerante','bebida','xarope','aroma','essencia','essência','gelado','chocolate','recheio','chá','cha'] },
    banana: { terms:['banana','bananas'], excluded:['sumo','suco','nectar','iogurte','bolo','bolacha','compota','doce','bebida','xarope','aroma','essencia','gelado','chocolate','papas','cereais'] },
    maca: { terms:['maca','macas'], excluded:['sumo','suco','nectar','iogurte','bolo','bolacha','compota','doce','bebida','xarope','aroma','essencia','gelado','chocolate','puré','pure'] },
    pera: { terms:['pera','peras'], excluded:['sumo','suco','nectar','iogurte','bolo','bolacha','compota','doce','bebida','xarope','aroma','essencia','gelado'] },
    limao: { terms:['limao','limoes'], excluded:['sumo','suco','nectar','iogurte','bolo','bolacha','compota','doce','bebida','refrigerante','xarope','aroma','essencia','gelado','detergente','limpeza'] },
    tangerina: { terms:['tangerina','tangerinas'], excluded:['sumo','suco','nectar','iogurte','bolo','bolacha','compota','doce','bebida','refrigerante','xarope','aroma','essencia','gelado'] },
    morango: { terms:['morango','morangos'], excluded:['iogurte','bolo','bolacha','compota','doce','bebida','xarope','aroma','essencia','gelado','chocolate','recheio'] },
    uva: { terms:['uva','uvas'], excluded:['sumo','suco','nectar','iogurte','bolo','bolacha','compota','doce','bebida','vinagre','gelado','chocolate'] },
    tomate: { terms:['tomate','tomates'], excluded:['polpa','molho','ketchup','sopa','sumo','suco','concentrado','conserva','enlatado'] },
    batata: { terms:['batata','batatas'], excluded:['frita','fritas','chips','puré','pure','congelada','congeladas','snack'] },
    cebola: { terms:['cebola','cebolas'], excluded:['sopa','molho','desidratada','desidratadas','em po','em pó'] },
    cenoura: { terms:['cenoura','cenouras'], excluded:['sopa','sumo','suco','bolo','puré','pure'] },
    alface: { terms:['alface'], excluded:['semente','sementes'] },
    pepino: { terms:['pepino','pepinos'], excluded:['conserva','pickles','picles'] }
  };
  const produceKey = searchTokens[0];
  const produce = produceProfiles[produceKey] || Object.values(produceProfiles).find(profile => profile.terms.includes(produceKey));
  const isProduceSearch = !!produce;
  const shown = (liveData.products || []).filter(p=>{
    const hasPrice=p.current_price!=null && Number(p.current_price)>0;
    const productNameTokens=normalizeSearch(p.product_name).split(' ').filter(Boolean);
    const categoryTokens=normalizeSearch(p.category).split(' ').filter(Boolean);
    const firstQueryToken=searchTokens[0];
    const mainProductMatch=productNameTokens.length>0 && matchesToken(firstQueryToken,productNameTokens[0]);
    const categoryProductMatch=categoryTokens.some(ct=>matchesToken(firstQueryToken,ct));
    const remainingTermsMatch=searchTokens.slice(1).every(qt=>productNameTokens.slice(1).some(pt=>matchesToken(qt,pt)));
    // A primeira palavra pesquisada tem de identificar o produto principal
    // (ou a sua categoria). Não basta aparecer como ingrediente no fim do nome.
    const wordMatch=searchTokens.length>0 && (mainProductMatch || categoryProductMatch) && remainingTermsMatch;
    const categoryText=categoryTokens.join(' ');
    const productNameText=productNameTokens.join(' ');
    // Termos que indicam receita, refeição preparada, sabor ou transformação
    // do produto pesquisado. Aplicam-se a todas as pesquisas, não só a fruta.
    const derivativeTerms = [
      'bolonhesa','carbonara','pesto','lasanha','pizza','recheado','recheada',
      'recheados','recheadas','com molho','molho','preparado','preparada',
      'preparados','preparadas','pronto','pronta','prontos','prontas',
      'refeicao','refeicoes','refeicao pronta','com sabor','sabor','aroma',
      'essencia','iogurte','bebida','nectar','sumo','suco','refrigerante',
      'sobremesa','bolo','bolacha','biscoito','gelado','chocolate','creme',
      'compota','geleia','doce','sopa','pure','polpa','concentrado',
      'conserva','enlatado','snack','barra','papas'
    ];
    const derivativeInName=derivativeTerms.some(term=>{
      const normalized=normalizeSearch(term);
      return (' '+productNameText+' ').includes(' '+normalized+' ');
    });
    const derivativeCategory=/refeicao|prato preparado|sobremesa|padaria|pastelaria|bebida|lacteo|congelado preparado/.test(categoryText);
    const isProduceMatch = produce
      ? (() => {
          const exactProduceToken = productNameTokens.some(pt=>produce.terms.includes(pt));
          const startsWithProduce = productNameTokens.length>0 && produce.terms.includes(productNameTokens[0]);
          const fruitCategory = /(^| )(fruta|frutas|hortofruticola|hortofruticolas|frescos|frescas)( |$)/.test(categoryText);
          const forbidden = produce.excluded.some(term=>productNameTokens.includes(normalizeSearch(term)));
          const transformedCategory = /sumo|suco|nectar|iogurte|lacteo|bolo|bolacha|compota|refrigerante|bebida|gelado|chocolate|aroma|essencia|sobremesa|doce/.test(categoryText);
          return exactProduceToken && (startsWithProduce || fruitCategory) && !forbidden && !transformedCategory;
        })()
      : true;
    p._main=true;
    return hasPrice && wordMatch && !derivativeInName && !derivativeCategory && isProduceMatch &&
      (promoFilter==='todos'||p.store===promoFilter);
  });
  shown.sort((a,b)=>Number(a.current_price)-Number(b.current_price));
  const mainCount=shown.filter(p=>p._main).length;
  $('promoResultsTitle').textContent='Resultados para «'+rawTerm+'»';
  $('promoCount').textContent=shown.length+' '+(shown.length===1?'PREÇO':'PREÇOS');
  const sourceState=liveData.stores||{};
  const sourceErrors=Object.entries(sourceState).filter(([,v])=>v.status==='error').map(([store,v])=>(promoSources.find(s=>s.id===store)?.name||store)+': '+v.message);
  const checked=liveData.checked_at?new Date(liveData.checked_at).toLocaleTimeString('pt-PT',{hour:'2-digit',minute:'2-digit'}):'agora';
  const unavailable=sourceState.mercadona?.message;
  $('promoSyncMeta').textContent='Consulta em direto · '+checked+'. Até 7 créditos ReefAPI por pesquisa completa. '+(unavailable?'Mercadona: sem catálogo português integrado.':'');
  if(sourceErrors.length) $('promoSyncMeta').textContent+=' Fontes com erro: '+sourceErrors.join(' · ');

  const cards=shown.map((p,index)=>{
    const store=promoSources.find(s=>s.id===p.store);
    const discount=p.previous_price&&Number(p.previous_price)>Number(p.current_price)
      ? Math.round((1-Number(p.current_price)/Number(p.previous_price))*100) : 0;
    const visual=p.image_url?el('img',{src:p.image_url,alt:p.product_name,loading:'lazy'}):el('span',{textContent:store?.mark||'€','aria-hidden':'true'});
    const prices=el('div',{className:'promo-product-prices'},
      el('strong',{className:'promo-product-current',textContent:money(p.current_price)}),
      ...(p.previous_price&&Number(p.previous_price)>Number(p.current_price)?[el('span',{className:'promo-product-previous',textContent:money(p.previous_price)})]:[])
    );
    const validity=[p.valid_from?'Desde '+promoDate(p.valid_from):'',p.valid_until?'Até '+promoDate(p.valid_until):'',(!p.valid_from&&!p.valid_until?'Validade não indicada pela loja':'')].filter(Boolean).join(' · ');
    return el('article',{className:'promo-product'},
      el('div',{className:'promo-product-visual'},visual),
      el('div',{className:'promo-product-copy'},
        el('div',{className:'promo-product-topline'},
          el('span',{className:'promo-product-store',textContent:store?.name||p.store}),
          ...(index===0?[el('span',{className:'promo-product-best',textContent:'Preço mais baixo encontrado'})]:[]),
          ...(discount?[el('span',{className:'promo-product-discount',textContent:'-'+discount+'%'})]:[])
        ),
        el('h3',{textContent:p.product_name}),
        ...(p.brand?[el('p',{className:'promo-product-unit',textContent:p.brand})]:[]),
        prices,
        ...(p.unit_label?[el('p',{className:'promo-product-unit',textContent:p.unit_label})]:[]),
        ...(p.unit_price_text?[el('p',{className:'promo-product-unit',textContent:p.unit_price_text})]:[]),
        ...(validity?[el('p',{className:'promo-product-validity',textContent:validity})]:[]),
        el('a',{className:'promo-product-source',href:p.source_url,target:'_blank',rel:'noopener noreferrer',textContent:'Ver preço na loja ↗'}),
        el('button',{type:'button',className:'promo-add-button',textContent:'＋ Adicionar à lista',onclick:()=>addPromotionToShopping(p)})
      )
    );
  });
  if(mainCount&&mainCount<cards.length) cards.splice(mainCount,0,el('h3',{className:'promo-more',textContent:'Outros produtos que mencionam «'+rawTerm+'»'}));
  $('promoProducts').replaceChildren(...cards);
  if(!shown.length){
    const mercadonaOnly=promoFilter==='mercadona';
    const searchedName = searchTokens.join(' ') || rawTerm;
    $('promoProducts').append(empty(mercadonaOnly?'Ainda não existe uma fonte de preços do Mercadona em Portugal integrada.':isProduceSearch?'Não encontrei fruta ou produto fresco correspondente a «'+searchedName+'» com preço confirmado. Foram excluídos sumos, iogurtes, bolos e outros produtos transformados.':'Não encontrei produtos cujo nome corresponda a «'+rawTerm+'» com preço disponível nos catálogos consultados.'));
  }
}
$('promoSearch').oninput = () => {
  if(!$('promoSearch').value.trim()) renderPromotions().catch(e=>{reportAppAlert('prices','A pesquisa de preços falhou',e?.message||'Não foi possível consultar os catálogos.');toast('Não foi possível carregar as promoções.');});
};
$('promoSearchForm').onsubmit = event => {
  event.preventDefault();
  renderPromotions().catch(e=>{reportAppAlert('prices','A pesquisa de preços falhou',e?.message||'Não foi possível consultar os catálogos.');toast('Não foi possível carregar as promoções.');});
};

function openProduct(p) {
  if (!lotsFresh) { toast('Não foi possível confirmar as validades. Atualiza a aplicação antes de editar produtos.'); return; }
  editing = p || null;
  setBarcode(p ? p.barcode : null);
  $('productForm').reset();
  $('productTitle').textContent = p ? 'Editar produto' : 'Adicionar produto';
  $('pDelete').hidden = !p;
  $('pEmpty').hidden = !p || Number(p.quantity) === 0;
  editLots = p ? lots.filter(l => l.stock_item_id === p.id).map(l => ({quantity:Number(l.quantity), expiry_date:l.expiry_date})) : [];
  drawLots();
  $('pMore').open = !!p;
  if (p) {
    $('pName').value = p.name;
    $('pQty').value = p.quantity;
    $('pPlace').value = p.location || 'Despensa';
    $('pExpiry').value = p.expiry_date || '';
    $('pPrice').value = p.purchase_price ?? '';
    $('pMin').value = p.minimum_quantity ?? 0;
  }
  $('productDialog').showModal();
}

async function saveProduct() {
  if (!lotsFresh) throw new Error('Não foi possível confirmar as validades atuais. Tenta novamente antes de guardar.');
  const item = {
    name:$('pName').value.trim(), quantity:round($('pQty').value), location:$('pPlace').value,
    expiry_date:$('pExpiry').value || null, purchase_price:Number($('pPrice').value || 0),
    minimum_quantity:Number($('pMin').value || 0), barcode
  };
  if (!item.name) throw new Error('falta o nome do produto');
  const newLots = editLots.filter(l => l.expiry_date && Number(l.quantity) > 0);
  const result = await q(db.rpc('save_product_atomic', {
    p_stock_id:editing?.id || null,
    p_original_quantity:editing ? Number(editing.quantity) : null,
    p_item:item,
    p_lots:newLots.map(l => ({quantity:round(l.quantity), expiry_date:l.expiry_date}))
  }));
  $('productDialog').close();
  toast('Guardado. Quantidade: '+num(result.quantity)+'.');
}


function drawLots() {
  $('lotList').replaceChildren(...editLots.map((l, i) => el('div', {className:'lotrow'},
    el('input', {type:'number', inputMode:'decimal', min:'0', step:'any', value:l.quantity, ariaLabel:'Quantas unidades', oninput:e => { l.quantity = Number(e.target.value); }}),
    el('input', {type:'date', value:l.expiry_date || '', ariaLabel:'Validade deste grupo', oninput:e => { l.expiry_date = e.target.value; }}),
    el('button', {type:'button', className:'close', textContent:'×', ariaLabel:'Tirar esta validade', onclick:() => { editLots.splice(i, 1); drawLots(); }}))));
}
$('lotAdd').onclick = () => { editLots.push({quantity:1, expiry_date:''}); drawLots(); };
$('pEmpty').onclick = () => {
  if (!editing) return;
  const p = editing;
  $('productDialog').close();
  run(async () => {
    const result = await q(db.rpc('adjust_stock_atomic', {p_stock_id:p.id, p_delta:-Number(p.quantity), p_movement_type:'Saída'}));
    toast(p.name + ' marcado como acabou e foi para a lista.');
  });
};

function setBarcode(code) {
  barcode = code || null;
  $('pCode').hidden = !barcode;
  $('pCode').textContent = barcode ? 'Código: ' + barcode : '';
}

let scanStop = null, zxingReader = null;

// Um código EAN/UPC verdadeiro tem 8, 12 ou 13 números e o último é um dígito de controlo.
function validCode(code) {
  if (!/^[0-9]+$/.test(code) || ![8, 12, 13].includes(code.length)) return false;
  const d = code.split('').map(Number), n = d.length;
  if (n === 8) {
    const ean8 = d.slice(0, 7).reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0);
    if ((10 - ean8 % 10) % 10 === d[7]) return true;

    // UPC-E é comprimido: expandir para UPC-A antes de validar o dígito de controlo.
    if (d[0] !== 0 && d[0] !== 1) return false;
    const [a, b, c, e, f, last] = d.slice(1, 7);
    let manufacturer, product;
    if (last <= 2) {
      manufacturer = [a, b, last, 0, 0];
      product = [0, 0, c, e, f];
    } else if (last === 3) {
      manufacturer = [a, b, c, 0, 0];
      product = [0, 0, 0, e, f];
    } else if (last === 4) {
      manufacturer = [a, b, c, e, 0];
      product = [0, 0, 0, 0, f];
    } else {
      manufacturer = [a, b, c, e, f];
      product = [0, 0, 0, 0, last];
    }
    const upcA = [d[0], ...manufacturer, ...product];
    const sum = upcA.reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0);
    return (10 - sum % 10) % 10 === d[7];
  }
  const sum = d.slice(0, n - 1).reduce((s, x, i) =>
    s + x * (n === 12 ? (i % 2 === 0 ? 3 : 1) : (i % 2 === 0 ? 1 : 3)), 0);
  return (10 - sum % 10) % 10 === d[n - 1];
}

function stopScan() {
  if (scanStop) scanStop();
  scanStop = null;
  if ($('scanDialog').open) $('scanDialog').close();
}

function loadZXing() {
  if (window.ZXing) return Promise.resolve();
  return loadScript('https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js')
    .then(() => {
      if (!window.ZXing) throw new Error('biblioteca');
    });
}

async function startScan() {
  if ($('scanDialog').open) return;
  if (scanStop) { scanStop(); scanStop = null; }
  $('scanMsg').textContent = 'A abrir a câmara...';
  $('scanDialog').showModal();
  const video = $('scanVideo');
  const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
  const constraints = {video:{facingMode:{ideal:'environment'}, width:{ideal:1280}, height:{ideal:720}}};
  let done = false, last = '', times = 0;
  const found = code => {
    code = String(code || '').trim();
    if (done || !validCode(code)) return;
    times = code === last ? times + 1 : 1;
    last = code;
    if (times < 2) return;
    done = true;
    stopScan();
    handleCode(code);
  };
  const hint = engine => { $('scanMsg').textContent = 'Aponta ao código, a 15-20 cm, com boa luz. (' + engine + ')'; };
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('sem câmara');
    let detector = null, engine = 'leitor do telemóvel', scaled = false;
    if ('BarcodeDetector' in window) {
      try {
        const supported = await BarcodeDetector.getSupportedFormats();
        if (FORMATS.some(f => supported.includes(f))) detector = new BarcodeDetector({formats:FORMATS});
      } catch (e) { detector = null; }
    }
    // iPhone/Safari: leitor rápido em WebAssembly (o ZXing em JavaScript é lento e lê mal).
    if (!detector) {
      try {
        $('scanMsg').textContent = 'A preparar o leitor...';
        const mod = await import('https://cdn.jsdelivr.net/npm/barcode-detector@3.2.3/dist/es/ponyfill.min.js');
        detector = new mod.BarcodeDetector({formats:FORMATS});
        engine = 'leitor rápido'; scaled = true;
      } catch (e) { detector = null; }
    }

    if (detector) {
      if (!$('scanDialog').open) return;
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (!$('scanDialog').open) { stream.getTracks().forEach(t => t.stop()); return; }
      video.srcObject = stream;
      let alive = true, timer;
      scanStop = () => {
        alive = false;
        clearTimeout(timer);
        stream.getTracks().forEach(t => t.stop());
        video.srcObject = null;
      };
      await video.play();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', {willReadFrequently:true});
      const frame = () => {
        const w = video.videoWidth, h = video.videoHeight;
        if (!scaled || !w) return video;
        const k = Math.min(1, 960 / w);
        canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas;
      };
      let errors = 0, frames = 0;
      const started = Date.now();
      const loop = async () => {
        if (!alive) return;
        try {
          const results = await detector.detect(frame());
          frames++;
          if (!done && frames % 10 === 0) {
            const slow = Date.now() - started > 12000;
            $('scanMsg').textContent = (slow ? 'Ainda a procurar. Aproxima ou afasta um pouco, ou toca em "Tirar foto ao código". ' : 'Aponta ao código, a 15-20 cm, com boa luz. ') + '(' + engine + ', ' + frames + ' imagens)';
          }
          errors = 0;
          if (results && results.length) found(results[0].rawValue);
        } catch (e) {
          if (++errors === 8) $('scanMsg').textContent = 'O leitor não está a funcionar neste telemóvel. Escreve o número do código abaixo.';
        }
        if (alive) timer = setTimeout(loop, 150);
      };
      hint(engine);
      loop();
      return;
    }

    // Em equipamentos sem BarcodeDetector (incluindo versões do Safari),
    // usa diretamente ZXing em vez de depender de um leitor intermédio.
    $('scanMsg').textContent = 'A preparar o leitor...';
    await loadZXing();
    if (!$('scanDialog').open) return;
    const hints = new Map();
    hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [
      ZXing.BarcodeFormat.EAN_13,
      ZXing.BarcodeFormat.EAN_8,
      ZXing.BarcodeFormat.UPC_A,
      ZXing.BarcodeFormat.UPC_E
    ]);
    zxingReader = new ZXing.BrowserMultiFormatReader(hints, 100);
    scanStop = () => {
      if (zxingReader) zxingReader.reset();
      zxingReader = null;
      if (video.srcObject && video.srcObject.getTracks) {
        video.srcObject.getTracks().forEach(t => t.stop());
        video.srcObject = null;
      }
    };
    if (!$('scanDialog').open) { scanStop(); scanStop = null; return; }
    await zxingReader.decodeFromConstraints(constraints, video, result => {
      if (result) found(result.getText());
    });
    if (!$('scanDialog').open) { scanStop(); scanStop = null; return; }
    hint('leitor alternativo');
  } catch (e) {
    if (scanStop) { scanStop(); scanStop = null; }
    if (video.srcObject && video.srcObject.getTracks) {
      video.srcObject.getTracks().forEach(t => t.stop());
      video.srcObject = null;
    }
    if (zxingReader) { zxingReader.reset(); zxingReader = null; }
    $('scanMsg').textContent = 'Não consegui abrir o leitor (' + (e && e.name ? e.name : 'erro') + '). Permite o acesso à câmara e tenta novamente. Também podes escrever o código.';
  }
}

function upceToUpca(code) {
  if (!/^[01][0-9]{7}$/.test(code)) return null;
  const d = code.split('').map(Number);
  const [ns, a, b, c, e, f, last, check] = d;
  let manufacturer, product;
  if (last <= 2) {
    manufacturer = [a, b, last, 0, 0];
    product = [0, 0, c, e, f];
  } else if (last === 3) {
    manufacturer = [a, b, c, 0, 0];
    product = [0, 0, 0, e, f];
  } else if (last === 4) {
    manufacturer = [a, b, c, e, 0];
    product = [0, 0, 0, 0, f];
  } else {
    manufacturer = [a, b, c, e, f];
    product = [0, 0, 0, 0, last];
  }
  return [ns, ...manufacturer, ...product, check].join('');
}

// Consulta direta (do telemóvel) à base Open Food Facts e Open Products Facts. Plano B do serviço do servidor.
async function lookupDirect(candidates) {
  const hosts = ['world.openfoodfacts.org', 'world.openproductsfacts.org'];
  for (const candidate of candidates) {
    for (const host of hosts) {
      const url = 'https://' + host + '/api/v2/product/' + encodeURIComponent(candidate) + '.json?fields=code,product_name,product_name_pt,product_name_en,brands,generic_name,generic_name_pt,quantity';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(url, {signal:controller.signal});
        if (!response.ok) continue;
        const data = await response.json();
        const p = data && data.status === 1 && data.product;
        if (!p) continue;
        const name = String(p.product_name_pt || p.product_name || p.product_name_en || p.generic_name_pt || p.generic_name || '').trim();
        if (name || p.brands || p.quantity) return {product:{...p, brands:p.brands || '', quantity:p.quantity || ''}, name, code:candidate};
      } catch (e) { /* tenta a seguinte */ }
      finally { clearTimeout(timer); }
    }
  }
  return null;
}

async function lookupBarcodeProduct(code) {
  const candidates = [code];
  if (code.length === 8) {
    const expanded = upceToUpca(code);
    if (expanded && expanded !== code) candidates.push(expanded);
  }
  try {
    const {data:{session}} = await db.auth.getSession();
    if (session?.access_token) {
      for (const candidate of candidates) {
        const response = await fetch(SUPABASE_URL + '/functions/v1/mercearia-produtos', {
          method:'POST',
          headers:{'Content-Type':'application/json','apikey':SUPABASE_KEY,'Authorization':'Bearer ' + session.access_token},
          body:JSON.stringify({code:candidate})
        });
        if (!response.ok) break;
        const data = await response.json();
        if (data.found && data.product) {
          const p = data.product;
          const name = String(p.name || '').trim();
          if (name) return {product:{...p,brands:p.brands || '',quantity:p.quantity || '',image_url:p.image_url || ''}, name, code:String(p.code || candidate)};
        }
      }
    }
  } catch (e) { /* segue para o plano B */ }
  return lookupDirect(candidates);
}

async function handleCode(code) {
  code = String(code).trim();
  const known = stock.find(p => p.barcode === code);
  if (known && !editing) {
    $('productDialog').close();
    step(known, 1);
    return;
  }
  setBarcode(code);
  const currentName = $('pName').value.trim();
  toast('A procurar o produto...');
  try {
    const result = await lookupBarcodeProduct(code);
    if (result && result.name) {
      if (!currentName) {
        const brand = result.product.brands ? ' (' + result.product.brands.split(',')[0].trim() + ')' : '';
        $('pName').value = result.name + brand;
      }
      $('pMore').open = true;
      toast(currentName ? 'Produto encontrado. Mantive o nome que já tinhas escrito.' : 'Produto identificado. Confirma os dados.');
    } else if (result) {
      toast('Código encontrado, mas sem nome na base de dados. Escreve o nome; o código fica guardado.');
    } else {
      toast('Este produto não está na base pública (acontece com marcas brancas). Escreve o nome uma vez; da próxima vez a app reconhece-o pelo código.');
    }
  } catch (e) {
    toast('Não foi possível consultar a base de produtos. O código ficou guardado; tenta novamente ou escreve o nome.');
  }
}

$('expiryQuick').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = new Date();
  if (b.dataset.clear) { $('pExpiry').value = ''; return; }
  if (b.dataset.days) d.setDate(d.getDate() + Number(b.dataset.days));
  else { const day = d.getDate(); d.setMonth(d.getMonth() + Number(b.dataset.months)); if (d.getDate() !== day) d.setDate(0); }
  $('pExpiry').value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

$('scanBtn').onclick = startScan;

// Plano B: uma foto parada costuma ler melhor do que o vídeo (foco automático do iPhone).
async function photoDetector() {
  const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
  if ('BarcodeDetector' in window) {
    try { const sup = await BarcodeDetector.getSupportedFormats(); if (FORMATS.some(f => sup.includes(f))) return new BarcodeDetector({formats:FORMATS}); } catch (e) {}
  }
  const mod = await import('https://cdn.jsdelivr.net/npm/barcode-detector@3.2.3/dist/es/ponyfill.min.js');
  return new mod.BarcodeDetector({formats:FORMATS});
}
$('scanPhoto').onclick = () => $('scanPhotoFile').click();
$('scanPhotoFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('scanMsg').textContent = 'A ler a foto...';
  try {
    const detector = await photoDetector();
    const img = await createImageBitmap(file);
    const tries = [1, 0.6, 0.35];
    for (const k of tries) {
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const found = (await detector.detect(c)).map(r => String(r.rawValue || '').trim()).find(validCode);
      if (found) { stopScan(); handleCode(found); return; }
    }
    $('scanMsg').textContent = 'Não consegui ler o código nesta foto. Tenta outra vez, mais perto e com boa luz, ou escreve o número.';
  } catch (err) {
    $('scanMsg').textContent = 'Não consegui ler a foto (' + (err && err.message ? err.message : 'erro') + '). Escreve o número do código.';
  }
};
$('scanClose').onclick = stopScan;
$('scanDialog').addEventListener('cancel', () => { if (scanStop) scanStop(); scanStop = null; });
$('codeForm').onsubmit = e => {
  e.preventDefault();
  const code = $('codeInput').value.trim();
  if (!validCode(code)) return toast('O código não é válido. Confirma os números e tenta novamente.');
  $('codeInput').value = '';
  stopScan();
  handleCode(code);
};

document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => show(b.dataset.go));
document.querySelectorAll('.close').forEach(b => { if (b.closest('dialog') && b.id !== 'scanClose') b.onclick = () => b.closest('dialog').close(); });
$('search').oninput = renderStock;
$('quickAdd').onclick = () => openProduct();
$('fab').onclick = () => {
  if (screen !== 'despesas') return openProduct();
  $('expenseForm').reset();
  $('eDate').value = todayISO();
  $('expenseDialog').showModal();
};
$('productForm').onsubmit = e => { e.preventDefault(); run(saveProduct); };
$('pDelete').onclick = () => {
  if (!editing || !confirm('Apagar "' + editing.name + '" da despensa?')) return;
  const id = editing.id;
  $('productDialog').close();
  run(() => q(db.from('stock_items').delete().eq('id', id)));
};
$('expenseForm').onsubmit = e => {
  e.preventDefault();
  run(async () => {
    await q(db.from('expenses').insert({description:$('eDesc').value.trim(), amount:Number($('eAmount').value), category:$('eCat').value, purchase_date:$('eDate').value}));
    $('expenseDialog').close();
    toast('Despesa registada.');
  });
};
$('shopForm').onsubmit = e => {
  e.preventDefault();
  const name = $('shopName').value.trim();
  if (!name) return;
  run(async () => {
    await q(db.from('shopping_items').insert({name, quantity:1}));
    $('shopName').value = '';
  });
};
$('clearDone').onclick = () => {
  const done = shoppingEntries().filter(e => e.done);
  if (!done.length || !confirm('Tirar da lista os ' + done.length + ' produtos marcados, sem os guardar na despensa?')) return;
  done.forEach(e => { if (e.stockId) ticked.delete(e.stockId); });
  const ids = done.filter(e => !e.stockId).map(e => e.id);
  if (!ids.length) return render();
  run(() => q(db.from('shopping_items').delete().in('id', ids)));
};
$('stockUp').onclick = () => { $('buyTotal').value = ''; $('buyDialog').showModal(); };
$('buyForm').onsubmit = e => { e.preventDefault(); const t = Number($('buyTotal').value || 0); $('buyDialog').close(); run(() => stockUp(t)); };
$('buySkip').onclick = () => { $('buyDialog').close(); run(() => stockUp(0)); };

let realtime = null;
function listen() {
  if (realtime) return;
  let timer;
  realtime = db.channel('mercearia').on('postgres_changes', {event:'*', schema:'public'}, () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!busy) run(async () => {}); }, 400);
  }).subscribe();
}


// ---------- Fatura: ler por foto (leitor de texto gratuito, a correr no telemóvel) ----------
let billRows = [];

// Partilha o carregamento de cada biblioteca: evita pedidos duplicados quando
// duas operações começam antes de o primeiro script terminar de carregar.
const scriptLoads = new Map();
function loadScript(src) {
  if (scriptLoads.has(src)) return scriptLoads.get(src);
  const loading = new Promise((ok, fail) => {
    const script = el('script', {
      src,
      onload:ok,
      onerror:() => {
        scriptLoads.delete(src);
        fail(new Error('Não consegui carregar uma biblioteca necessária.'));
      }
    });
    script.async = true;
    document.head.append(script);
  });
  scriptLoads.set(src, loading);
  return loading;
}

// Prepara a foto: tamanho certo, tons de cinzento e mais contraste (ajuda muito em papel térmico).
async function prepareBill(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('Não consegui abrir a imagem.')); i.src = url; });
    const k = Math.min(1800 / img.naturalWidth, 3);
    const canvas = el('canvas', {width:Math.round(img.naturalWidth * k), height:Math.round(img.naturalHeight * k)});
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height), px = data.data;
    const hist = new Array(256).fill(0);
    for (let i = 0; i < px.length; i += 4) { const g = Math.round(px[i] * .299 + px[i + 1] * .587 + px[i + 2] * .114); px[i] = g; hist[g]++; }
    const total = px.length / 4;
    let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > total * .02) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > total * .02) { hi = v; break; } }
    const range = Math.max(40, hi - lo);
    for (let i = 0; i < px.length; i += 4) { const g = Math.max(0, Math.min(255, (px[i] - lo) * 255 / range)); px[i] = px[i + 1] = px[i + 2] = g; }
    ctx.putImageData(data, 0, 0);
    return canvas;
  } finally { URL.revokeObjectURL(url); }
}

async function readBill(canvas, progress, signal) {
  const checkCancelled = () => {
    if (signal?.aborted) throw new DOMException('Leitura cancelada.', 'AbortError');
  };
  checkCancelled();
  if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js');
  checkCancelled();
  const logger = m => { if (m.status === 'recognizing text') progress('A ler a fatura... ' + Math.round(m.progress * 100) + '%'); };
  let worker, terminated = false;
  const terminate = async () => {
    if (worker && !terminated) {
      terminated = true;
      await worker.terminate();
    }
  };
  const onAbort = () => { terminate().catch(() => {}); };
  try { worker = await Tesseract.createWorker('por', 1, {logger, langPath:'https://cdn.jsdelivr.net/npm/@tesseract.js-data/por/4.0.0_best_int'}); }
  catch (e) { checkCancelled(); worker = await Tesseract.createWorker('por', 1, {logger}); }
  try {
    signal?.addEventListener('abort', onAbort, {once:true});
    checkCancelled();
    await worker.setParameters({tessedit_pageseg_mode:'6', preserve_interword_spaces:'1'});
    checkCancelled();
    const result = await worker.recognize(canvas);
    checkCancelled();
    return result.data.text;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await terminate();
  }
}

function renderBill() {
  const sum = billRows.filter(r => r.on).reduce((s, r) => s + (r.total || 0), 0);
  const total = Number($('billTotal').value || 0);
  const check = $('billCheck');
  const missing = Math.round((total - sum) * 100) / 100;
  if (total > 0 && Math.abs(missing) > 0.05) {
    check.className = 'empty warn';
    check.textContent = 'Os produtos somam ' + money(sum) + ' e o total é ' + money(total) + '. ' + (missing > 0 ? 'Pode faltar alguma linha.' : 'Pode haver linhas a mais.');
  } else { check.className = 'empty'; check.textContent = total > 0 ? 'A soma bate certo com o total.' : ''; }
}

function drawBillRows() {
  $('billItems').replaceChildren(...billRows.map(r => {
    const row = el('div', {className:'billrow' + (r.on ? '' : ' off')});
    row.append(
      el('input', {type:'checkbox', className:'chk', checked:r.on, ariaLabel:'Incluir ' + r.name, onchange:e => { r.on = e.target.checked; row.classList.toggle('off', !r.on); renderBill(); }}),
      el('div', {className:'nmcol'},
        el('input', {className:'nm', value:r.name, placeholder:'Produto', ariaLabel:'Nome do produto', oninput:e => { r.name = e.target.value; }}),
        el('small', {textContent:r.total ? 'Na fatura: ' + money(r.total) : ''})),
      el('input', {className:'qtyin', type:'number', inputMode:'decimal', min:'0', step:'any', value:r.qty, ariaLabel:'Quantidade', oninput:e => { r.qty = Number(e.target.value); }}));
    return row;
  }));
}

// Melhora nomes curtos de talões sem inventar marca, sabor ou variante.
function normalizeReceiptProductName(value) {
  let name = String(value || '').replace(/[|_~`^]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return '';
  const key = Fatura.norm(name);
  const exact = {
    'lei m gordo':'Leite Meio-Gordo',
    'leite m gordo':'Leite Meio-Gordo',
    'lei meio gordo':'Leite Meio-Gordo',
    'lei magro':'Leite Magro',
    'lei g gordo':'Leite Gordo',
    'lei gordo':'Leite Gordo',
    'iog nat':'Iogurte Natural',
    'iogurte nat':'Iogurte Natural',
    'iog natural':'Iogurte Natural',
    'agua s gas':'Água sem gás',
    'agua c gas':'Água com gás',
    'aze ol':'Azeite',
    'ovos classe m':'Ovos Classe M',
    'ovos classe l':'Ovos Classe L'
  };
  if (exact[key]) return exact[key];
  const replacements = [
    [/\blei\b/gi, 'Leite'],
    [/\biog\b/gi, 'Iogurte'],
    [/\bnat\b/gi, 'Natural'],
    [/\bs\s*gas\b/gi, 'sem gás'],
    [/\bc\s*gas\b/gi, 'com gás'],
    [/\bm\s*gordo\b/gi, 'Meio-Gordo'],
    [/\bmeio\s*gordo\b/gi, 'Meio-Gordo'],
    [/\bmagro\b/gi, 'Magro'],
    [/\bg\s*gordo\b/gi, 'Gordo']
  ];
  for (const [pattern, replacement] of replacements) name = name.replace(pattern, replacement);
  name = name.toLocaleLowerCase('pt-PT').replace(/\s+/g, ' ').replace(/\s+([,.)])/g, '$1').trim();
  name = name.replace(/(^|[\s/-])([\p{L}])/gu, (match, sep, letter) => sep + letter.toLocaleUpperCase('pt-PT'));
  return name.replace(/\b(kg|g|ml|l|un|uni)\b$/i, unit => unit.toLocaleLowerCase('pt-PT'));
}

let billOcrController = null;
async function processBill(file) {
  billOcrController?.abort();
  billOcrController = null;
  billSaveKey = null;
  billMeta = {supplier:'', date:''};
  billRows = [];
  $('billItems').replaceChildren();
  $('billTotal').value = '';
  $('billCheck').textContent = '';
  $('billSave').disabled = true;
  const status = $('billStatus');
  status.textContent = 'A preparar a imagem...';
  $('billDialog').showModal();

  const timeout = (promise, ms, message, onTimeout) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { onTimeout?.(); } catch {}
      reject(new Error(message));
    }, ms);
    Promise.resolve(promise).then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); }
    );
  });

  try {
    let mindeeResult = null;
    status.textContent = 'A contactar o serviço de leitura...';
    try {
      // O limite inclui também a obtenção da sessão: não deixar a interface presa antes do pedido.
      mindeeResult = await timeout((async () => {
        const authResult = await db.auth.getSession();
        const session = authResult?.data?.session;
        if (!session?.access_token) return null;
        const controller = new AbortController();
        const abortTimer = setTimeout(() => controller.abort(), 16000);
        try {
          const response = await fetch(SUPABASE_URL + '/functions/v1/mercearia-fatura', {
            method:'POST',
            headers:{
              'Content-Type':file.type || 'image/jpeg',
              'apikey':SUPABASE_KEY,
              'Authorization':'Bearer ' + session.access_token
            },
            body:file,
            signal:controller.signal
          });
          if (!response.ok) return null;
          return await response.json();
        } finally {
          clearTimeout(abortTimer);
        }
      })(), 18000, 'O serviço remoto demorou demasiado tempo.');
    } catch (remoteError) {
      mindeeResult = null;
    }

    if (mindeeResult?.items?.length) {
      billMeta = {supplier:String(mindeeResult.supplier || '').trim(), date:/^\d{4}-\d{2}-\d{2}$/.test(String(mindeeResult.date || '')) ? String(mindeeResult.date) : ''};
      billRows = mindeeResult.items.map(it => {
        const raw = String(it.name || '').trim();
        const key = Fatura.norm(raw);
        const normalized = normalizeReceiptProductName(raw);
        return {on:true,raw,auto:normalized,name:aliases[key] || normalized,qty:it.qty || 1,unit:it.unit || 0,total:it.total || 0};
      });
      if (mindeeResult.total > 0) $('billTotal').value = Number(mindeeResult.total).toFixed(2);
      status.textContent = 'A leitura inteligente identificou ' + billRows.length + (billRows.length === 1 ? ' produto' : ' produtos') + '. Confirma os dados antes de guardar.';
    } else {
      status.textContent = 'A iniciar o leitor alternativo...';
      const canvas = await prepareBill(file);
      status.textContent = 'A ler a fatura. A primeira leitura pode demorar um pouco...';
      billOcrController?.abort();
      billOcrController = new AbortController();
      const text = await timeout(
        readBill(canvas, m => { status.textContent = m; }, billOcrController.signal),
        60000,
        'O leitor demorou demasiado tempo a responder.',
        () => billOcrController?.abort()
      );
      billOcrController = null;
      const result = Fatura.parse(text);
      billRows = result.items.map(it => {
        const key = Fatura.norm(it.raw);
        const normalized = normalizeReceiptProductName(it.raw || it.name);
        return {on:true,raw:it.raw,auto:normalized,name:aliases[key] || normalized,qty:it.qty,unit:it.unit,total:it.total};
      });
      if (result.total) $('billTotal').value = result.total.toFixed(2);
      status.textContent = billRows.length
        ? 'Li ' + billRows.length + (billRows.length === 1 ? ' produto' : ' produtos') + '. Confirma os nomes e as quantidades, e desmarca o que não queres.'
        : 'A imagem foi processada, mas não encontrei linhas de produtos. Podes juntar as linhas manualmente.';
    }
    clearAppAlert('invoice');
  } catch (e) {
    const detail=e?.message || 'erro desconhecido';
    status.textContent = 'A leitura automática não terminou: ' + detail + ' Podes juntar as linhas manualmente.';
    reportAppAlert('invoice','A leitura da fatura teve um problema',detail+' Podes tentar novamente ou adicionar as linhas manualmente.');
  } finally {
    billOcrController = null;
    $('billSave').disabled = false;
    drawBillRows();
    renderBill();
  }
}

async function saveBill() {
  const merged = new Map();
  const aliasesToSave = [];
  for (const r of billRows) {
    const name = String(r.name || '').trim();
    if (!r.on || !name || !(Number(r.qty) > 0)) continue;
    if (r.raw && Fatura.norm(name) !== Fatura.norm(r.auto)) {
      aliasesToSave.push({original:Fatura.norm(r.raw), nome:name});
    }
    const key = Fatura.norm(name), cur = merged.get(key);
    if (cur) cur.qty = round(cur.qty + Number(r.qty));
    else merged.set(key, {name, qty:round(r.qty), unit:Number(r.unit) || 0});
  }

  if (!merged.size && !(Number($('billTotal').value || 0) > 0)) {
    toast('Não há produtos nem valor para guardar.');
    return;
  }

  if (!billSaveKey) billSaveKey = crypto.randomUUID();
  $('billSave').disabled = true;
  try {
    const result = await q(db.rpc('save_invoice_atomic', {
      p_idempotency_key:billSaveKey,
      p_items:[...merged.values()].map(it => ({name:it.name, qty:it.qty, unit:it.unit})),
      p_total:Number($('billTotal').value || 0),
      p_supplier:billMeta.supplier || null,
      p_invoice_date:billMeta.date || null,
      p_aliases:aliasesToSave
    }));
    $('billDialog').close();
    billSaveKey = null;
    toast(result?.duplicate
      ? 'Esta fatura já tinha sido guardada. Não foram criados registos duplicados.'
      : merged.size + (merged.size === 1 ? ' produto guardado' : ' produtos guardados') + (Number($('billTotal').value || 0) > 0 ? ' e despesa registada.' : '.'));
  } finally {
    $('billSave').disabled = false;
  }
}

$('billBtn').onclick = () => { $('billFile').value = ''; $('billFile').click(); };
$('homeScanBtn').onclick = () => { openProduct(); startScan(); };
$('billFile').onchange = e => { const f = e.target.files[0]; if (f) processBill(f); };
$('billClose').onclick = () => { billOcrController?.abort(); billOcrController = null; $('billDialog').close(); };
$('billAdd').onclick = () => { billRows.push({on:true, raw:'', auto:'', name:'', qty:1, unit:0, total:0}); drawBillRows(); renderBill(); };
$('billTotal').oninput = renderBill;
$('billForm').onsubmit = e => { e.preventDefault(); run(saveBill); };

async function enter(session) {
  $('login').hidden = !!session;
  $('app').hidden = !session;
  document.body.classList.toggle('auth', !session);
  if (!session) return;
  const member = await db.from('membros_familia').select('user_id');
  // Se a tabela ainda não existir, a segurança nova ainda não foi ativada.
  if (!member.error && !member.data.length) {
    $('loginError').textContent = 'Esta conta ainda não foi adicionada à família.';
    await db.auth.signOut();
    return enter(null);
  }
  show('inicio');
  listen();
  run(async () => {});
}

$('loginForm').onsubmit = async e => {
  e.preventDefault();
  $('loginError').textContent = '';
  const {data, error} = await db.auth.signInWithPassword({email:$('email').value.trim(), password:$('password').value});
  if (error) $('loginError').textContent = 'Email ou palavra-passe incorretos, ou sem ligação.';
  else { document.activeElement?.blur(); enter(data.session); }
};

$('alertHistoryBtn').onclick = async () => {
  $('accountDialog').close();
  $('alertHistoryDialog').showModal();
  await loadAlertHistory();
};
$('alertHistoryRefresh').onclick = loadAlertHistory;

async function loadAlertHistory() {
  const target = $('alertHistoryList');
  const button = $('alertHistoryRefresh');
  button.disabled = true;
  button.textContent = 'A atualizar…';
  target.replaceChildren(empty('A consultar o histórico…'));
  try {
    const {data,error} = await db.from('operational_alert_events')
      .select('id,alert_key,event_type,title,body,occurred_at,metadata')
      .order('occurred_at',{ascending:false})
      .order('id',{ascending:false})
      .limit(50);
    if(error) throw error;
    if(!data?.length) {
      target.replaceChildren(empty('Ainda não existem alertas registados. Quando uma fonte de preços falhar ou recuperar, o registo aparecerá aqui.'));
      return;
    }
    const labels = {detected:'Detetado',reminder:'Lembrete enviado',resolved:'Resolvido'};
    const rows = data.map(item => {
      const row = el('article',{className:'alert-history-row'});
      const top = el('div',{className:'alert-history-top'});
      const name = item.title || item.alert_key;
      top.append(el('strong',{textContent:name}),el('span',{className:'alert-history-type '+item.event_type,textContent:labels[item.event_type]||'Registo'}));
      const date = new Date(item.occurred_at);
      const when = Number.isNaN(date.getTime()) ? 'Data indisponível' : date.toLocaleString('pt-PT',{dateStyle:'medium',timeStyle:'short'});
      row.append(top,el('p',{textContent:item.body||''}),el('small',{textContent:when}));
      return row;
    });
    target.replaceChildren(...rows);
  } catch(error) {
    target.replaceChildren(empty('Não foi possível carregar o histórico: '+(error.message||'erro de ligação')+'.'));
  } finally {
    button.disabled = false;
    button.textContent = 'Atualizar histórico';
  }
}

$('statusBtn').onclick = async () => {
  $('statusDialog').showModal();
  await runDiagnostics();
};
$('statusRefresh').onclick = runDiagnostics;

function statusRow(title, detail, state='ok', label='OK') {
  const row = el('div', {className:'status-row'});
  const copy = el('div');
  copy.append(el('strong',{textContent:title}),el('small',{textContent:detail}));
  row.append(copy,el('span',{className:'status-pill'+(state==='warn'?' warn':state==='bad'?' bad':''),textContent:label}));
  return row;
}
async function runDiagnostics() {
  const target=$('statusResults');
  const button=$('statusRefresh');
  button.disabled=true;
  button.textContent='A verificar…';
  target.replaceChildren(el('p',{className:'empty',textContent:'A verificar a ligação e os serviços…'}));
  const rows=[];
  try {
    const {data:{user},error}=await db.auth.getUser();
    if(error) throw error;
    if(!user) throw new Error('Sessão não encontrada');
    rows.push(statusRow('Conta e ligação','Sessão autenticada e servidor Supabase acessível.','ok','Ligado'));
    const {data:member,error:memberError}=await db.from('membros_familia').select('user_id').eq('user_id',user.id).maybeSingle();
    if(memberError) rows.push(statusRow('Acesso familiar',memberError.message,'bad','Erro'));
    else if(member) rows.push(statusRow('Acesso familiar','Conta associada à família.','ok','Ativo'));
    else rows.push(statusRow('Acesso familiar','Não foi encontrada associação familiar.','warn','Verificar'));
  } catch(error) {
    rows.push(statusRow('Conta e ligação',error.message||'Não foi possível contactar o servidor.','bad','Falhou'));
  }
  if(lastSuccessfulLoadAt) {
    rows.push(statusRow('Última sincronização',lastSuccessfulLoadAt.toLocaleString('pt-PT'),lastLoadError?'warn':'ok',lastLoadError?'Atenção':'Atualizado'));
  } else {
    rows.push(statusRow('Sincronização',lastLoadError||'Ainda não foi concluída uma leitura nesta sessão.','warn','Sem confirmação'));
  }
  try {
    const checks=await Promise.all([
      db.from('stock_items').select('id',{count:'exact',head:true}),
      db.from('shopping_items').select('id',{count:'exact',head:true}),
      db.from('expenses').select('id',{count:'exact',head:true}),
      db.from('stock_lots').select('id',{count:'exact',head:true})
    ]);
    const failed=checks.find(x=>x.error);
    if(failed) throw failed.error;
    rows.push(statusRow('Dados principais','Despensa, lista, despesas e validades acessíveis.','ok','Acessíveis'));
  } catch(error) {
    rows.push(statusRow('Dados principais',error.message||'Não foi possível ler todas as tabelas.','bad','Erro'));
  }
  try {
    const {data,error}=await db.from('promotions').select('source_updated_at').not('source_updated_at','is',null).order('source_updated_at',{ascending:false}).limit(1);
    if(error) throw error;
    const latest=data?.[0]?.source_updated_at;
    if(!latest) rows.push(statusRow('Catálogo de preços','Ainda não há data de atualização disponível.','warn','Sem data'));
    else {
      const age=(Date.now()-new Date(latest).getTime())/3600000;
      const detail='Última atualização registada: '+new Date(latest).toLocaleString('pt-PT');
      rows.push(statusRow('Catálogo de preços',detail,age>72?'warn':'ok',age>72?'Desatualizado':'Com dados recentes'));
    }
  } catch(error) {
    rows.push(statusRow('Catálogo de preços',error.message||'Não foi possível consultar os preços.','bad','Erro'));
  }
  try {
    if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)) {
      rows.push(statusRow('Notificações','Este navegador não disponibiliza notificações push.','warn','Indisponível'));
    } else {
      const permission=Notification.permission;
      const registration=await navigator.serviceWorker.getRegistration();
      const subscription=registration?await registration.pushManager.getSubscription():null;
      if(subscription&&permission==='granted') rows.push(statusRow('Notificações','Subscrição configurada neste dispositivo. A entrega não é testada aqui.','ok','Configuradas'));
      else if(permission==='denied') rows.push(statusRow('Notificações','Permissão recusada nas definições do dispositivo.','bad','Bloqueadas'));
      else rows.push(statusRow('Notificações','Ainda não estão ativas neste dispositivo.','warn','Inativas'));
    }
  } catch(error) {
    rows.push(statusRow('Notificações',error.message||'Não foi possível verificar o dispositivo.','warn','Verificar'));
  }
  target.replaceChildren(...rows);
  button.disabled=false;
  button.textContent='Verificar novamente';
}

$('accountBtn').onclick = () => $('accountDialog').showModal();
$('logout').onclick = async () => { await db.auth.signOut(); location.reload(); };

// Ao voltar à app, atualizar com o que a família entretanto mudou.
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden) run(async () => {}); });

db.auth.getSession().then(({data}) => enter(data.session));

if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));


// ---------- Avisos de validade (notificações, gratuitas) ----------
const VAPID_PUBLIC = "BNNNnm1_cOgvi74ky_Yg6cDAMBColu3os7n6iEZT3JItxU4hzEG8ifkAcYYCpf3NHhxUAg7DhmxejoUl5WsKXwQ";
const b64ToBytes = b => Uint8Array.from(atob(b.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function pushState() {
  const btn = $('pushBtn');
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  btn.hidden = false;
  btn.querySelector('strong').textContent = sub && Notification.permission === 'granted' ? 'Avisos de validade ativos' : 'Ativar avisos de validade';
  btn.querySelector('small').textContent = sub && Notification.permission === 'granted' ? 'Recebes alertas neste dispositivo' : 'Receber alertas de produtos a expirar';
  btn.dataset.on = sub ? '1' : '';
}

$('pushBtn').onclick = async () => {
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === 'granted') {
      await q(db.from('push_subscriptions').delete().eq('endpoint', sub.endpoint));
      await sub.unsubscribe();
      toast('Avisos desligados.');
    } else {
      if (await Notification.requestPermission() !== 'granted') return toast('Sem permissão. Ativa as notificações da app nas Definições do iPhone.');
      sub = sub || await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:b64ToBytes(VAPID_PUBLIC)});
      const j = sub.toJSON();
      await q(db.from('push_subscriptions').upsert({endpoint:j.endpoint, p256dh:j.keys.p256dh, auth:j.keys.auth}));
      toast('Avisos ativos: recebes um aviso de manhã quando algo estiver a expirar.');
    }
  } catch (e) {
    toast('Não foi possível ativar os avisos. No iPhone, a app tem de estar instalada no ecrã principal.');
  }
  pushState().catch(() => {});
};
if ('serviceWorker' in navigator) window.addEventListener('load', () => setTimeout(() => pushState().catch(() => {}), 1500));


// ---------- Convite de familiares ----------
const FN = SUPABASE_URL + '/functions/v1/convite';
const callInvite = async (body, token) => {
  const r = await fetch(FN, {method:'POST', headers:{'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})}, body:JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.erro || 'Sem ligação.');
  return j;
};

$('invToggle').onclick = () => {
  const on = $('inviteForm').hidden;
  $('inviteForm').hidden = !on;
  $('loginForm').hidden = on;
  $('invToggle').textContent = on ? 'Já tenho conta' : 'Tenho um convite';
};
$('inviteForm').onsubmit = async e => {
  e.preventDefault();
  $('invError').textContent = '';
  try {
    const email = $('invEmail').value.trim(), password = $('invPass').value;
    await callInvite({action:'entrar', code:$('invCode').value, email, password});
    const {data, error} = await db.auth.signInWithPassword({email, password});
    if (error) throw new Error('Conta criada. Volta atrás e entra com o teu email.');
    enter(data.session);
  } catch (err) { $('invError').textContent = err.message; }
};

$('inviteBtn').onclick = async () => { if ($('accountDialog').open) $('accountDialog').close();
  $('invInfo').textContent = 'A criar convite...';
  $('invOut').hidden = true; $('invShare').hidden = true;
  $('inviteDialog').showModal();
  try {
    const {data:{session}} = await db.auth.getSession();
    const {code} = await callInvite({action:'criar'}, session.access_token);
    $('invOut').textContent = code; $('invOut').hidden = false;
    $('invInfo').textContent = 'Dá este código à pessoa. Vale 48 horas e só pode ser usado uma vez. Ela escolhe "Tenho um convite" no ecrã de entrada.';
    const text = 'Convite para a Minha Mercearia. Abre ' + location.origin + ' , toca em "Tenho um convite" e usa o código ' + code + ' (vale 48 horas).';
    $('invShare').hidden = false;
    $('invShare').onclick = () => navigator.share ? navigator.share({text}).catch(() => {}) : navigator.clipboard.writeText(text).then(() => toast('Convite copiado.'));
  } catch (err) { $('invInfo').textContent = 'Não foi possível criar o convite: ' + err.message; }
};


// O botão "+" afasta-se ao descer a página, para não tapar os botões das linhas.
let lastY = 0;
window.addEventListener('scroll', () => {
  const y = window.scrollY;
  if (y > lastY + 4 && y > 120) $('fab').classList.add('away');
  else if (y < lastY - 4) $('fab').classList.remove('away');
  lastY = y;
}, {passive:true});


// ---------- Cópia de segurança: exportar e restaurar sem apagar dados ----------
$('exportBtn').onclick = async () => {
  try {
    const {data:{user},error} = await db.auth.getUser();
    if (error) throw error;
    if (!user) throw new Error('A sessão expirou. Entra novamente.');
    const tables = ['stock_items', 'stock_lots', 'shopping_items', 'expenses', 'stock_movements', 'alias_fatura'];
    const result = {schema_version:'1', exported_by:user.id, guardado_em:new Date().toISOString()};
    for (const t of tables) result[t] = await q(db.from(t).select('*'));
    const text = JSON.stringify(result, null, 2);
    const name = 'minha-mercearia-' + todayISO() + '.json';
    const file = new File([text], name, {type:'application/json'});
    if (navigator.canShare && navigator.canShare({files:[file]})) {
      try { await navigator.share({files:[file], title:'Cópia de segurança da Minha Mercearia'}); toast('Cópia de segurança pronta.'); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(file);
    const a = el('a', {href:url, download:name});
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast('Cópia de segurança descarregada.');
  } catch (e) { toast('Não foi possível exportar: ' + e.message); }
};

$('restoreBtn').onclick = () => $('restoreFile').click();
$('restoreFile').onchange = async event => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 15 * 1024 * 1024) throw new Error('O ficheiro excede o limite de 15 MB.');
    const backup = JSON.parse(await file.text());
    const tables = ['stock_items','stock_lots','shopping_items','expenses','stock_movements','alias_fatura'];
    if (!backup || backup.schema_version !== '1' || tables.some(t => !Array.isArray(backup[t]))) {
      throw new Error('Este ficheiro não é uma cópia válida da Minha Mercearia.');
    }
    const total = tables.reduce((sum,t) => sum + backup[t].length, 0);
    if (!total) throw new Error('A cópia não contém dados para recuperar.');
    const accepted = window.confirm(
      'Encontrados ' + total + ' registos em ' + file.name + '.\n\n' +
      'A recuperação vai JUNTAR os dados em falta. Não apaga nem substitui os dados atuais. ' +
      'Os registos que já existirem serão ignorados para evitar duplicados.\n\n' +
      'Queres continuar?'
    );
    if (!accepted) return;
    const result = await q(db.rpc('restore_merceria_backup', {p_backup:backup}));
    await load();
    const labels = [
      ['stock_items','produtos'],['stock_lots','lotes'],['shopping_items','artigos da lista'],
      ['expenses','despesas'],['stock_movements','movimentos'],['alias_fatura','designações aprendidas']
    ];
    const summary = labels.filter(([key]) => Number(result?.[key]) > 0)
      .map(([key,label]) => result[key] + ' ' + label).join(', ');
    toast('Recuperação concluída: ' + (summary || 'não havia dados novos para juntar') + '.');
  } catch (e) {
    toast('Não foi possível restaurar a cópia: ' + e.message);
  }
};
