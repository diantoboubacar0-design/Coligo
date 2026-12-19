import { supabase } from './supabase-client.js';
(() => {
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = n => new Intl.NumberFormat('fr-FR').format(Number(n || 0)) + ' FCFA';
  function restaurantAcceptsOrdersNow(est){
    if(!est || est.is_available===false) return false;
    if(!est.hours_enabled) return true;
    try{
      const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Ouagadougou',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
      const get=t=>parts.find(p=>p.type===t)?.value;
      const day=({Mon:'mon',Tue:'tue',Wed:'wed',Thu:'thu',Fri:'fri',Sat:'sat',Sun:'sun'})[get('weekday')];
      const minutes=Number(get('hour'))*60+Number(get('minute'));
      return (est.opening_hours?.[day]||[]).some(slot=>{
        const toMinutes=v=>Number(String(v||'').slice(0,2))*60+Number(String(v||'').slice(3,5));
        return minutes>=toMinutes(slot.open)&&minutes<toMinutes(slot.close);
      });
    }catch{return false;}
  }
  function restaurantHoursToday(est){
    if(!est?.hours_enabled) return 'Horaires non définis · disponibilité manuelle';
    try{
      const dayCode=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Ouagadougou',weekday:'short'}).format(new Date());
      const day=({Mon:'mon',Tue:'tue',Wed:'wed',Thu:'thu',Fri:'fri',Sat:'sat',Sun:'sun'})[dayCode];
      const slots=est.opening_hours?.[day]||[];
      return slots.length?'Aujourd’hui : '+slots.map(slot=>String(slot.open||'').slice(0,5)+' – '+String(slot.close||'').slice(0,5)).join(' / '):'Fermé aujourd’hui';
    }catch{return 'Horaires indisponibles';}
  }
  let product = null, shop = null, busy = false, activeCartId = null;
  function modal() {
    let el=document.getElementById('coligo-product-page')||document.getElementById('coligo-product-detail');
    if(el)return el;
    el=document.createElement('div');el.id='coligo-product-detail';el.hidden=true;
    el.style.cssText='position:fixed;inset:0;z-index:9999;background:rgba(8,15,30,.72);padding:14px;overflow:auto;align-items:center;justify-content:center';
    el.innerHTML='<section role="dialog" aria-modal="true" style="width:min(760px,100%);margin:18px auto;background:#fff;color:#0b1220;border-radius:20px;overflow:hidden;box-shadow:0 24px 80px rgba(0,0,0,.3)"><header style="display:flex;justify-content:space-between;padding:16px 18px;border-bottom:1px solid #e5e7eb"><strong>Détails du produit</strong><button type="button" data-close style="border:0;background:#f1f5f9;border-radius:10px;padding:8px 12px;font-size:20px">×</button></header><div id="cg-detail-content" style="padding:18px"></div></section>';
    document.body.appendChild(el);
    el.addEventListener('click',e=>{if(e.target===el||e.target.closest('[data-close]'))close();});
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!el.hidden)close();});
    return el;
  }
  function close(){if(document.getElementById('coligo-product-page'))return;const el=document.getElementById('coligo-product-detail');if(el)el.hidden=true;document.body.style.overflow='';}
  function message(text,bad){const el=document.getElementById('cg-order-message');if(el){el.textContent=text;el.style.color=bad?'#b91c1c':'#166534';}}
  async function openProduct(id){
    const pageMode=!!document.getElementById('coligo-product-page');const root=modal(),box=root.querySelector('#cg-detail-content');
    root.hidden=false;if(!pageMode){root.style.display='flex';document.body.style.overflow='hidden';}box.innerHTML='<p style="padding:28px;text-align:center">Chargement du produit…</p>';
    try{
      const a=await supabase.from('products').select('id,establishment_id,name,description,price_xof,wholesale_min_qty,wholesale_price_xof,stock_qty,track_stock,is_active,image_url,image_urls').eq('id',id).eq('is_active',true).maybeSingle();
      if(a.error)throw a.error;if(!a.data)throw new Error('Ce produit n’est plus disponible.');product=a.data;
      const b=await supabase.from('establishments').select('id,name,kind,is_available,hours_enabled,opening_hours,status').eq('id',product.establishment_id).eq('status','approved').maybeSingle();
      if(b.error)throw b.error;if(!b.data)throw new Error('Établissement non disponible.');shop=b.data;
      const imgs=[...new Set([...(Array.isArray(product.image_urls)?product.image_urls:[]),product.image_url].filter(Boolean))].slice(0,5);
      const gallery=imgs.length?'<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin-bottom:16px">'+imgs.map((u,i)=>'<img src="'+esc(u)+'" alt="'+esc(product.name)+' photo '+(i+1)+'" style="width:100%;height:130px;object-fit:cover;border-radius:12px;background:#f1f5f9">').join('')+'</div>':'<div style="height:150px;border-radius:12px;background:#f1f5f9;display:grid;place-items:center;color:#64748b;margin-bottom:16px">Aucune photo disponible</div>';
      const available=shop.kind==='restaurant'?restaurantAcceptsOrdersNow(shop):shop.is_available!==false, sold=product.track_stock&&Number(product.stock_qty||0)<=0;
      const availabilityText=shop.kind==='restaurant'?(available?'Restaurant ouvert aux commandes':'Restaurant fermé aux commandes')+' · '+restaurantHoursToday(shop):(available?'Établissement disponible':'Établissement indisponible');
      box.innerHTML=gallery+
        '<p style="color:#64748b;font-size:13px;margin:0 0 5px">'+(shop.kind==='restaurant'?'Restaurant':'Boutique')+' · '+esc(shop.name)+'</p>'+
        '<h2 style="font-size:24px;margin:0 0 8px">'+esc(product.name)+'</h2><div style="font-size:22px;font-weight:800;color:#ff6b00;margin:8px 0">'+money(product.price_xof)+'</div>'+
        (product.wholesale_min_qty?'<p style="font-size:12px;color:#64748b">Prix de gros dès '+Number(product.wholesale_min_qty)+' unités : '+money(product.wholesale_price_xof)+'</p>':'')+
        '<p style="white-space:pre-wrap;line-height:1.6;color:#475569">'+esc(product.description||'Aucune description fournie.')+'</p>'+
        '<p style="font-size:13px;color:'+(available?'#15803d':'#b91c1c')+'">'+esc(availabilityText)+(product.track_stock?' · Stock : '+Number(product.stock_qty||0):'')+'</p>'+
        '<label style="display:block;font-weight:700;margin:14px 0 6px">Quantité</label><input id="cg-detail-qty" type="number" min="1" max="'+(product.track_stock?Math.max(1,Number(product.stock_qty||0)):9999)+'" value="1" style="width:110px;padding:10px;border:1px solid #cbd5e1;border-radius:10px" '+(!available||sold?'disabled':'')+'>'+
        '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:18px"><button type="button" id="cg-add-cart" style="background:#fff;border:1px solid #ff6b00;color:#c2410c;border-radius:12px;padding:12px 16px;font-weight:700" '+(!available||sold?'disabled':'')+'>Ajouter au panier</button><button type="button" id="cg-go-checkout" style="background:#ff6b00;border:0;color:white;border-radius:12px;padding:12px 18px;font-weight:800" '+(!available||sold?'disabled':'')+'>Payer</button></div>'+
        '<p id="cg-order-message" role="status" style="font-size:13px;margin-top:12px"></p>'+
        '<div id="cg-checkout" hidden style="margin-top:18px;padding:16px;border:1px solid #e2e8f0;border-radius:14px"><h3 style="margin:0 0 12px">Comment souhaitez-vous recevoir votre commande ?</h3>'+
        '<label style="display:flex;gap:10px;align-items:flex-start;padding:12px;border:1px solid #e2e8f0;border-radius:12px;margin:8px 0"><input type="radio" name="cg-fulfillment" value="delivery" checked><span><strong>Avec livraison</strong><small style="display:block;color:#64748b">Après paiement, choisissez votre propre livreur et convenez directement des frais avec lui.</small></span></label>'+
        '<label style="display:flex;gap:10px;align-items:flex-start;padding:12px;border:1px solid #e2e8f0;border-radius:12px;margin:8px 0"><input type="radio" name="cg-fulfillment" value="pickup"><span><strong>Sans livraison – retrait sur place</strong><small style="display:block;color:#64748b">Récupérez la commande auprès de l’établissement, sans frais de livraison.</small></span></label>'+
        '<div id="cg-delivery-fields"><p style="font-size:13px;color:#64748b;line-height:1.6">Vous paierez maintenant uniquement les produits. Après confirmation du paiement, vous pourrez choisir un livreur et convenir directement avec lui des frais de livraison.</p></div>'+
        '<button type="button" id="cg-confirm-order" style="width:100%;margin-top:14px;background:#0b1220;color:#fff;border:0;border-radius:12px;padding:13px;font-weight:800">Continuer vers le paiement</button><p id="cg-checkout-message" role="status" style="font-size:13px;margin-top:10px"></p></div>';
      const qty=()=>Math.max(1,Math.floor(Number(box.querySelector('#cg-detail-qty').value||1)));
      box.querySelector('#cg-add-cart').onclick=()=>addToCart(qty(),false);
      box.querySelector('#cg-go-checkout').onclick=async()=>{if(await addToCart(qty(),true)){box.querySelector('#cg-checkout').hidden=false;box.querySelector('#cg-checkout').scrollIntoView({behavior:'smooth',block:'nearest'});}};
      box.querySelectorAll('input[name="cg-fulfillment"]').forEach(r=>r.addEventListener('change',()=>{box.querySelector('#cg-delivery-fields').hidden=box.querySelector('input[name="cg-fulfillment"]:checked').value!=='delivery';}));
      box.querySelector('#cg-confirm-order').onclick=submitCheckout;
    }catch(e){box.innerHTML='<p style="color:#b91c1c">'+esc(e.message||String(e))+'</p><button type="button" data-close>Fermer</button>';}
  }
  async function addToCart(qty,quiet){
    try{
      if(shop?.kind==='restaurant'&&!restaurantAcceptsOrdersNow(shop)) throw new Error('Ce restaurant est fermé ou indisponible. Vous pourrez commander pendant ses horaires d’ouverture.');
      const {data:{user}}=await supabase.auth.getUser();if(!user)throw new Error('Connectez-vous pour commander.');
      const {data:cartResult,error}=await supabase.rpc('cart_add_item',{p_establishment_id:product.establishment_id,p_product_id:product.id,p_qty:qty});if(error)throw error;activeCartId=cartResult?.cart_id||activeCartId;if(!activeCartId)throw new Error('Identifiant du panier introuvable.');
      message(quiet?'Produit ajouté. Choisissez votre mode de réception.':'Produit ajouté à votre panier.',false);
      const sel=document.getElementById('cart-shop-select');if(sel){sel.value=product.establishment_id;sel.dispatchEvent(new Event('change',{bubbles:true}));}
      document.getElementById('cart-refresh')?.click();return true;
    }catch(e){message(e.message||String(e),true);return false;}
  }
  async function submitCheckout(){
    if(busy)return;const box=document.getElementById('cg-detail-content'),mode=box.querySelector('input[name="cg-fulfillment"]:checked').value;
    const msg=box.querySelector('#cg-checkout-message'),btn=box.querySelector('#cg-confirm-order');
    const set=(s,bad)=>{msg.textContent=s;msg.style.color=bad?'#b91c1c':'#166534';};
    let address='';
    busy=true;btn.disabled=true;btn.textContent='Création de la commande…';
    try{
      if(shop?.kind==='restaurant'&&!restaurantAcceptsOrdersNow(shop)) throw new Error('Ce restaurant est maintenant fermé ou indisponible. La commande ne peut pas être envoyée.');
      const {data:{user},error:ue}=await supabase.auth.getUser();if(ue)throw ue;if(!user)throw new Error('Session expirée. Reconnectez-vous.');
      const cartId=activeCartId;if(!cartId)throw new Error('Panier non identifié. Ajoutez le produit à nouveau.');
      const {data:created,error}=await supabase.rpc('marketplace_create_order_from_cart',{p_cart_id:cartId,p_note:null});if(error)throw error;
      const order=Array.isArray(created)?created[0]:created,orderId=order?.order_id||order?.id;if(!orderId)throw new Error('Référence de commande introuvable.');
      if(mode==='pickup'){
        const {error:pe}=await supabase.rpc('marketplace_set_order_pickup',{p_order_id:orderId});if(pe)throw pe;
        set('Commande créée. Ouverture de la page de paiement SasPay…',false);await payWithSasPay(orderId);
      }else{
        set('Commande créée. Vous allez payer les produits avec SasPay. Vous pourrez chercher un livreur après confirmation du paiement.',false);
        await payWithSasPay(orderId);
      }
      setTimeout(close,2200);
    }catch(e){set(e.message||String(e),true);btn.disabled=false;btn.textContent='Continuer vers le paiement';}
    finally{busy=false;}
  }
  async function payWithSasPay(orderId){
    const {data:prepared,error}=await supabase.rpc('marketplace_prepare_payment',{p_order_id:orderId,p_delivery_fee_xof:0});if(error)throw error;
    const row=Array.isArray(prepared)?prepared[0]:prepared;if(!row?.reference)throw new Error('Référence SasPay introuvable.');
    const {data:{session}}=await supabase.auth.getSession();
    const {data:ord,error:oe}=await supabase.from('orders').select('reference,product_total_xof,delivery_fee_xof,establishments(name,kind)').eq('id',orderId).maybeSingle();if(oe)throw oe;if(!ord)throw new Error('Commande introuvable.');
    const amount=Number(ord.product_total_xof||0)+Number(ord.delivery_fee_xof||0);
    const response=await fetch((window.COLIGO_CONFIG?.SUPABASE_URL||'')+'/functions/v1/saspay-init',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+(session?.access_token||window.COLIGO_CONFIG?.SUPABASE_ANON_KEY||'')},body:JSON.stringify({reference:row.reference,amount,description:'Commande ColiGo '+(ord.reference||''),order_type:'marketplace',merchant_space:ord.establishments?.name||'',order_id:orderId,product_amount_xof:Number(ord.product_total_xof||0),delivery_fee_xof:0})});
    const payload=await response.json().catch(()=>({}));if(!response.ok||!payload?.success)throw new Error(payload?.error||'Initialisation SasPay impossible.');
    if(payload.data?.checkout_url)window.location.assign(payload.data.checkout_url);else throw new Error('Lien de paiement SasPay indisponible.');
  }
  document.addEventListener('click',e=>{const b=e.target.closest('[data-add],[data-search-add]');if(!b)return;e.preventDefault();e.stopImmediatePropagation();openProduct(b.getAttribute('data-add')||b.getAttribute('data-search-add'));},true);
  const id=new URLSearchParams(location.search).get('product');
  if(id&&(document.documentElement.getAttribute('data-client-page')==='acheter'||document.body.dataset.productPage==='true'))window.addEventListener('DOMContentLoaded',()=>openProduct(id));
})();