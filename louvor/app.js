{
/* ================= dados ================= */
const sb=supabase.createClient('https://urrgsscfggxvchfcshdp.supabase.co','sb_publishable_H_Q7qr6_riiK4sXmiC8bqQ_0-Gu_MlB');
const TB={musicas:'louvor_musicas',membros:'louvor_membros',eventos:'louvor_eventos'};
const S={musicas:[],membros:[],eventos:[]};
let loaded=false;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ls={get(k,d){try{const v=localStorage.getItem(k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};
const FUNCOES=['Ministro','Vocal','Violão','Guitarra','Teclado','Baixo','Bateria','Som/Mídia'];
const TIPOS={culto:'Culto',ensaio:'Ensaio',saida:'Saída'};

Object.assign(S,ls.get('louvorCache',{}));
async function loadAll(){
  const r=await Promise.all([
    sb.from(TB.musicas).select('*').order('titulo'),
    sb.from(TB.membros).select('*').order('nome'),
    sb.from(TB.eventos).select('*').order('data').order('hora')]);
  if(r.some(x=>x.error)){$('net').classList.add('on');return;}
  $('net').classList.remove('on');
  S.musicas=r[0].data;S.membros=r[1].data;S.eventos=r[2].data;loaded=true;
  ls.set('louvorCache',S);
  if(editing())return;
  if(refreshFn)refreshFn();else route();
}
let refreshFn=null;
setInterval(()=>{if(document.visibilityState==='visible'&&refreshFn)loadAll();},20000);
let rt;
sb.channel('louvor').on('postgres_changes',{event:'*',schema:'public'},p=>{if(Object.values(TB).includes(p.table)){clearTimeout(rt);rt=setTimeout(loadAll,400);}}).subscribe();
addEventListener('focus',()=>loadAll());
async function save(kind,obj,id){
  const q=id?sb.from(TB[kind]).update(obj).eq('id',id):sb.from(TB[kind]).insert(obj);
  const {data,error}=await q.select().single();
  if(error){toast('Não foi salvo. Confira a internet.',1);return null;}
  const arr=S[kind],i=arr.findIndex(x=>x.id===data.id);
  if(i>=0)arr[i]=data;else arr.push(data);
  ls.set('louvorCache',S);return data;
}
async function del(kind,id){
  const {error}=await sb.from(TB[kind]).delete().eq('id',id);
  if(error){toast('Não foi apagado. Confira a internet.',1);return false;}
  S[kind]=S[kind].filter(x=>x.id!==id);ls.set('louvorCache',S);return true;
}
let tt;function toast(m,err){const t=$('toast');t.textContent=m;t.style.background=err?'#d92e2ef0':'';t.classList.add('on');clearTimeout(tt);tt=setTimeout(()=>t.classList.remove('on'),2600);}
const byId=(k,id)=>S[k].find(x=>x.id===id);

/* ================= datas ================= */
const pad=n=>String(n).padStart(2,'0');
const todayStr=()=>{const d=new Date();return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`};
const pDate=s=>{const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d)};
const DOW=['dom','seg','ter','qua','qui','sex','sáb'],MES=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
const DOWL=['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'];
const fDate=s=>{const d=pDate(s);return `${DOWL[d.getDay()]}, ${d.getDate()} de ${MES[d.getMonth()]}`};
const fHora=h=>h?h.slice(0,5):'';

/* ================= teoria musical ================= */
const SH=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'],FL=['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
const NI={C:0,'B#':0,'C#':1,Db:1,D:2,'D#':3,Eb:3,E:4,Fb:4,'E#':5,F:5,'F#':6,Gb:6,G:7,'G#':8,Ab:8,A:9,'A#':10,Bb:10,B:11,Cb:11};
const parseKey=k=>{const m=/^([A-G][#b]?)(m)?$/.exec(k||'');return m&&NI[m[1]]!=null?{i:NI[m[1]],minor:!!m[2]}:null};
const FLATMAJ=[5,10,3,8,1,6],FLATMIN=[2,7,0,5,10,3];
const useFlats=k=>k?(k.minor?FLATMIN:FLATMAJ).includes(k.i):false;
const keyName=(i,minor)=>{const f=useFlats({i,minor});return (f?FL:SH)[((i%12)+12)%12]+(minor?'m':'')};
const KEYS_MAJ=SH.map((_,i)=>keyName(i,false)),KEYS_MIN=SH.map((_,i)=>keyName(i,true));
const SUF=/^(?:maj|min|dim|aug|sus|add|m|M|º|°|ø|\+|-|\d|\(|\)|#|b|,|\.|\/\d+)*$/;
function splitChord(t){const m=/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/.exec(t);if(!m||NI[m[1]]==null)return null;if(!SUF.test(m[2]))return null;if(m[3]&&NI[m[3]]==null)return null;return {r:m[1],s:m[2],b:m[3]||''};}
const isChord=t=>!!splitChord(t);
function transChord(t,n,flats){const c=splitChord(t);if(!c||!n)return t;const N=flats?FL:SH,tr=x=>N[(((NI[x]+n)%12)+12)%12];return tr(c.r)+c.s+(c.b?'/'+tr(c.b):'');}
const isLabelTok=t=>/^\[.*\]$/.test(t)||/^\(?\d*x\d*\)?$/i.test(t)||/^[|\-–—()\/:.~*]+$/.test(t)||/^\(?(bis|2x|3x|4x)\)?$/i.test(t);
const TOK=/\[[^\]]*\]|\S+/g;
function lineType(line){
  if(!line.trim())return 'blank';
  if(/^\s*[eBGDAE]\s*[|:].*[-\d]{3,}/.test(line)||/^\s*[|:]?-{4,}/.test(line))return 'tab';
  const toks=line.match(TOK)||[];let ch=0;
  for(const t of toks){if(isChord(t)){ch++;continue}if(isLabelTok(t))continue;return 'lyric';}
  if(ch)return 'chord';
  if(toks.length&&toks.every(t=>/^\[.*\]$/.test(t)))return 'label';
  return 'lyric';
}
/* converte ChordPro inline ([G]palavra) em acorde acima da letra */
function inlineToAbove(text){
  return text.split('\n').flatMap(line=>{
    if(!/\[[A-G][^\]\s]*\]/.test(line))return [line];
    let lyr='',chd='',ok=false;const re=/\[([^\]]+)\]/g;let last=0,m;
    while((m=re.exec(line))){
      if(!isChord(m[1]))continue;ok=true;
      lyr+=line.slice(last,m.index);last=re.lastIndex;
      if(chd.length>lyr.length)lyr+=' '.repeat(chd.length-lyr.length);
      chd+=' '.repeat(Math.max(0,lyr.length-chd.length))+m[1]+' ';
    }
    if(!ok)return [line];
    lyr+=line.slice(last);return [chd.trimEnd(),lyr];
  }).join('\n');
}
function firstChord(text){for(const line of inlineToAbove(text||'').split('\n')){if(lineType(line)==='chord'){const t=(line.match(TOK)||[]).find(isChord);if(t)return t;}}return null;}
function guessKey(text){const c=firstChord(text);if(!c)return '';const s=splitChord(c);const minor=/^m(?!aj)/.test(s.s);return keyName(NI[s.r],minor);}
function semis(from,to){const a=parseKey(from),b=parseKey(to);if(!a||!b)return 0;return (((b.i-a.i)%12)+12)%12;}
function renderSheet(text,n,targetKey){
  const flats=targetKey?useFlats(parseKey(targetKey)):false;
  return inlineToAbove(text||'').replace(/\r/g,'').split('\n').map(line=>{
    const tp=lineType(line);
    if(tp==='blank')return '<div class="ln"> </div>';
    if(tp==='label')return `<div class="ln lb">${esc(line.trim().replace(/^\[|\]$/g,''))}</div>`;
    if(tp==='tab'||tp==='lyric')return `<div class="ln${tp==='tab'?' tab':''}">${esc(line)}</div>`;
    let out='',html='';const re=new RegExp(TOK.source,'g');let m;
    while((m=re.exec(line))){
      let t=m[0],chord=isChord(t);if(chord)t=transChord(t,n,flats);
      const gap=m.index>out.length?m.index-out.length:(out.length?1:0);
      out+=' '.repeat(gap)+t;
      html+=' '.repeat(gap)+(chord?`<span class="ch" data-c="${esc(t)}">${esc(t)}</span>`:(/^\[.*\]$/.test(t)?`<span style="color:var(--blue)">${esc(t)}</span>`:esc(t)));
    }
    return `<div class="ln cl">${html}</div>`;
  }).join('');
}

/* ================= diagramas de violão ================= */
const X=-1;
const OPEN={'0|maj':[X,3,2,0,1,0],'2|maj':[X,X,0,2,3,2],'4|maj':[0,2,2,1,0,0],'7|maj':[3,2,0,0,0,3],'9|maj':[X,0,2,2,2,0],
'9|m':[X,0,2,2,1,0],'2|m':[X,X,0,2,3,1],'4|m':[0,2,2,0,0,0],
'0|7':[X,3,2,3,1,0],'2|7':[X,X,0,2,1,2],'4|7':[0,2,0,1,0,0],'7|7':[3,2,0,0,0,1],'9|7':[X,0,2,0,2,0],'11|7':[X,2,1,2,0,2],
'9|m7':[X,0,2,0,1,0],'2|m7':[X,X,0,2,1,1],'4|m7':[0,2,0,0,0,0],
'0|maj7':[X,3,2,0,0,0],'2|maj7':[X,X,0,2,2,2],'5|maj7':[X,X,3,2,1,0],'7|maj7':[3,2,0,0,0,2],'9|maj7':[X,0,2,1,2,0],
'2|sus4':[X,X,0,2,3,3],'9|sus4':[X,0,2,2,3,0],'4|sus4':[0,2,2,2,0,0],'2|sus2':[X,X,0,2,3,0],'9|sus2':[X,0,2,2,0,0]};
const ESH={maj:[0,2,2,1,0,0],m:[0,2,2,0,0,0],'7':[0,2,0,1,0,0],m7:[0,2,0,0,0,0],maj7:[0,1,1,1,0,0],sus4:[0,2,2,2,0,0]};
const ASH={maj:[X,0,2,2,2,0],m:[X,0,2,2,1,0],'7':[X,0,2,0,2,0],m7:[X,0,2,0,1,0],maj7:[X,0,2,1,2,0],sus4:[X,0,2,2,3,0],sus2:[X,0,2,2,0,0],dim:[X,0,1,2,1,X]};
function chordType(s){
  if(/dim|º|°/.test(s))return 'dim';
  const minor=/^m(?!aj)/.test(s)||/^min/.test(s);
  if(/maj7|7M|M7|7\+/.test(s))return minor?'m7':'maj7';
  if(/sus2/.test(s))return 'sus2';
  if(/sus/.test(s))return 'sus4';
  if(/7|9|11|13/.test(s.replace(/add\d+|\/\d+|\(.*?\)/g,'')))return minor?'m7':'7';
  return minor?'m':'maj';
}
function shapeFor(ch){
  const c=splitChord(ch);if(!c)return null;
  const i=NI[c.r],ty=chordType(c.s),k=i+'|'+ty;
  if(OPEN[k])return {f:OPEN[k],ty};
  const fe=((i-4)%12+12)%12||12,fa=((i-9)%12+12)%12||12;
  const opts=[];if(ESH[ty])opts.push([fe,ESH[ty]]);if(ASH[ty])opts.push([fa,ASH[ty]]);
  if(!opts.length)opts.push([fa,ASH.maj]);
  opts.sort((a,b)=>a[0]-b[0]);const [fr,sh]=opts[0];
  return {f:sh.map(v=>v<0?X:v+fr),ty,approx:!ESH[ty]&&!ASH[ty]};
}
function diagramSVG(ch){
  const s=shapeFor(ch);if(!s)return '';
  const pos=s.f.filter(v=>v>0),mx=Math.max(...pos,0),mn=Math.min(...pos,99);
  const base=mx<=4?1:mn;const W=150,H=180,x0=25,y0=34,dx=20,dy=26;
  let g=`<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-label="Diagrama do acorde ${esc(ch)}">`;
  g+=base===1?`<rect x="${x0}" y="${y0-5}" width="${dx*5}" height="5" fill="#fff"/>`:`<text x="${x0-8}" y="${y0+dy*.65}" fill="#fff" font-size="13" text-anchor="end" font-family="Rubik">${base}</text>`;
  for(let i=0;i<6;i++)g+=`<line x1="${x0+i*dx}" y1="${y0}" x2="${x0+i*dx}" y2="${y0+dy*5}" stroke="#ffffffb0" stroke-width="1.4"/>`;
  for(let j=0;j<=5;j++)g+=`<line x1="${x0}" y1="${y0+j*dy}" x2="${x0+dx*5}" y2="${y0+j*dy}" stroke="#ffffff80" stroke-width="1.2"/>`;
  s.f.forEach((v,i)=>{const x=x0+i*dx;
    if(v===X)g+=`<text x="${x}" y="${y0-12}" fill="#ff9a9a" font-size="14" text-anchor="middle" font-family="Rubik" font-weight="700">×</text>`;
    else if(v===0)g+=`<circle cx="${x}" cy="${y0-16}" r="5" fill="none" stroke="#fff" stroke-width="1.6"/>`;
    else g+=`<circle cx="${x}" cy="${y0+(v-base+.5)*dy}" r="8" fill="#ffb21e"/>`;});
  return g+'</svg>'+(s.approx?'<div class="hint">Desenho aproximado</div>':'');
}
function showChord(ch){
  const c=splitChord(ch);
  $('popHost').innerHTML=`<div class="pop" id="pop"><div class="box glass"><h3>${esc(ch)}</h3>${diagramSVG(c&&c.b?c.r+c.s:ch)}${c&&c.b?`<div class="hint">Baixo em ${esc(c.b)}</div>`:''}<button class="btn sm" style="margin-top:10px">Fechar</button></div></div>`;
  $('pop').addEventListener('click',()=>$('popHost').innerHTML='');
}
document.addEventListener('click',e=>{const c=e.target.closest('.sheet .ch');if(c)showChord(c.dataset.c);});

/* ================= preferências do leitor ================= */
const pref=Object.assign({fs:17,letra:false,speed:25},ls.get('louvorPref',{}));
const savePref=()=>ls.set('louvorPref',pref);
let scrollOn=false,raf=0,lastT=0,acc=0,wake=null;
function stepScroll(t){if(!scrollOn)return;if(lastT){acc+=(t-lastT)/1000*pref.speed;const px=Math.floor(acc);if(px){scrollBy(0,px);acc-=px;}if(innerHeight+scrollY>=document.body.scrollHeight-2){toggleScroll(false);}}lastT=t;raf=requestAnimationFrame(stepScroll);}
function toggleScroll(on){scrollOn=on??!scrollOn;lastT=0;acc=0;cancelAnimationFrame(raf);if(scrollOn)raf=requestAnimationFrame(stepScroll);const b=$('scrollBtn');if(b)b.textContent=scrollOn?'⏸ Parar':'▶ Rolar';}
async function keepAwake(on){try{if(on&&'wakeLock' in navigator){wake=await navigator.wakeLock.request('screen');}else if(!on&&wake){await wake.release();wake=null;}}catch(e){}}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&document.body.classList.contains('palco'))keepAwake(true);});

function toolsHTML(origKey,curKey){
  const pk=parseKey(origKey||curKey);const list=pk&&pk.minor?KEYS_MIN:KEYS_MAJ;
  return `<div class="tools glass">
    <span class="lbl" title="Muda para toda a equipe">Tom 🔄</span>
    <button class="btn sm icon" data-act="down" aria-label="Meio tom abaixo">−</button>
    <select id="keySel" aria-label="Tom">${pk?list.map(k=>`<option${k===curKey?' selected':''}>${k}</option>`).join(''):'<option>—</option>'}</select>
    <button class="btn sm icon" data-act="up" aria-label="Meio tom acima">+</button>
    <span class="grow"></span>
    <button class="btn sm icon" data-act="fsm" aria-label="Diminuir letra">A−</button>
    <button class="btn sm icon" data-act="fsp" aria-label="Aumentar letra">A+</button>
    <button class="btn sm${pref.letra?' pri':''}" data-act="letra">Só letra</button>
    <button class="btn sm" id="scrollBtn" data-act="scroll">${scrollOn?'⏸ Parar':'▶ Rolar'}</button>
    <select id="spd" aria-label="Velocidade da rolagem">${[10,18,25,35,50,70].map(v=>`<option value="${v}"${v===pref.speed?' selected':''}>${v===10?'Bem lenta':v===18?'Lenta':v===25?'Normal':v===35?'Rápida':v===50?'Mais rápida':'Muito rápida'}</option>`).join('')}</select>
  </div>`;
}
function wireTools(origKey,getKey,setKey,redraw){
  const t=document.querySelector('.tools');if(!t)return;
  t.addEventListener('click',e=>{const b=e.target.closest('[data-act]');if(!b)return;const a=b.dataset.act;
    if(a==='up'||a==='down'){const k=parseKey(getKey());if(!k)return;setKey(keyName(k.i+(a==='up'?1:11),k.minor));}
    if(a==='fsm'){pref.fs=Math.max(11,pref.fs-1);savePref();}
    if(a==='fsp'){pref.fs=Math.min(34,pref.fs+1);savePref();}
    if(a==='letra'){pref.letra=!pref.letra;savePref();b.classList.toggle('pri',pref.letra);}
    if(a==='scroll'){toggleScroll();return;}
    redraw();});
  t.addEventListener('change',e=>{if(e.target.id==='keySel')setKey(e.target.value);if(e.target.id==='spd'){pref.speed=+e.target.value;savePref();}redraw();});
}
function sheetBox(song,key){
  const n=semis(song.tom,key);
  return `<div class="sheet glass${pref.letra?' letra':''}" id="sheet" style="--fs:${pref.fs}px">${song.cifra?renderSheet(song.cifra,n,key||song.tom):'<div class="hint" style="font-family:Rubik">Esta música ainda não tem cifra. Toque em Editar para colar.</div>'}</div>`;
}

/* ================= telas ================= */
function setHeader(title,back,right=''){
  $('hdr').innerHTML=`${back?`<a class="back" href="${back}" aria-label="Voltar">‹</a>`:''}<h1>${title}</h1>${right}`;
}
function setTab(t){document.querySelectorAll('#tabs a').forEach(a=>a.classList.toggle('on',a.dataset.t===t));}
let editFlag=false;const editing=()=>{const a=document.activeElement;return editFlag||(!!a&&/^(INPUT|TEXTAREA)$/.test(a.tagName)&&!!a.value);};

function viewAgenda(){
  setTab('agenda');setHeader('Agenda do <span>louvor</span>');
  const today=todayStr(),showPast=ls.get('louvorPast',false);
  const fut=S.eventos.filter(e=>e.data>=today),past=S.eventos.filter(e=>e.data<today).reverse();
  const card=e=>{const d=pDate(e.data);const mus=(e.repertorio||[]).length;const min=(e.escala||[]).find(x=>x.funcao==='Ministro');const mn=min&&byId('membros',min.membro_id);
    return `<a class="ev glass${e.data===today?' hoje':''}" href="#/evento/${e.id}">
      <div class="dt"><small>${DOW[d.getDay()]}</small><b>${d.getDate()}</b><small>${MES[d.getMonth()]}</small></div>
      <div class="inf"><span class="badge b-${e.tipo}">${TIPOS[e.tipo]}</span>${e.data===today?' <span class="badge">Hoje</span>':''}
      <h3>${esc(e.titulo||TIPOS[e.tipo])}</h3>
      <p>${[fHora(e.hora),e.local].filter(Boolean).map(esc).join(' · ')||'&nbsp;'}</p>
      <p>${mus} ${mus===1?'música':'músicas'}${mn?' · Ministro: '+esc(mn.nome):''}</p></div></a>`;};
  $('app').innerHTML=`${fut.length?fut.map(card).join(''):`<div class="empty glass">${loaded||S.eventos.length?'Nenhum evento marcado.':'Carregando…'}<br><br><a class="btn pri" href="#/evento-editar/novo">Marcar culto, ensaio ou saída</a></div>`}
    ${past.length?`<h2 class="sec"><button class="btn sm" id="pastBtn">${showPast?'Esconder':'Ver'} eventos anteriores (${past.length})</button></h2>${showPast?past.map(card).join(''):''}`:''}
    <a class="btn pri fab" href="#/evento-editar/novo">＋ Novo evento</a>`;
  const pb=$('pastBtn');if(pb)pb.onclick=()=>{ls.set('louvorPast',!showPast);viewAgenda();};
}

function shareText(e){
  const lines=[`*${e.titulo||TIPOS[e.tipo]}*`,`${fDate(e.data)}${e.hora?' às '+fHora(e.hora):''}`];
  if(e.local)lines.push('📍 '+e.local);
  const esc_=(e.escala||[]).filter(x=>x.membro_id);
  if(esc_.length){lines.push('','*Escala*');groupEscala(e).forEach(([f,ns])=>lines.push(`${f}: ${ns.join(', ')}`));}
  if((e.repertorio||[]).length){lines.push('','*Repertório*');e.repertorio.forEach((r,i)=>{const m=byId('musicas',r.musica_id);if(m)lines.push(`${i+1}. ${m.titulo}${m.artista?' — '+m.artista:''}${r.tom?' (Tom: '+r.tom+')':''}`);});}
  if(e.obs)lines.push('',e.obs);
  return lines.join('\n');
}
function groupEscala(e){const g=new Map();(e.escala||[]).forEach(x=>{const m=byId('membros',x.membro_id);if(!m)return;if(!g.has(x.funcao))g.set(x.funcao,[]);g.get(x.funcao).push(m.nome);});return [...g].sort((a,b)=>FUNCOES.indexOf(a[0])-FUNCOES.indexOf(b[0]));}

function viewEvento(id){
  setTab('agenda');const e=byId('eventos',id);
  if(!e){setHeader('Evento','#/agenda');$('app').innerHTML=`<div class="empty glass">${loaded?'Evento não encontrado.':'Carregando…'}</div>`;return;}
  setHeader(esc(TIPOS[e.tipo]),'#/agenda',`<a class="btn sm" href="#/evento-editar/${e.id}">Editar</a>`);
  const rep=(e.repertorio||[]).map((r,i)=>{const m=byId('musicas',r.musica_id);return m?`<a class="it" href="#/palco/${e.id}/${i}"><span class="n">${i+1}</span><span class="tx"><b>${esc(m.titulo)}</b><span>${esc(m.artista||'')}${r.obs?' · '+esc(r.obs):''}</span></span><span class="tom">${esc(r.tom||m.tom_grupo||m.tom||'—')}</span></a>`:'';}).join('');
  const g=groupEscala(e);
  const txt=shareText(e);
  $('app').innerHTML=`<div class="hero glass"><span class="badge b-${e.tipo}">${TIPOS[e.tipo]}</span>
    <h2>${esc(e.titulo||TIPOS[e.tipo])}</h2><p>${esc(fDate(e.data))}${e.hora?' às '+fHora(e.hora):''}</p>${e.local?`<p>📍 ${esc(e.local)}</p>`:''}
    ${e.obs?`<p style="color:#fff;margin-top:10px;white-space:pre-wrap">${esc(e.obs)}</p>`:''}
    <div class="row" style="margin-top:14px">${(e.repertorio||[]).length?`<a class="btn pri" href="#/palco/${e.id}/0">▶ Abrir repertório</a>`:''}
    <a class="btn grn" href="https://wa.me/?text=${encodeURIComponent(txt)}" target="_blank" rel="noopener">Enviar no WhatsApp</a>
    <button class="btn" id="copyBtn">Copiar texto</button></div></div>
    <h2 class="sec">Escala</h2><div class="card glass">${g.length?`<dl class="esc">${g.map(([f,ns])=>`<dt>${esc(f)}</dt><dd>${ns.map(esc).join(', ')}</dd>`).join('')}</dl>`:'<span class="hint">Ninguém escalado ainda.</span>'}</div>
    <h2 class="sec">Repertório</h2><div class="list glass rep">${rep||'<div class="empty">Nenhuma música escolhida.</div>'}</div>`;
  $('copyBtn').onclick=async()=>{try{await navigator.clipboard.writeText(txt);toast('Texto copiado');}catch(err){toast('Não deu para copiar',1);}};
}

function viewEventoEdit(id){
  setTab('agenda');editFlag=true;
  const src=id==='novo'?null:byId('eventos',id);
  if(id!=='novo'&&!src){setHeader('Evento','#/agenda');$('app').innerHTML='<div class="empty glass">Carregando…</div>';editFlag=false;return;}
  const e=src?JSON.parse(JSON.stringify(src)):{tipo:'culto',titulo:'',data:todayStr(),hora:'19:00',local:'',obs:'',escala:['Ministro','Vocal','Violão','Teclado','Baixo','Bateria'].map(f=>({funcao:f,membro_id:''})),repertorio:[]};
  setHeader(src?'Editar evento':'Novo evento',src?'#/evento/'+src.id:'#/agenda');
  const membersFor=f=>{const act=S.membros.filter(m=>m.ativo!==false);const ok=act.filter(m=>(m.funcoes||[]).includes(f));const rest=act.filter(m=>!(m.funcoes||[]).includes(f));return [ok,rest];};
  function escRows(){return e.escala.map((x,i)=>{const [ok,rest]=membersFor(x.funcao);
    return `<div class="erow"><select data-ef="${i}" aria-label="Função">${FUNCOES.map(f=>`<option${f===x.funcao?' selected':''}>${f}</option>`).join('')}</select>
    <select data-em="${i}" aria-label="Pessoa"><option value="">— ninguém —</option>${ok.map(m=>`<option value="${m.id}"${m.id===x.membro_id?' selected':''}>${esc(m.nome)}</option>`).join('')}${rest.length?`<optgroup label="Outras pessoas">${rest.map(m=>`<option value="${m.id}"${m.id===x.membro_id?' selected':''}>${esc(m.nome)}</option>`).join('')}</optgroup>`:''}</select>
    <button class="btn sm icon danger" data-ex="${i}" aria-label="Remover">✕</button></div>`;}).join('');}
  function repRows(){return e.repertorio.map((r,i)=>{const m=byId('musicas',r.musica_id);if(!m)return '';const pk=parseKey(m.tom);const keys=pk&&pk.minor?KEYS_MIN:KEYS_MAJ;
    return `<div class="erow"><span style="flex:1"><b>${i+1}. ${esc(m.titulo)}</b><br><span class="hint">${esc(m.artista||'')}${m.tom?' · original '+esc(m.tom):''}</span></span>
    <select data-rk="${i}" style="width:auto" aria-label="Tom">${pk?keys.map(k=>`<option${k===(r.tom||m.tom)?' selected':''}>${k}</option>`).join(''):'<option value="">—</option>'}</select>
    <button class="btn sm icon" data-ru="${i}" aria-label="Subir">↑</button><button class="btn sm icon danger" data-rx="${i}" aria-label="Remover">✕</button></div>`;}).join('')||'<p class="hint">Busque abaixo e toque na música para adicionar.</p>';}
  $('app').innerHTML=`<div class="card glass">
    <label class="l">Tipo</label><div class="chips" id="tipoBox">${Object.entries(TIPOS).map(([k,v])=>`<button type="button" class="chip${e.tipo===k?' sel':''}" data-tp="${k}">${v}</button>`).join('')}</div>
    <label class="l" for="f_titulo">Nome</label><input type="text" id="f_titulo" maxlength="120" placeholder="Ex.: Culto de Domingo, Ensaio geral, Congresso de jovens" value="${esc(e.titulo)}">
    <div class="grid2"><div><label class="l" for="f_data">Data</label><input type="date" id="f_data" value="${esc(e.data)}"></div>
    <div><label class="l" for="f_hora">Horário</label><input type="time" id="f_hora" value="${esc(fHora(e.hora))}"></div></div>
    <label class="l" for="f_local">Local</label><input type="text" id="f_local" maxlength="160" placeholder="Templo sede" value="${esc(e.local||'')}">
    <label class="l" for="f_obs">Observações</label><input type="text" id="f_obs" maxlength="2000" placeholder="Ex.: chegar 1h antes para passagem de som" value="${esc(e.obs||'')}"></div>
    <h2 class="sec">Escala</h2><div class="card glass"><div id="escBox">${escRows()}</div><button class="btn sm" id="addEsc">＋ Adicionar função</button>
    ${S.membros.length?'':'<p class="hint">Cadastre as pessoas na aba Equipe para escalar.</p>'}</div>
    <h2 class="sec">Repertório</h2><div class="card glass"><div id="repBox">${repRows()}</div>
    <input type="search" id="repQ" placeholder="Buscar música para adicionar…" style="margin-top:10px"><div class="res" id="repRes"></div></div>
    <div class="row" style="margin-top:8px"><button class="btn pri grow" id="saveEv">Salvar</button>${src?'<button class="btn danger" id="delEv">Apagar</button>':''}</div>`;
  const reE=()=>$('escBox').innerHTML=escRows(),reR=()=>$('repBox').innerHTML=repRows();
  $('tipoBox').onclick=ev=>{const b=ev.target.closest('[data-tp]');if(!b)return;e.tipo=b.dataset.tp;document.querySelectorAll('#tipoBox .chip').forEach(c=>c.classList.toggle('sel',c===b));};
  $('escBox').onchange=ev=>{const t=ev.target;if(t.dataset.ef!=null){e.escala[+t.dataset.ef].funcao=t.value;reE();}if(t.dataset.em!=null)e.escala[+t.dataset.em].membro_id=t.value;};
  $('escBox').onclick=ev=>{const b=ev.target.closest('[data-ex]');if(b){e.escala.splice(+b.dataset.ex,1);reE();}};
  $('addEsc').onclick=()=>{e.escala.push({funcao:'Vocal',membro_id:''});reE();};
  $('repBox').onchange=ev=>{const t=ev.target;if(t.dataset.rk!=null)e.repertorio[+t.dataset.rk].tom=t.value;};
  $('repBox').onclick=ev=>{const u=ev.target.closest('[data-ru]'),x=ev.target.closest('[data-rx]');
    if(u){const i=+u.dataset.ru;if(i>0){[e.repertorio[i-1],e.repertorio[i]]=[e.repertorio[i],e.repertorio[i-1]];reR();}}
    if(x){e.repertorio.splice(+x.dataset.rx,1);reR();}};
  const doSearch=()=>{const q=norm($('repQ').value);const res=S.musicas.filter(m=>!q||norm(m.titulo+' '+(m.artista||'')+' '+(m.tags||[]).join(' ')).includes(q)).slice(0,8);
    $('repRes').innerHTML=res.map(m=>`<button type="button" data-add="${m.id}"><b>${esc(m.titulo)}</b><span class="hint">${esc(m.artista||'')}</span><span class="tom">${esc(m.tom_grupo||m.tom||'—')}</span></button>`).join('')||`<p class="hint">Nenhuma música encontrada. <a href="#/musica-editar/novo">Cadastrar música</a></p>`;};
  $('repQ').oninput=doSearch;$('repQ').onfocus=doSearch;
  $('repRes').onclick=ev=>{const b=ev.target.closest('[data-add]');if(!b)return;const m=byId('musicas',b.dataset.add);e.repertorio.push({musica_id:m.id,tom:m.tom_grupo||m.tom||''});reR();toast(m.titulo+' adicionada');};
  $('saveEv').onclick=async()=>{
    const obj={tipo:e.tipo,titulo:$('f_titulo').value.trim()||null,data:$('f_data').value,hora:$('f_hora').value||null,local:$('f_local').value.trim()||null,obs:$('f_obs').value.trim()||null,
      escala:e.escala.filter(x=>x.funcao),repertorio:e.repertorio,updated_at:new Date().toISOString()};
    if(!obj.data){toast('Escolha a data',1);return;}
    $('saveEv').disabled=true;const r=await save('eventos',obj,src&&src.id);$('saveEv').disabled=false;
    if(r){editFlag=false;toast('Evento salvo');location.hash='#/evento/'+r.id;}};
  if(src)$('delEv').onclick=async()=>{if(!confirm('Apagar este evento?'))return;if(await del('eventos',src.id)){editFlag=false;toast('Evento apagado');location.hash='#/agenda';}};
}

const norm=s=>String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
let musQ='';
function viewMusicas(){
  setTab('musicas');setHeader('Repertório <span>de músicas</span>');
  $('app').innerHTML=`<input type="search" class="search" id="mq" placeholder="Buscar por nome, artista ou tag…" value="${esc(musQ)}"><div class="list glass" id="mlist"></div>
    <a class="btn" href="#/importar" style="margin-top:12px;width:100%">⇪ Importar várias de uma vez</a>
    <a class="btn pri fab" href="#/musica-editar/novo">＋ Nova música</a>`;
  const draw=()=>{const q=norm(musQ);const l=S.musicas.filter(m=>!q||norm(m.titulo+' '+(m.artista||'')+' '+(m.tags||[]).join(' ')).includes(q));
    $('mlist').innerHTML=l.map(m=>`<a class="it" href="#/musica/${m.id}"><span class="tx"><b>${esc(m.titulo)}</b><span>${esc(m.artista||'')}${(m.tags||[]).length?' · '+m.tags.map(esc).join(', '):''}${m.cifra?'':' · sem cifra'}</span></span><span class="tom">${esc(m.tom_grupo||m.tom||'—')}</span></a>`).join('')
      ||`<div class="empty">${S.musicas.length?'Nada encontrado.':(loaded?'Nenhuma música cadastrada ainda.':'Carregando…')}</div>`;};
  $('mq').oninput=e=>{musQ=e.target.value;draw();};draw();
}

function viewMusica(id){
  setTab('musicas');let m=byId('musicas',id);
  if(!m){setHeader('Música','#/musicas');$('app').innerHTML=`<div class="empty glass">${loaded?'Música não encontrada.':'Carregando…'}</div>`;return;}
  setHeader(esc(m.titulo),'#/musicas',`<a class="btn sm" href="#/musica-editar/${m.id}">Editar</a>`);
  let key=m.tom_grupo||m.tom||'';
  const uses=S.eventos.filter(e=>e.data>=todayStr()&&(e.repertorio||[]).some(r=>r.musica_id===m.id));
  const draw=()=>{
    $('app').innerHTML=`<div class="meta"><h2>${esc(m.titulo)}</h2><span class="hint">${esc(m.artista||'')}</span>${m.tom?`<span class="chip">Cifra escrita em ${esc(m.tom)}</span>`:''}${m.bpm?`<span class="chip">${m.bpm} BPM</span>`:''}
      ${m.youtube?`<a class="chip" href="${esc(safeUrl(m.youtube))}" target="_blank" rel="noopener">▶ YouTube</a>`:''}${m.link?`<a class="chip" href="${esc(safeUrl(m.link))}" target="_blank" rel="noopener">🔗 Cifra original</a>`:''}</div>
      ${toolsHTML(m.tom,key)}${sheetBox(m,key)}
      ${uses.length?`<h2 class="sec">Nos próximos eventos</h2><div class="list glass">${uses.map(e=>{const r=e.repertorio.find(r=>r.musica_id===m.id);return `<a class="it" href="#/evento/${e.id}"><span class="tx"><b>${esc(e.titulo||TIPOS[e.tipo])}</b><span>${esc(fDate(e.data))}</span></span><span class="tom">${esc(r.tom||m.tom||'—')}</span></a>`;}).join('')}</div>`:''}`;
    wireTools(m.tom,()=>key,k=>{key=k;save('musicas',{tom_grupo:k},m.id).then(r=>r&&toast('Tom '+k+' para toda a equipe'));},draw);
  };draw();
  let sig=JSON.stringify(m);
  refreshFn=()=>{const n=byId('musicas',id);if(!n)return route();const ns=JSON.stringify(n);if(ns===sig)return;sig=ns;m=n;const k=n.tom_grupo||n.tom||'';if(k!==key){key=k;toast('Tom mudou para '+k);}draw();};
}

/* ================= importar várias ================= */
function chordproToAbove(txt){
  const meta={};const out=[];
  txt.replace(/\r/g,'').split('\n').forEach(l=>{
    const d=/^\s*\{\s*([a-z_]+)\s*(?::\s*(.*?))?\s*\}\s*$/i.exec(l);
    if(d){const k=d[1].toLowerCase(),v=(d[2]||'').trim();
      if(k==='title'||k==='t')meta.titulo=v;else if(k==='artist'||k==='subtitle'||k==='st')meta.artista=meta.artista||v;else if(k==='key')meta.tom=v;else if(k==='tempo')meta.bpm=parseInt(v,10)||null;
      else if(/^(comment|c|ci|comment_italic)$/.test(k))out.push('['+v+']');
      else if(/^(start_of_chorus|soc)$/.test(k))out.push('[Refrão]');
      else if(/^(start_of_verse|sov)$/.test(k))out.push(v?'['+v+']':'');
      else if(/^(start_of_bridge|sob)$/.test(k))out.push('[Ponte]');
      return;}
    out.push(l);});
  return {meta,body:inlineToAbove(out.join('\n'))};
}
function parseBlock(block,fallbackTitle){
  let {meta,body}=chordproToAbove(block);
  const lines=body.split('\n');
  while(lines.length&&!lines[0].trim())lines.shift();
  const head=[];
  while(lines.length){const l=lines[0];const t=l.trim();
    if(!t){lines.shift();if(head.length)break;continue;}
    const km=/^tom\s*:?\s*([A-G][#b]?m?)\b/i.exec(t);if(km){meta.tom=meta.tom||km[1].charAt(0).toUpperCase()+km[1].slice(1);lines.shift();continue;}
    if(/^(afinação|capotraste|capo)\b/i.test(t)){lines.shift();continue;}
    if(lineType(l)!=='lyric'||head.length>=2)break;
    head.push(t);lines.shift();}
  // linhas "Tom:" que aparecem depois do cabeçalho
  for(let i=0;i<Math.min(lines.length,4);i++){const km=/^\s*tom\s*:?\s*([A-G][#b]?m?)\s*$/i.exec(lines[i]);if(km){meta.tom=meta.tom||km[1];lines.splice(i,1);break;}}
  const cifra=lines.join('\n').replace(/\s+$/,'');
  const titulo=(meta.titulo||head[0]||fallbackTitle||'').slice(0,120);
  const artista=(meta.artista||(meta.titulo?head[0]:head[1])||'').slice(0,120)||null;
  const hasChords=cifra.split('\n').some(l=>lineType(l)==='chord');
  let tom=meta.tom&&parseKey(meta.tom)?meta.tom:(hasChords?guessKey(cifra):'');
  return {titulo,artista,tom:tom||null,bpm:meta.bpm||null,cifra:cifra||null};
}
function parseImport(text){
  text=text.replace(/\r/g,'');
  const blocks=text.split(/\n\s*-{3,}\s*\n/).map(b=>b.trim()).filter(Boolean);
  const anyChord=text.split('\n').some(l=>lineType(l)==='chord')||/\{.*\}/.test(text);
  if(blocks.length===1&&!anyChord){
    return blocks[0].split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{const [t,a]=l.split(/\s+[-–—]\s+/);return {titulo:t.slice(0,120),artista:(a||'').slice(0,120)||null,tom:null,bpm:null,cifra:null};});
  }
  return blocks.map(b=>parseBlock(b));
}
let impItems=[];
function viewImportar(){
  setTab('musicas');editFlag=true;setHeader('Importar <span>músicas</span>','#/musicas');
  $('app').innerHTML=`<div class="card glass">
    <p style="margin-top:0">Cole várias cifras de uma vez, separando uma música da outra com uma linha só com <b>---</b>.<br>
    Em cada música, a 1ª linha é o <b>nome</b> e a 2ª o <b>artista</b>. Uma linha <b>Tom: G</b> define o tom (se não tiver, uso o primeiro acorde).</p>
    <p class="hint">Só quer cadastrar os nomes para completar depois? Cole um nome por linha (ex.: <i>Nome da música - Artista</i>), sem acordes.</p>
    <textarea id="impTxt" spellcheck="false" style="min-height:260px" placeholder="Nome da música&#10;Artista&#10;Tom: G&#10;&#10;[Intro] G  D  Em  C&#10;&#10;G            D&#10;letra...&#10;---&#10;Outra música&#10;Outro artista&#10;..."></textarea>
    <div class="row" style="margin-top:10px"><label class="btn sm" for="impFiles">📄 Escolher arquivos .txt / .chordpro</label>
    <input type="file" id="impFiles" multiple accept=".txt,.cho,.chordpro,.chopro,.crd,.pro,text/plain" style="display:none">
    <button class="btn sm blue" id="impRead">Ler músicas</button></div></div>
  <div id="impPrev"></div>`;
  const show=()=>{
    const ex=new Set(S.musicas.map(m=>norm(m.titulo)));
    impItems.forEach(it=>{it.dup=ex.has(norm(it.titulo));if(it.sel==null)it.sel=!it.dup&&!!it.titulo;});
    const n=impItems.filter(i=>i.sel).length;
    $('impPrev').innerHTML=impItems.length?`<h2 class="sec">${impItems.length} encontradas · ${n} marcadas</h2><div class="list glass">${impItems.map((it,i)=>`<label class="it" style="cursor:pointer"><input type="checkbox" data-i="${i}"${it.sel?' checked':''} style="width:22px;height:22px;flex:none"><span class="tx"><b>${esc(it.titulo||'(sem nome)')}</b><span>${esc(it.artista||'')}${it.cifra?' · '+it.cifra.split('\n').length+' linhas':' · só o nome'}${it.dup?' · <b style="color:#ff9a9a;display:inline">já existe</b>':''}</span></span><span class="tom">${esc(it.tom||'—')}</span></label>`).join('')}</div>
      <button class="btn pri" id="impGo" style="width:100%;margin-top:12px"${n?'':' disabled'}>Importar ${n} ${n===1?'música':'músicas'}</button>`:'<div class="empty glass">Nenhuma música encontrada no texto.</div>';
    $('impPrev').onchange=e=>{const c=e.target.closest('[data-i]');if(c){impItems[+c.dataset.i].sel=c.checked;show();}};
    const go=$('impGo');if(go)go.onclick=doImport;
  };
  $('impRead').onclick=()=>{impItems=parseImport($('impTxt').value);show();};
  $('impFiles').onchange=async e=>{
    const files=[...e.target.files];const parts=[];
    for(const f of files){const t=await f.text();parseImport(t).forEach((it,i,arr)=>{if(!it.titulo||(arr.length===1&&!/\{\s*(title|t)\s*:/i.test(t)&&!it.artista))it.titulo=it.titulo||f.name.replace(/\.[^.]+$/,'');parts.push(it);});}
    impItems=impItems.concat(parts);show();e.target.value='';};
  async function doImport(){
    const rows=impItems.filter(i=>i.sel&&i.titulo).map(i=>({titulo:i.titulo,artista:i.artista,tom:i.tom,bpm:i.bpm,cifra:i.cifra&&i.cifra.slice(0,30000),tags:[]}));
    const go=$('impGo');go.disabled=true;let ok=0;
    for(let k=0;k<rows.length;k+=50){go.textContent=`Importando… ${ok}/${rows.length}`;
      const {data,error}=await sb.from(TB.musicas).insert(rows.slice(k,k+50)).select();
      if(error){toast('Parou em '+ok+' de '+rows.length+'. Confira a internet e tente de novo.',1);go.disabled=false;go.textContent='Tentar de novo';impItems=impItems.filter(i=>!(i.sel&&rows.slice(0,ok).some(r=>r.titulo===i.titulo)));return;}
      S.musicas.push(...data);ok+=data.length;}
    S.musicas.sort((a,b)=>a.titulo.localeCompare(b.titulo,'pt'));ls.set('louvorCache',S);
    impItems=[];editFlag=false;toast(ok+' músicas importadas');location.hash='#/musicas';
  }
  if(impItems.length)show();
}

const safeUrl=u=>/^https?:\/\//i.test(u||'')?u:'#';

function viewMusicaEdit(id){
  setTab('musicas');editFlag=true;
  const src=id==='novo'?null:byId('musicas',id);
  if(id!=='novo'&&!src){setHeader('Música','#/musicas');$('app').innerHTML='<div class="empty glass">Carregando…</div>';editFlag=false;return;}
  const m=src||{titulo:'',artista:'',tom:'',bpm:null,cifra:'',youtube:'',link:'',tags:[]};
  setHeader(src?'Editar música':'Nova música',src?'#/musica/'+src.id:'#/musicas');
  const allKeys=[...KEYS_MAJ,...KEYS_MIN];
  $('app').innerHTML=`<div class="card glass">
    <label class="l" for="m_titulo">Nome da música</label><input type="text" id="m_titulo" maxlength="120" value="${esc(m.titulo)}" placeholder="Ex.: Nome da música">
    <label class="l" for="m_artista">Artista / ministério</label><input type="text" id="m_artista" maxlength="120" value="${esc(m.artista||'')}">
    <div class="row" style="margin-top:12px"><a class="btn sm blue" id="findBtn" target="_blank" rel="noopener" href="#">🔎 Buscar cifra na internet</a><span class="hint">Copie a cifra do site e cole abaixo.</span></div>
    <div class="grid2"><div><label class="l" for="m_tom">Tom em que a cifra está escrita</label><select id="m_tom"><option value="">—</option><optgroup label="Maiores">${KEYS_MAJ.map(k=>`<option${k===m.tom?' selected':''}>${k}</option>`).join('')}</optgroup><optgroup label="Menores">${KEYS_MIN.map(k=>`<option${k===m.tom?' selected':''}>${k}</option>`).join('')}</optgroup>${m.tom&&!allKeys.includes(m.tom)?`<option selected>${esc(m.tom)}</option>`:''}</select></div>
    <div><label class="l" for="m_bpm">BPM</label><input type="number" id="m_bpm" min="20" max="300" inputmode="numeric" value="${m.bpm??''}"></div></div>
    <label class="l" for="m_cifra">Cifra (acordes em cima da letra)</label>
    <textarea id="m_cifra" spellcheck="false" placeholder="[Intro] G  D  Em  C&#10;&#10;G              D&#10;Escreva ou cole a letra com os acordes em cima&#10;Em             C&#10;cada acorde sobre a sílaba em que entra">${esc(m.cifra||'')}</textarea>
    <p class="hint" id="keyHint"></p>
    <label class="l" for="m_tags">Tags (separadas por vírgula)</label><input type="text" id="m_tags" value="${esc((m.tags||[]).join(', '))}" placeholder="adoração, celebração, ceia">
    <div class="grid2 r"><div><label class="l" for="m_yt">Link do YouTube</label><input type="url" id="m_yt" value="${esc(m.youtube||'')}" placeholder="https://youtube.com/…"></div>
    <div><label class="l" for="m_link">Link da cifra original</label><input type="url" id="m_link" value="${esc(m.link||'')}" placeholder="https://…"></div></div></div>
    <h2 class="sec">Prévia</h2><div class="sheet glass" id="prev" style="--fs:15px"></div>
    <div class="row" style="margin-top:12px"><button class="btn pri grow" id="saveM">Salvar</button>${src?'<button class="btn danger" id="delM">Apagar</button>':''}</div>`;
  const upd=()=>{const c=$('m_cifra').value;$('prev').innerHTML=c.trim()?renderSheet(c,0,$('m_tom').value):'<span class="hint" style="font-family:Rubik">A cifra aparece aqui com os acordes destacados.</span>';
    const g=guessKey(c);$('keyHint').textContent=g&&!$('m_tom').value?`O primeiro acorde é ${g}. Toque aqui para usar como tom.`:'';$('keyHint').dataset.k=g;
    $('findBtn').href='https://www.google.com/search?q='+encodeURIComponent(('cifra '+$('m_titulo').value+' '+$('m_artista').value).trim());};
  ['m_cifra','m_titulo','m_artista'].forEach(i=>$(i).addEventListener('input',upd));$('m_tom').onchange=upd;
  $('keyHint').onclick=()=>{const k=$('keyHint').dataset.k;if(k){$('m_tom').value=k;upd();}};
  upd();
  $('saveM').onclick=async()=>{
    const titulo=$('m_titulo').value.trim();if(!titulo){toast('Escreva o nome da música',1);$('m_titulo').focus();return;}
    const bpm=parseInt($('m_bpm').value,10);
    const obj={titulo,artista:$('m_artista').value.trim()||null,tom:$('m_tom').value||guessKey($('m_cifra').value)||null,bpm:bpm>=20&&bpm<=300?bpm:null,
      cifra:$('m_cifra').value.replace(/\r/g,'').replace(/\s+$/,'')||null,youtube:$('m_yt').value.trim()||null,link:$('m_link').value.trim()||null,
      tags:$('m_tags').value.split(',').map(s=>s.trim()).filter(Boolean),updated_at:new Date().toISOString()};
    $('saveM').disabled=true;const r=await save('musicas',obj,src&&src.id);$('saveM').disabled=false;
    if(r){editFlag=false;S.musicas.sort((a,b)=>a.titulo.localeCompare(b.titulo,'pt'));toast('Música salva');location.hash='#/musica/'+r.id;}};
  if(src)$('delM').onclick=async()=>{if(!confirm('Apagar esta música?'))return;if(await del('musicas',src.id)){editFlag=false;toast('Música apagada');location.hash='#/musicas';}};
}

function viewPalco(evId,idx){
  const e=byId('eventos',evId);document.body.classList.add('palco');keepAwake(true);
  if(!e){setHeader('Repertório','#/agenda');$('app').innerHTML=`<div class="empty glass">${loaded?'Evento não encontrado.':'Carregando…'}</div>`;return;}
  const list=(e.repertorio||[]).filter(r=>byId('musicas',r.musica_id));
  idx=Math.min(Math.max(0,idx|0),Math.max(0,list.length-1));
  let r=list[idx];if(!r){setHeader('Repertório','#/evento/'+e.id);$('app').innerHTML='<div class="empty glass">Sem músicas no repertório.</div>';return;}
  const m=byId('musicas',r.musica_id);let key=r.tom||m.tom_grupo||m.tom||'';
  const ri=e.repertorio.indexOf(r);
  setHeader(`<span style="color:#fff">${idx+1}.</span> ${esc(m.titulo)}`,'#/evento/'+e.id);
  const draw=()=>{
    $('app').innerHTML=`<div class="meta"><span class="hint">${esc(m.artista||'')}</span>${m.tom?`<span class="chip">Original: ${esc(m.tom)}</span>`:''}${r.obs?`<span class="chip">${esc(r.obs)}</span>`:''}</div>
      ${toolsHTML(m.tom,key)}${sheetBox(m,key)}
      <div class="palcoNav glass">${idx>0?`<a class="btn" href="#/palco/${e.id}/${idx-1}">‹ Anterior</a>`:'<span class="grow"></span>'}
      <span class="pos">${idx+1} / ${list.length}</span>
      ${idx<list.length-1?`<a class="btn pri" href="#/palco/${e.id}/${idx+1}">Próxima ›</a>`:`<a class="btn" href="#/evento/${e.id}">Fim ✓</a>`}</div>`;
    wireTools(m.tom,()=>key,k=>{key=k;const cur=byId('eventos',evId);const rep=JSON.parse(JSON.stringify(cur.repertorio));if(rep[ri]&&rep[ri].musica_id===m.id){rep[ri].tom=k;save('eventos',{repertorio:rep},evId).then(x=>x&&toast('Tom '+k+' para toda a equipe'));}},draw);
  };draw();scrollTo(0,0);
  let sig=JSON.stringify([r,m]);
  refreshFn=()=>{const cur=byId('eventos',evId);const nr=cur&&cur.repertorio[ri];if(!nr||nr.musica_id!==m.id)return route();const nm=byId('musicas',m.id);const ns=JSON.stringify([nr,nm]);if(ns===sig)return;sig=ns;r=nr;const k=nr.tom||m.tom_grupo||m.tom||'';if(k!==key){key=k;toast('Tom mudou para '+k);}draw();};
}

let eqEdit=null;
function viewEquipe(){
  setTab('equipe');setHeader('Equipe de <span>louvor</span>');
  const f=eqEdit;
  const card=`<div class="card glass"><h3 style="margin:0 0 4px">${f&&f.id?'Editar pessoa':'Adicionar pessoa'}</h3>
    <label class="l" for="p_nome">Nome</label><input type="text" id="p_nome" maxlength="60" value="${esc(f?f.nome:'')}" placeholder="Nome como aparece na escala">
    <label class="l">Funções</label><div class="chips" id="fnBox">${FUNCOES.map(x=>`<button type="button" class="chip${f&&(f.funcoes||[]).includes(x)?' sel':''}" data-fn="${x}">${x}</button>`).join('')}</div>
    <div class="row" style="margin-top:14px"><button class="btn pri grow" id="savePes">${f&&f.id?'Salvar':'Adicionar'}</button>${f?'<button class="btn" id="cancPes">Cancelar</button>':''}${f&&f.id?'<button class="btn danger" id="delPes">Remover</button>':''}</div></div>`;
  const today=todayStr();
  const next=id=>S.eventos.filter(e=>e.data>=today&&(e.escala||[]).some(x=>x.membro_id===id)).length;
  $('app').innerHTML=card+`<h2 class="sec">${S.membros.length} ${S.membros.length===1?'pessoa':'pessoas'}</h2><div class="list glass">${S.membros.map(p=>`<a class="it" href="#/equipe" data-ed="${p.id}"><span class="tx"><b>${esc(p.nome)}</b><span>${(p.funcoes||[]).map(esc).join(', ')||'Sem função definida'}</span></span>${next(p.id)?`<span class="chip">${next(p.id)} escala${next(p.id)>1?'s':''}</span>`:''}</a>`).join('')||`<div class="empty">${loaded?'Ninguém cadastrado ainda.':'Carregando…'}</div>`}</div>`;
  const sel=new Set(f?f.funcoes||[]:[]);
  $('fnBox').onclick=e=>{const b=e.target.closest('[data-fn]');if(!b)return;const x=b.dataset.fn;sel.has(x)?sel.delete(x):sel.add(x);b.classList.toggle('sel');};
  $('savePes').onclick=async()=>{const nome=$('p_nome').value.trim();if(!nome){toast('Escreva o nome',1);return;}
    const funcoes=FUNCOES.filter(x=>sel.has(x));
    const r=await save('membros',{nome,funcoes},f&&f.id);if(r){S.membros.sort((a,b)=>a.nome.localeCompare(b.nome,'pt'));eqEdit=null;toast(nome+' salvo');viewEquipe();}};
  if($('cancPes'))$('cancPes').onclick=()=>{eqEdit=null;viewEquipe();};
  if($('delPes'))$('delPes').onclick=async()=>{if(!confirm('Remover '+f.nome+' da equipe?'))return;if(await del('membros',f.id)){eqEdit=null;toast('Removido');viewEquipe();}};
  document.querySelectorAll('[data-ed]').forEach(a=>a.onclick=ev=>{ev.preventDefault();eqEdit=JSON.parse(JSON.stringify(byId('membros',a.dataset.ed)));viewEquipe();scrollTo({top:0,behavior:'smooth'});});
}

/* ================= rotas ================= */
function route(){
  const p=(location.hash.replace(/^#\/?/,'')||'agenda').split('/');
  refreshFn=null;toggleScroll(false);$('popHost').innerHTML='';
  if(p[0]!=='palco'){document.body.classList.remove('palco');keepAwake(false);}
  if(!['evento-editar','musica-editar'].includes(p[0]))editFlag=false;
  switch(p[0]){
    case 'evento':return viewEvento(p[1]);
    case 'evento-editar':return viewEventoEdit(p[1]);
    case 'musicas':return viewMusicas();
    case 'musica':return viewMusica(p[1]);
    case 'musica-editar':return viewMusicaEdit(p[1]);
    case 'palco':return viewPalco(p[1],+p[2]);
    case 'equipe':return viewEquipe();
    case 'importar':return viewImportar();
    default:return viewAgenda();
  }
}
let lastHash=location.hash;
addEventListener('hashchange',()=>{const prev=lastHash.split('/')[1]||'';lastHash=location.hash;route();if(!/^#\/palco/.test(location.hash)||!/palco/.test(prev))scrollTo(0,0);});
route();loadAll();
if('serviceWorker' in navigator)addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));
}
