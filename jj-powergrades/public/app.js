const symbols={cad:'CA$',usd:'US$',aud:'A$',gbp:'£',eur:'€'};
const currency=document.getElementById('currency');
const range=document.getElementById('compareRange');
const before=document.getElementById('compareBefore');
const divider=document.getElementById('compareDivider');
function setCompare(v){before.style.width=`${v}%`;divider.style.left=`${v}%`;}
range.addEventListener('input',e=>setCompare(e.target.value));setCompare(50);
document.getElementById('year').textContent=new Date().getFullYear();
function money(minor,c){return `${symbols[c]}${(minor/100).toFixed(2)}`;}
function toast(msg){const t=document.createElement('div');t.className='toast';t.textContent=msg;document.body.append(t);setTimeout(()=>t.remove(),3500);}
async function loadStore(){
  try{
    const [pr,profileRes]=await Promise.all([fetch('/api/products'),fetch('/api/profile')]);
    const products=await pr.json();const profile=await profileRes.json();
    document.getElementById('profileName').innerHTML=`A little about <em>${escapeHtml(profile.name||'JJ')}.</em>`;
    document.getElementById('profileBio').textContent=profile.bio||'';
    if(profile.photo)document.getElementById('profileImage').innerHTML=`<img src="${escapeAttr(profile.photo)}" alt="${escapeAttr(profile.name||'Creator profile')}">`;
    if(profile.beforeImage){const el=document.getElementById('beforeVisual');el.style.backgroundImage=`url("${escapeAttr(profile.beforeImage)}")`;el.classList.add('has-image');}
    if(profile.afterImage){const el=document.getElementById('afterVisual');el.style.backgroundImage=`url("${escapeAttr(profile.afterImage)}")`;el.classList.add('has-image');}
    renderProducts(products);
  }catch(e){console.error(e);}
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function escapeAttr(s){return escapeHtml(s);}
function renderProducts(products){
  const grid=document.getElementById('productGrid');
  if(!products.length){grid.innerHTML='<div class="empty-shop"><span>✳</span><h3>The collection is being prepared.</h3><p>New PowerGrades will appear here soon.</p></div>';return;}
  const c=currency.value;
  grid.innerHTML=products.map(p=>`<article class="product-card"><div class="product-preview">${p.preview?`<img src="${escapeAttr(p.preview)}" alt="${escapeAttr(p.name)} preview">`:''}<span>${escapeHtml(p.type||'DIGITAL DOWNLOAD')}</span></div><div class="product-info"><h3>${escapeHtml(p.name)}</h3><p>${escapeHtml(p.description||'A cinematic colour tool for DaVinci Resolve.')}</p><div class="product-buy"><span class="product-price">${p.prices?.[c]?money(p.prices[c],c):'Price unavailable'}</span><button class="buy-button" data-buy="${escapeAttr(p.id)}">BUY NOW ↗</button></div></div></article>`).join('');
  grid.querySelectorAll('[data-buy]').forEach(btn=>btn.addEventListener('click',()=>checkout(btn.dataset.buy,btn)));
}
async function checkout(productId,btn){try{if(btn){btn.disabled=true;btn.textContent='PLEASE WAIT…';}const r=await fetch('/api/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({productId,currency:currency.value})});const data=await r.json();if(!r.ok)throw new Error(data.error||'Checkout unavailable');location.href=data.url;}catch(e){toast(e.message);if(btn){btn.disabled=false;btn.textContent='BUY NOW ↗';}}}
currency.addEventListener('change',loadStore);
loadStore();
