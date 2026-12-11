import { supabase } from './supabase-client.js';
(async ()=>{
  const { data: { user } } = await supabase.auth.getUser();
  const a=document.getElementById('nav-account');
  const s=document.getElementById('nav-signup');
  if(!a) return;
  if(user){ a.textContent='Mon compte'; a.href='./compte/'; if(s){ s.textContent='Déconnexion'; s.href='#'; s.addEventListener('click', async (e)=>{e.preventDefault(); await supabase.auth.signOut(); location.reload();}); } }
})();
