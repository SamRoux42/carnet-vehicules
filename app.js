// Carnet véhicules : suivi d'entretien, données dans Google Sheets, documents dans Google Drive.
// Fonctionne hors connexion : tout est gardé sur l'appareil et envoyé au Sheet au retour du réseau.
{
const C = window.CARNET;
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file';
const SH = 'https://sheets.googleapis.com/v4/spreadsheets/' + C.spreadsheetId;

// ---------- Schéma du Sheet ----------
const HDR = {
  Vehicules: ['id','nom','nom_court','details','km','km_date','budget_annuel','modifie_le'],
  Echeances: ['id','vehicule_id','titre','type','intervalle','dernier_km','derniere_date','modifie_le','supprime'],
  Journal: ['id','vehicule_id','date','km','titre','cout','notes','modifie_le','supprime'],
  Diagnostics: ['id','vehicule_id','titre','ouvert_le','symptome','hypothese','test','resultat','modifie_le','supprime'],
  Pieces: ['id','vehicule_id','nom','reference','fournisseur','prix','statut','modifie_le','supprime'],
  Projets: ['id','vehicule_id','titre','modifie_le','supprime'],
  Etapes: ['id','projet_id','ordre','texte','fait','modifie_le','supprime'],
  Documents: ['id','element_type','element_id','nom','type','drive_id','ajoute_le','supprime']
};
const TABS = Object.keys(HDR);
const DATES = ['km_date','derniere_date','date','ouvert_le','ajoute_le'];
const BOOLS = ['supprime','fait'];
const NUMS = ['km','budget_annuel','intervalle','dernier_km','cout','prix','ordre'];
const PS = ['À commander','Commandée','Reçue','Montée'];
const DS = [['symptome','Symptôme'],['hypothese','Hypothèse'],['test','Test'],['resultat','Résultat']];
// élément de document -> onglet
const ET = {journal:'Journal', diagnostic:'Diagnostics', piece:'Pieces', projet:'Projets', echeance:'Echeances'};
const TE = Object.fromEntries(Object.entries(ET).map(([a,b]) => [b,a]));

// ---------- Outils ----------
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2,'0');
const today = () => { const d = new Date(); return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); };
const pd = s => { if (!s) return null; const [a,b,c] = String(s).slice(0,10).split('-').map(Number); return a ? new Date(a,(b||1)-1,c||1) : null; };
const fd = s => { const d = pd(s); return d ? d.toLocaleDateString('fr-FR',{day:'numeric',month:'short'}) : '—'; };
const fdy = s => { const d = pd(s); return d ? d.toLocaleDateString('fr-FR',{day:'numeric',month:'short',year:'numeric'}) : '—'; };
const nk = n => (n === '' || n == null || isNaN(n)) ? '—' : Math.round(+n).toLocaleString('fr-FR');
const eur = n => (+n || 0).toLocaleString('fr-FR',{maximumFractionDigits:2}) + ' €';
const num = v => { const x = parseFloat(String(v ?? '').replace(',', '.').replace(/\s/g,'')); return isNaN(x) ? '' : x; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2,6);
const now = () => new Date().toISOString();
const yes = v => v === true || v === 'TRUE' || v === 'true' || v === 1;
const serialToIso = n => { const d = new Date(Date.UTC(1899,11,30) + Math.round(n*86400000)); return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate()); };

// ---------- Stockage local ----------
const LS = 'carnet.v1';
let DB = Object.fromEntries(TABS.map(t => [t, []]));
let PEND = new Set();          // "Onglet|id" à envoyer
let ROWN = {};                 // "Onglet|id" -> numéro de ligne dans le Sheet
let SHDR = {};                 // en-têtes lus dans le Sheet
let lastSync = null;
const S = {vi: null, view: 'vehicule', sel: null, segP: 0, q: ''};
try {
  const j = JSON.parse(localStorage.getItem(LS) || 'null');
  if (j) { DB = {...DB, ...j.DB}; PEND = new Set(j.PEND); ROWN = j.ROWN || {}; SHDR = j.SHDR || {}; S.vi = j.vi; lastSync = j.lastSync; }
} catch (e) {}
const save = () => { try { localStorage.setItem(LS, JSON.stringify({DB, PEND:[...PEND], ROWN, SHDR, vi:S.vi, lastSync})); } catch (e) { toast('Mémoire du téléphone pleine'); } };

// Fichiers (photos, PDF) en attente d'envoi ou en cache : IndexedDB
const idb = new Promise((ok, ko) => { const r = indexedDB.open('carnet-files', 1); r.onupgradeneeded = () => r.result.createObjectStore('f'); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
const fput = (k, v) => idb.then(d => new Promise((ok, ko) => { const t = d.transaction('f','readwrite'); t.objectStore('f').put(v, k); t.oncomplete = ok; t.onerror = () => ko(t.error); }));
const fget = k => idb.then(d => new Promise(ok => { const r = d.transaction('f').objectStore('f').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); }));
const URLS = {};
const blobUrl = async id => { if (URLS[id]) return URLS[id]; const b = await fget(id); if (b) URLS[id] = URL.createObjectURL(b); return URLS[id]; };

// ---------- Données ----------
const live = t => DB[t].filter(r => !yes(r.supprime));
const mine = t => live(t).filter(r => r.vehicule_id === S.vi);
const find = (t, id) => DB[t].find(r => r.id === id);
const veh = () => DB.Vehicules.find(v => v.id === S.vi) || {};
let syncT;
function touch(t, r) {
  r.modifie_le = now();
  if (!DB[t].includes(r)) DB[t].push(r);
  PEND.add(t + '|' + r.id);
  save();
  clearTimeout(syncT); syncT = setTimeout(() => sync(), 2500);
}
const docsOf = (t, id) => live('Documents').filter(d => d.element_type === TE[t] && d.element_id === id);

// Échéances
const months = (a, b) => (b.getFullYear()-a.getFullYear())*12 + b.getMonth() - a.getMonth();
function echS(e) {
  const v = veh(), int = +e.intervalle || 0;
  if (!int) return {p:0, lab:'intervalle à renseigner', short:'—'};
  if (e.type === 'mois') {
    const d = pd(e.derniere_date); if (!d) return {p:0, lab:'date à renseigner', short:'—'};
    const used = months(d, new Date()), left = int - used;
    return {p: used/int, left, lab: left < 0 ? 'dépassée de ' + (-left) + ' mois' : 'dans ' + left + ' mois', short: left + ' m'};
  }
  if (e.dernier_km === '' || e.dernier_km == null || v.km === '' || v.km == null) return {p:0, lab:'km à renseigner', short:'—'};
  const left = +e.dernier_km + int - +v.km;
  return {p: (+v.km - +e.dernier_km)/int, left, lab: left < 0 ? 'dépassée de ' + nk(-left) + ' km' : 'dans ' + nk(left) + ' km', short: left >= 10000 ? Math.round(left/1000) + ' k' : nk(left)};
}
const col = p => p >= 1 ? '#ff7a59' : p >= .85 ? '#ffb547' : '#ffd59a';
const year = String(new Date().getFullYear());
const spent = () => mine('Journal').filter(j => String(j.date).startsWith(year)).reduce((a,j) => a + (+j.cout||0), 0)
  + mine('Pieces').filter(p => p.statut === 'Commandée' || p.statut === 'Reçue').reduce((a,p) => a + (+p.prix||0), 0);
const dgP = d => DS.filter(([k]) => String(d[k] ?? '').trim()).length / 4;
const steps = pid => live('Etapes').filter(s => s.projet_id === pid).sort((a,b) => (+a.ordre||0) - (+b.ordre||0));
const pjP = p => { const s = steps(p.id); return s.length ? s.filter(x => yes(x.fait)).length / s.length : 0; };

// ---------- Rendu ----------
const ring = (p, sz, sw, c, txt, sub) => { const r = 50 - sw/2, k = 2*Math.PI*r, v = Math.max(0, Math.min(1, p||0));
  return `<svg viewBox="0 0 100 100" width="${sz}" height="${sz}" aria-hidden="true"><circle cx="50" cy="50" r="${r}" fill="none" stroke="#2a2216" stroke-width="${sw}"/><circle cx="50" cy="50" r="${r}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${(k*v).toFixed(1)} ${k.toFixed(1)}" transform="rotate(-90 50 50)"/>${txt ? `<text x="50" y="${sub?52:56}" fill="#f4ead8" font-family="Michroma" font-size="${String(txt).length>5?12:15}" text-anchor="middle">${esc(txt)}</text>` : ''}${sub ? `<text x="50" y="67" fill="#a08b66" font-size="9" text-anchor="middle" font-family="Inter">${esc(sub)}</text>` : ''}</svg>`; };
const row = (t, id, title, sub, badge, cls, lead) => `<button class="row${S.sel && S.sel.t === t && S.sel.id === id ? ' sel' : ''}" data-t="${t}" data-id="${esc(id)}">${lead||''}<span class="tx">${esc(title)}<span>${esc(sub)}</span></span>${badge ? `<em class="${cls||''}">${esc(badge)}</em>` : ''}</button>`;
const nd = (t, id) => { const n = docsOf(t, id).length; return n ? ' · ' + n + ' doc' + (n > 1 ? 's' : '') : ''; };
const empty = t => `<p class="empty">${t}</p>`;

function todo() {
  const a = [];
  mine('Echeances').forEach(e => { const s = echS(e); if (s.p >= .85) a.push({t:'Echeances', id:e.id, ti:e.titre, s:'Échéance · ' + s.lab, b: s.p >= 1 ? 'en retard' : 'bientôt', r: s.p >= 1, o: s.p >= 1 ? 0 : 2}); });
  mine('Diagnostics').filter(d => !String(d.resultat ?? '').trim()).forEach(d => { const n = DS.find(([k]) => !String(d[k] ?? '').trim()); a.push({t:'Diagnostics', id:d.id, ti:d.titre, s:'Diagnostic · ' + (n ? n[1].toLowerCase() + ' à faire' : ''), b:'à tester', r:1, o:1}); });
  mine('Pieces').filter(p => (p.statut || PS[0]) === PS[0]).forEach(p => a.push({t:'Pieces', id:p.id, ti:p.nom, s:'Pièce · ' + [p.fournisseur, p.prix !== '' && p.prix != null ? eur(p.prix) : ''].filter(Boolean).join(' · '), b:'à commander', r:0, o:3}));
  return a.sort((x,y) => x.o - y.o);
}

const V = {
  vehicule() {
    const v = veh(), b = spent(), bud = +v.budget_annuel || 0, t = todo();
    const ech = mine('Echeances').map(e => [e, echS(e)]).sort((a,b) => b[1].p - a[1].p);
    const img = C.images[v.id] || 'car.webp';
    return `<div class="top"><span><b>${esc(v.nom)}</b> · ${esc(v.details)}</span><span>${v.km_date ? 'Relevé ' + fd(v.km_date) : ''}</span></div>
<div class="hero"><img class="car" src="${esc(img)}" alt="${esc(v.nom)}"></div>
<div class="km">${nk(v.km)}<small>km</small></div><button class="kmup" data-add="km">Mettre à jour le km</button>
<div class="rings">${ech.slice(0,2).map(([e,s]) => `<button class="rg" data-t="Echeances" data-id="${esc(e.id)}">${ring(s.p,96,8,col(s.p),s.short)}<b>${esc(String(e.titre).split(' ')[0])}</b>${esc(s.lab)}</button>`).join('')}
${ech.length < 2 ? `<button class="rg" data-add="Echeances">${ring(0,96,8,'#ffb547','+')}<b>Échéance</b>à ajouter</button>` : ''}
<button class="rg" data-view="pieces">${ring(bud ? b/bud : 0,96,8,col(bud ? b/bud : 0),String(Math.round(b)),'euros')}<b>Budget ${year}</b>${bud ? 'sur ' + eur(bud) : 'à définir dans le Sheet'}</button></div>
<h2>À traiter</h2><div class="list">${t.length ? t.map(x => row(x.t, x.id, x.ti, x.s, x.b, x.r ? 'r' : '', `<i class="dot${x.r ? ' r' : ''}"></i>`)).join('') : empty('Rien à traiter pour le moment.')}</div>
<h2>Échéances</h2><div class="list">${ech.map(([e,s]) => row('Echeances', e.id, e.titre, s.lab, '', '', ring(s.p,40,12,col(s.p)))).join('') || empty('Aucune échéance. Ajoute-en une avec le bouton +.')}</div>
<div class="acts"><button class="btn ghost" data-act="export">Exporter le carnet (PDF)</button></div>`;
  },
  journal() {
    const l = mine('Journal').sort((a,b) => String(b.date).localeCompare(String(a.date)));
    let m = '', h = '';
    l.forEach(j => { const d = pd(j.date), mm = d ? d.toLocaleDateString('fr-FR',{month:'long',year:'numeric'}) : 'Sans date';
      if (mm !== m) { m = mm; h += `<p class="mo">${esc(mm)}</p>`; }
      h += row('Journal', j.id, j.titre, fd(j.date) + (j.km !== '' && j.km != null ? ' · ' + nk(j.km) + ' km' : '') + nd('Journal', j.id), j.cout ? eur(j.cout) : '', 'g'); });
    return `<h1>Journal</h1><div class="sum"><span><b>${l.length}</b>interventions</span><span><b>${eur(l.reduce((a,j) => a + (+j.cout||0), 0))}</b>au total</span></div><div class="list">${h || empty('Aucune intervention. Ajoute la première avec le bouton +.')}</div>`;
  },
  diag() {
    const l = mine('Diagnostics'), o = l.filter(d => !String(d.resultat ?? '').trim()), c = l.filter(d => String(d.resultat ?? '').trim());
    const r = d => { const p = dgP(d), done = !o.includes(d); return row('Diagnostics', d.id, d.titre, 'Ouvert le ' + fd(d.ouvert_le) + nd('Diagnostics', d.id), done ? 'résolu' : DS[Math.min(3, Math.round(p*4))][1].toLowerCase(), done ? 'g' : 'r', ring(p,44,12, done ? '#8fd3a8' : '#ffb547', Math.round(p*4) + '/4')); };
    return `<h1>Diagnostics</h1><h2>En cours</h2><div class="list">${o.map(r).join('') || empty('Aucun diagnostic en cours.')}</div>${c.length ? `<h2>Résolus</h2><div class="list">${c.map(r).join('')}</div>` : ''}`;
  },
  pieces() {
    const l = mine('Pieces'), st = p => Math.max(0, PS.indexOf(p.statut || PS[0])), f = l.filter(p => st(p) === S.segP);
    const tot = s => l.filter(p => st(p) === s).reduce((a,p) => a + (+p.prix||0), 0), bud = +veh().budget_annuel || 0;
    return `<h1>Pièces</h1><div class="seg">${PS.map((s,i) => `<button class="${S.segP === i ? 'on' : ''}" data-segp="${i}">${s} · ${l.filter(p => st(p) === i).length}</button>`).join('')}</div>
<div class="sum"><span><b>${eur(tot(S.segP))}</b>${PS[S.segP].toLowerCase()}</span><span><b>${eur(spent())}</b>dépensé en ${year}</span>${bud ? `<span><b>${eur(bud)}</b>budget</span>` : ''}</div>
<div class="list">${f.map(p => row('Pieces', p.id, p.nom, [p.reference && 'Réf ' + p.reference, p.fournisseur].filter(Boolean).join(' · ') + nd('Pieces', p.id), p.prix !== '' && p.prix != null ? eur(p.prix) : '', st(p) === 0 ? 'r' : st(p) === 3 ? 'g' : '')).join('') || empty('Aucune pièce dans cet état.')}</div>`;
  },
  projets() {
    return `<h1>Projets</h1><div class="list">${mine('Projets').map(p => { const v = pjP(p), n = steps(p.id).find(s => !yes(s.fait));
      return row('Projets', p.id, p.titre, (n ? 'Prochaine étape : ' + n.texte : steps(p.id).length ? 'Terminé' : 'Aucune étape') + nd('Projets', p.id), Math.round(v*100) + ' %', '', ring(v,48,12,'#ffb547')); }).join('') || empty('Aucun projet. Ajoute-en un avec le bouton +.')}</div>`;
  },
  search() {
    const q = S.q.trim().toLowerCase();
    if (!q) return `<h1>Recherche</h1>${empty('Tape un mot : biellette, vidange, Oscaro…')}`;
    const vn = id => (DB.Vehicules.find(v => v.id === id) || {}).nom_court || '';
    const hit = (r, ks) => ks.some(k => String(r[k] ?? '').toLowerCase().includes(q));
    const out = [];
    live('Journal').filter(r => hit(r, ['titre','notes'])).forEach(r => out.push(['Journal', r, r.titre, vn(r.vehicule_id) + ' · Intervention · ' + fdy(r.date)]));
    live('Diagnostics').filter(r => hit(r, ['titre','symptome','hypothese','test','resultat'])).forEach(r => out.push(['Diagnostics', r, r.titre, vn(r.vehicule_id) + ' · Diagnostic · ' + fdy(r.ouvert_le)]));
    live('Pieces').filter(r => hit(r, ['nom','reference','fournisseur'])).forEach(r => out.push(['Pieces', r, r.nom, vn(r.vehicule_id) + ' · Pièce · ' + (r.statut || PS[0])]));
    live('Projets').filter(r => hit(r, ['titre']) || steps(r.id).some(s => hit(s, ['texte']))).forEach(r => out.push(['Projets', r, r.titre, vn(r.vehicule_id) + ' · Projet']));
    live('Echeances').filter(r => hit(r, ['titre'])).forEach(r => out.push(['Echeances', r, r.titre, vn(r.vehicule_id) + ' · Échéance']));
    live('Documents').filter(r => hit(r, ['nom'])).forEach(d => { const t = ET[d.element_type], r = t && find(t, d.element_id); if (r) out.push([t, r, r.titre || r.nom, vn(r.vehicule_id) + ' · document « ' + d.nom + ' »']); });
    return `<h1>Recherche</h1><p class="mo">${out.length} résultat${out.length > 1 ? 's' : ''} pour « ${esc(S.q)} »</p><div class="list">${out.map(([t,r,ti,s]) => row(t, r.id, ti, s)).join('') || empty('Rien trouvé.')}</div>`;
  }
};
const NAV = [['vehicule','Véhicule'],['journal','Journal'],['diag','Diag'],['pieces','Pièces'],['projets','Projets']];

// ---------- Détail ----------
const F = {
  Journal: [['titre','Intervention','text'],['date','Date','date'],['km','Kilométrage','num'],['cout','Coût (€)','num'],['notes','Notes','area']],
  Pieces: [['nom','Pièce','text'],['reference','Référence','text'],['fournisseur','Fournisseur','text'],['prix','Prix (€)','num']],
  Echeances: [['titre','Échéance','text'],['type','Compter en','type'],['intervalle','Intervalle (km ou mois)','num'],['dernier_km','Faite la dernière fois à (km)','num'],['derniere_date','Faite la dernière fois le','date']],
  Projets: [['titre','Projet','text']],
  Diagnostics: [['titre','Problème','text'],['ouvert_le','Ouvert le','date']]
};
const field = ([k,l,ty], r, pre) => { const v = r ? r[k] : (pre && pre[k] !== undefined ? pre[k] : ''), id = 'f-' + k;
  const inp = ty === 'area' ? `<textarea id="${id}" name="${k}" data-edit="${k}">${esc(v)}</textarea>`
    : ty === 'type' ? `<select id="${id}" name="${k}" data-edit="${k}"><option value="km"${v !== 'mois' ? ' selected' : ''}>km</option><option value="mois"${v === 'mois' ? ' selected' : ''}>mois</option></select>`
    : ty === 'file' ? `<input type="file" id="${id}" name="${k}" accept="image/*,application/pdf" multiple>`
    : `<input id="${id}" name="${k}" data-edit="${k}" ${ty === 'num' ? 'inputmode="decimal"' : ty === 'date' ? 'type="date"' : ''} value="${esc(v)}"${k === 'titre' || k === 'nom' ? ' required' : ''}>`;
  return `<div class="f"><label for="${id}">${l}</label>${inp}</div>`; };
const D = {
  Echeances(e) { const s = echS(e); return `<p class="meta">Échéance</p><h3>${esc(e.titre)}</h3><div class="bigr">${ring(s.p,170,7,col(s.p),s.short,s.left < 0 ? 'en retard' : 'restant')}</div>
<p class="meta">Prochaine : ${esc(s.lab)}</p>${F.Echeances.map(f => field(f, e)).join('')}<div class="acts"><button class="btn" data-act="echdone">C'est fait aujourd'hui</button></div>`; },
  Journal(j) { return `<p class="meta">Intervention</p><h3>${esc(j.titre)}</h3>${F.Journal.map(f => field(f, j)).join('')}`; },
  Diagnostics(d) { const p = dgP(d); return `<p class="meta">Diagnostic · ouvert le ${fdy(d.ouvert_le)}</p><h3>${esc(d.titre)}</h3><div class="bigr" id="dgr">${ring(p,150,7,String(d.resultat ?? '').trim() ? '#8fd3a8' : '#ffb547',Math.round(p*4) + '/4','étapes')}</div>
<div class="steps">${DS.map(([k,l]) => `<div class="step${String(d[k] ?? '').trim() ? ' done' : ''}"><label for="s-${k}">${l}</label><textarea id="s-${k}" data-edit="${k}" placeholder="${l === 'Test' ? 'Ce que tu fais pour vérifier' : l === 'Résultat' ? 'Ce que ça a donné' : ''}">${esc(d[k])}</textarea></div>`).join('')}</div>
<div class="acts"><button class="btn ghost" data-act="dg2pc">Ajouter une pièce liée</button></div>`; },
  Pieces(p) { const s = Math.max(0, PS.indexOf(p.statut || PS[0])); return `<p class="meta">Pièce</p><h3>${esc(p.nom)}</h3><div class="pipe">${PS.map((x,i) => `<button class="${s === i ? 'on' : s > i ? 'past' : ''}" data-ps="${i}">${x}</button>`).join('')}</div>
${F.Pieces.map(f => field(f, p)).join('')}${s === 2 ? `<div class="acts"><button class="btn" data-act="mount">Montée : l'ajouter au journal</button></div>` : ''}`; },
  Projets(p) { const v = pjP(p), st = steps(p.id); return `<p class="meta">Projet</p><h3>${esc(p.titre)}</h3><div class="bigr">${ring(v,160,7,'#ffb547',Math.round(v*100) + '%',st.filter(s => yes(s.fait)).length + ' / ' + st.length)}</div>
<div>${st.map(s => `<button class="chk${yes(s.fait) ? ' on' : ''}" data-st="${esc(s.id)}"><i></i><span>${esc(s.texte)}</span></button>`).join('')}</div>
<div class="f" style="margin-top:12px"><label for="nst">Nouvelle étape</label><input id="nst" placeholder="Ex. : acheter le connecteur ISO"></div><button class="btn ghost" data-act="addst">Ajouter l'étape</button>
${F.Projets.map(f => field(f, p)).join('')}`; }
};
async function docsHtml(t, r) {
  const ds = docsOf(t, r.id);
  const th = await Promise.all(ds.map(async d => { const u = d.type === 'pdf' ? null : await blobUrl(d.id);
    return `<button class="doc${d.type === 'pdf' ? ' pdf' : ''}" data-doc="${esc(d.id)}" title="${esc(d.nom)}">${d.type === 'pdf' ? `<b>PDF</b><span>${esc(d.nom)}</span>` : u ? `<img src="${u}" alt="${esc(d.nom)}">` : `<b>IMG</b><span>${esc(d.nom)}</span>`}</button>`; }));
  return `<h2>Documents</h2><div class="docs">${th.join('')}<label class="doc add">+<span>Photo ou PDF</span><input type="file" accept="image/*,application/pdf" multiple data-up hidden></label></div>`;
}
const wide = () => matchMedia('(min-width:980px)').matches;

// ---------- Affichage ----------
function syncChip() {
  const n = PEND.size + pendingFiles();
  if (!navigator.onLine) return `<span class="sync off"><i></i>Hors ligne${n ? ' · ' + n + ' en attente' : ''}</span>`;
  if (!tokenOk()) return `<button class="sync auth" data-act="login"><i></i>Se connecter${n ? ' · ' + n + ' en attente' : ''}</button>`;
  if (SYNCING) return `<span class="sync pend"><i></i>Synchro…</span>`;
  if (SYNCERR) return `<button class="sync err" data-act="sync"><i></i>Erreur, réessayer</button>`;
  return `<button class="sync${n ? ' pend' : ''}" data-act="sync"><i></i>${n ? n + ' en attente' : lastSync ? 'À jour ' + new Date(lastSync).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}) : 'Synchroniser'}</button>`;
}
const vsw = () => `<div class="vsw">${DB.Vehicules.map(v => `<button class="${S.vi === v.id ? 'on' : ''}" data-veh="${esc(v.id)}">${esc(v.nom_court || v.nom)}</button>`).join('')}</div>`;
function render() {
  if (!DB.Vehicules.length) { welcome(); return; }
  if (!DB.Vehicules.some(v => v.id === S.vi)) S.vi = DB.Vehicules[0].id;
  if ($('wel')) $('wel').remove();
  $('app').style.display = ''; $('tabbar').style.display = ''; $('fab').style.display = '';
  $('side').innerHTML = `<div class="brand">${esc(veh().nom_court || '')}</div><input type="search" id="q2" placeholder="Rechercher" value="${esc(S.q)}" aria-label="Rechercher">` + NAV.map(([k,l]) => `<button class="${S.view === k ? 'on' : ''}" data-view="${k}"><i></i>${l}</button>`).join('') + `<button class="add" data-add="">+ Ajouter</button>`;
  $('tabbar').innerHTML = NAV.map(([k,l]) => `<button class="${S.view === k ? 'on' : ''}" data-view="${k}"><i></i>${l}</button>`).join('');
  renderMain(); renderDet();
}
function renderMain() {
  const bar = `<div class="bar">${S.view === 'search' ? '' : vsw()}${wide() ? '' : `<button class="sbtn" data-view="search" aria-label="Rechercher">⌕</button>`}${syncChip()}</div>`;
  const sb = S.view === 'search' && !wide() ? `<input type="search" class="search" id="q1" placeholder="Rechercher dans tout le carnet" value="${esc(S.q)}" aria-label="Rechercher">` : '';
  $('main').innerHTML = bar + sb + V[S.view]();
}
const refreshChip = () => { const c = document.querySelector('.bar .sync'); if (c) c.outerHTML = syncChip(); };
async function renderDet() {
  const d = $('det'), x = S.sel && find(S.sel.t, S.sel.id);
  if (!x || yes(x.supprime)) { S.sel = null; d.classList.remove('open'); $('dbg').classList.remove('open'); d.innerHTML = ''; return; }
  const key = S.sel.t + x.id;
  d.innerHTML = `<button class="back" data-back>${wide() ? 'Fermer ✕' : '← Retour'}</button>` + D[S.sel.t](x) + `<div id="dd"></div><div class="acts" style="margin-top:28px"><button class="danger" data-act="del">Supprimer</button></div>`;
  d.classList.add('open'); $('dbg').classList.toggle('open', wide());
  const h = await docsHtml(S.sel.t, x);
  if (S.sel && S.sel.t + S.sel.id === key && $('dd')) $('dd').innerHTML = h;
}
function welcome() {
  $('app').style.display = 'none'; $('tabbar').style.display = 'none'; $('fab').style.display = 'none';
  let w = $('wel'); if (!w) { w = document.createElement('div'); w.id = 'wel'; document.body.prepend(w); }
  w.className = 'welcome';
  w.innerHTML = `<img src="car.webp" alt=""><h1>Carnet véhicules</h1><p>${navigator.onLine ? 'Connecte-toi avec ton compte Google pour charger ton carnet.' : 'Pas de réseau. Il faut une connexion pour le premier chargement.'}</p>${navigator.onLine ? `<button class="btn" data-act="login">Se connecter avec Google</button>` : ''}${SYNCERR ? `<p style="color:#ffb6a3">${esc(SYNCERR)}</p>` : ''}`;
}
const toast = t => { const e = $('toast'); e.textContent = t; e.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => e.style.display = 'none', 2200); };
const sel = (t, id) => { S.sel = {t, id}; render(); $('det').scrollTop = 0; };

// ---------- Saisie ----------
const ADD = {
  Journal: ['Intervention', 'réparation, entretien', [...F.Journal.filter(f => f[0] !== 'date'), ['files','Facture, photos (images ou PDF)','file']]],
  km: ['Relevé km', 'mettre à jour le compteur', [['km','Kilométrage au compteur','num']]],
  Diagnostics: ['Diagnostic', 'un bruit, un voyant…', [['titre','Le problème en quelques mots','text'],['symptome','Symptôme','area']]],
  Pieces: ['Pièce', 'à commander', [...F.Pieces, ['files','Facture, photos (images ou PDF)','file']]],
  Echeances: ['Échéance', 'vidange, courroie…', F.Echeances],
  Projets: ['Projet', 'amélioration, montage', [['titre','Nom du projet','text']]]
};
function openAdd(type, pre) {
  const sh = $('sheet'); $('ov').classList.add('open');
  if (!type) { sh.innerHTML = `<h3>Ajouter</h3><div class="types">${Object.entries(ADD).map(([k,[t,s]]) => `<button data-type="${k}"><b>${t}</b><span>${s}</span></button>`).join('')}</div><div class="acts"><button class="btn ghost" data-close>Annuler</button></div>`; sh.querySelector('button').focus(); return; }
  const [t,, fs] = ADD[type], v = veh();
  pre = {km: v.km, dernier_km: v.km, derniere_date: today(), ...(pre || {})};
  sh.innerHTML = `<h3>${t}</h3><form id="fa" data-type="${type}">${fs.map(f => field(f, null, pre)).join('').replace(/ data-edit="[^"]*"/g, '')}<div class="acts"><button class="btn" type="submit">Enregistrer</button><button class="btn ghost" type="button" data-close>Annuler</button></div></form>`;
  const first = sh.querySelector('input,textarea'); if (first) first.focus();
}
const closeAdd = () => $('ov').classList.remove('open');
function setKm(k) { const v = veh(); if (k === '' ) return false; if (v.km !== '' && v.km != null && k < +v.km) { toast('Le km ne peut pas baisser'); return false; } v.km = k; v.km_date = today(); touch('Vehicules', v); return true; }
$('ov').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, ty = f.dataset.type, v = Object.fromEntries(new FormData(f)), fl = f.elements.files ? [...f.elements.files.files] : [];
  delete v.files;
  NUMS.forEach(k => { if (k in v) v[k] = num(v[k]); });
  if (ty === 'km') { if (setKm(v.km)) { toast('Kilométrage mis à jour'); closeAdd(); render(); } return; }
  const r = {id: uid(), vehicule_id: S.vi, supprime: false, ...v};
  if (ty === 'Journal') { r.date = today(); if (r.km !== '' && (veh().km === '' || veh().km == null || r.km > +veh().km)) setKm(r.km); S.view = 'journal'; }
  if (ty === 'Diagnostics') { r.ouvert_le = today(); r.hypothese = r.test = r.resultat = ''; S.view = 'diag'; }
  if (ty === 'Pieces') { r.statut = PS[0]; S.view = 'pieces'; S.segP = 0; }
  if (ty === 'Projets') S.view = 'projets';
  if (ty === 'Echeances') S.view = 'vehicule';
  touch(ty, r);
  if (fl.length) await addFiles(ty, r, fl);
  closeAdd(); toast('Enregistré'); S.sel = {t: ty, id: r.id}; render();
});

// Fichiers : compression des photos puis stockage local, envoi à Drive à la synchro
async function shrink(file) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file), m = 2000, k = Math.min(1, m / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width*k); c.height = Math.round(bmp.height*k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const b = await new Promise(ok => c.toBlob(ok, 'image/jpeg', .82));
    return b && b.size < file.size ? new File([b], file.name.replace(/\.\w+$/, '') + '.jpg', {type:'image/jpeg'}) : file;
  } catch (e) { return file; }
}
async function addFiles(t, r, files) {
  let n = 0;
  for (const f0 of files) {
    if (!/^image\/|pdf$/.test(f0.type)) continue;
    const f = await shrink(f0), d = {id: uid(), element_type: TE[t], element_id: r.id, nom: f.name, type: f.type.includes('pdf') ? 'pdf' : 'image', drive_id: '', ajoute_le: today(), supprime: false};
    await fput(d.id, f); await fput('up:' + d.id, 1);
    touch('Documents', d); n++;
  }
  countPF().then(refreshChip);
  return n;
}
let PF = 0; const pendingFiles = () => PF;
const countPF = () => idb.then(d => new Promise(ok => { const r = d.transaction('f').objectStore('f').getAllKeys(); r.onsuccess = () => { PF = r.result.filter(k => String(k).startsWith('up:')).length; ok(PF); }; r.onerror = () => ok(0); }));

// ---------- Connexion Google ----------
let TOK = null; try { TOK = JSON.parse(localStorage.getItem('carnet.tok') || 'null'); } catch (e) {}
const tokenOk = () => TOK && TOK.exp > Date.now() + 60000;
let tc = null;
window.gisReady = () => {
  tc = google.accounts.oauth2.initTokenClient({client_id: C.clientId, scope: SCOPE, callback: r => {
    if (r.error) { SYNCERR = 'Connexion refusée'; render(); return; }
    TOK = {t: r.access_token, exp: Date.now() + (r.expires_in - 60) * 1000};
    try { localStorage.setItem('carnet.tok', JSON.stringify(TOK)); } catch (e) {}
    SYNCERR = ''; sync();
  }});
};
const login = () => { if (!tc) { toast('Connexion Google indisponible, vérifie le réseau'); return; } tc.requestAccessToken({prompt: TOK ? '' : 'consent'}); };

async function api(url, opt = {}) {
  const r = await fetch(url, {...opt, headers: {Authorization: 'Bearer ' + TOK.t, ...(opt.headers || {})}});
  if (r.status === 401) { TOK = null; localStorage.removeItem('carnet.tok'); throw new Error('auth'); }
  if (!r.ok) throw new Error((await r.text()).slice(0, 300));
  return r.status === 204 ? null : r.json();
}

// ---------- Synchronisation ----------
let SYNCING = false, SYNCERR = '';
const norm = (h, v) => {
  if (DATES.includes(h) && typeof v === 'number') return serialToIso(v);
  if (BOOLS.includes(h)) return yes(v);
  return v ?? '';
};
async function pull() {
  const q = TABS.map(t => 'ranges=' + encodeURIComponent(t + '!A1:Z')).join('&');
  const res = await api(`${SH}/values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
  res.valueRanges.forEach((vr, i) => {
    const t = TABS[i], rows = vr.values || [], hdr = (rows[0] || HDR[t]).map(String);
    SHDR[t] = hdr;
    const local = new Map(DB[t].map(r => [r.id, r])), out = [];
    rows.slice(1).forEach((a, j) => {
      if (!a.some(x => x !== '' && x !== false && x != null)) return;
      const r = {}; hdr.forEach((h, k) => { if (h) r[h] = norm(h, a[k]); });
      if (!r.id) { r.id = uid(); r.modifie_le = now(); PEND.add(t + '|' + r.id); }
      const key = t + '|' + r.id; ROWN[key] = j + 2;
      const l = local.get(r.id);
      out.push(l && PEND.has(key) ? l : r);
      local.delete(r.id);
    });
    local.forEach((r, id) => { if (PEND.has(t + '|' + id)) out.push(r); else delete ROWN[t + '|' + id]; });
    DB[t] = out;
  });
}
const toRow = (t, r) => (SHDR[t] || HDR[t]).map(h => BOOLS.includes(h) ? yes(r[h]) : (r[h] ?? ''));
async function push() {
  const snap = [...PEND].map(k => { const [t, id] = k.split('|'); const r = find(t, id); return r && {k, t, r, m: r.modifie_le}; }).filter(Boolean);
  if (!snap.length) return;
  const upd = snap.filter(x => ROWN[x.k]), add = snap.filter(x => !ROWN[x.k]);
  if (upd.length) await api(`${SH}/values:batchUpdate`, {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({valueInputOption: 'RAW', data: upd.map(x => ({range: `${x.t}!A${ROWN[x.k]}`, values: [toRow(x.t, x.r)]}))})});
  for (const t of TABS) {
    const a = add.filter(x => x.t === t); if (!a.length) continue;
    const res = await api(`${SH}/values/${encodeURIComponent(t + '!A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({values: a.map(x => toRow(t, x.r))})});
    const m = /![A-Z]+(\d+)/.exec(res.updates.updatedRange || ''); if (m) a.forEach((x, i) => ROWN[x.k] = +m[1] + i);
  }
  snap.forEach(x => { if (x.r.modifie_le === x.m) PEND.delete(x.k); });
}
async function folder() {
  let id = localStorage.getItem('carnet.folder'); if (id) return id;
  const q = encodeURIComponent("appProperties has { key='carnet' and value='docs' } and trashed=false");
  const r = await api(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`);
  id = r.files[0] && r.files[0].id;
  if (!id) id = (await api('https://www.googleapis.com/drive/v3/files?fields=id', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name: 'Carnet véhicules - documents', mimeType: 'application/vnd.google-apps.folder', appProperties: {carnet: 'docs'}})})).id;
  localStorage.setItem('carnet.folder', id); return id;
}
async function uploadFiles() {
  const ds = DB.Documents.filter(d => !d.drive_id && !yes(d.supprime));
  for (const d of ds) {
    if (!(await fget('up:' + d.id))) continue;
    const b = await fget(d.id); if (!b) continue;
    const t = ET[d.element_type], el = t && find(t, d.element_id), v = el && DB.Vehicules.find(x => x.id === el.vehicule_id);
    const meta = {name: (v ? (v.nom_court || v.nom) + ' - ' : '') + d.nom, parents: [await folder()]};
    const fd = new FormData();
    fd.append('metadata', new Blob([JSON.stringify(meta)], {type: 'application/json'}));
    fd.append('file', b);
    const r = await api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {method: 'POST', body: fd});
    d.drive_id = r.id; touch('Documents', d);
    const db = await idb; await new Promise(ok => { const tx = db.transaction('f','readwrite'); tx.objectStore('f').delete('up:' + d.id); tx.oncomplete = ok; tx.onerror = ok; });
  }
}
async function sync() {
  await countPF();
  if (SYNCING || !navigator.onLine || !tokenOk()) { refreshChip(); if (!DB.Vehicules.length) welcome(); return; }
  SYNCING = true; SYNCERR = ''; refreshChip();
  try {
    await uploadFiles(); await pull(); await push();
    lastSync = Date.now(); save();
  } catch (e) {
    SYNCERR = e.message === 'auth' ? '' : 'Synchro impossible : ' + e.message;
    console.warn(e);
  }
  SYNCING = false; await countPF();
  if (!$('ov').classList.contains('open') && !document.activeElement.closest('#det')) render(); else refreshChip();
}

// ---------- Export PDF (impression) ----------
function exportPdf() {
  const v = veh(), J = mine('Journal').sort((a,b) => String(a.date).localeCompare(String(b.date)));
  const docs = (t, id) => docsOf(t, id).map(d => d.drive_id ? `<a href="https://drive.google.com/file/d/${encodeURIComponent(d.drive_id)}/view">${esc(d.nom)}</a>` : esc(d.nom)).join(', ');
  const tot = J.reduce((a,j) => a + (+j.cout||0), 0);
  $('print').innerHTML = `<h1>Carnet d'entretien : ${esc(v.nom)}</h1><p>${esc(v.details)} · ${nk(v.km)} km au ${fdy(v.km_date)} · export du ${fdy(today())}</p>
<h2>Échéances</h2><table><tr><th>Échéance</th><th>Intervalle</th><th>Dernière fois</th><th>Prochaine</th></tr>${mine('Echeances').map(e => `<tr><td>${esc(e.titre)}</td><td>${e.type === 'mois' ? esc(e.intervalle) + ' mois' : nk(e.intervalle) + ' km'}</td><td>${fdy(e.derniere_date)}${e.dernier_km !== '' && e.dernier_km != null ? ' · ' + nk(e.dernier_km) + ' km' : ''}</td><td>${esc(echS(e).lab)}</td></tr>`).join('')}</table>
<h2>Historique des interventions</h2><table><tr><th>Date</th><th>Km</th><th>Intervention</th><th class="r">Coût</th><th>Documents</th></tr>${J.map(j => `<tr><td>${fdy(j.date)}</td><td>${nk(j.km)}</td><td>${esc(j.titre)}${j.notes ? '<br><small>' + esc(j.notes) + '</small>' : ''}</td><td class="r">${j.cout ? eur(j.cout) : ''}</td><td>${docs('Journal', j.id)}</td></tr>`).join('')}<tr><td></td><td></td><td><b>Total</b></td><td class="r"><b>${eur(tot)}</b></td><td></td></tr></table>
<h2>Diagnostics</h2>${mine('Diagnostics').map(d => `<p><b>${esc(d.titre)}</b> (ouvert le ${fdy(d.ouvert_le)})</p>${DS.map(([k,l]) => d[k] ? `<p>${l} : ${esc(d[k])}</p>` : '').join('')}${docs('Diagnostics', d.id) ? '<p>Documents : ' + docs('Diagnostics', d.id) + '</p>' : ''}`).join('') || '<p>Aucun.</p>'}
<h2>Pièces</h2><table><tr><th>Pièce</th><th>Référence</th><th>Fournisseur</th><th>Statut</th><th class="r">Prix</th></tr>${mine('Pieces').map(p => `<tr><td>${esc(p.nom)}</td><td>${esc(p.reference)}</td><td>${esc(p.fournisseur)}</td><td>${esc(p.statut || PS[0])}</td><td class="r">${p.prix !== '' && p.prix != null ? eur(p.prix) : ''}</td></tr>`).join('')}</table>
<h2>Projets</h2>${mine('Projets').map(p => `<p><b>${esc(p.titre)}</b> : ${Math.round(pjP(p)*100)} %</p>${steps(p.id).map(s => `<p>${yes(s.fait) ? '☑' : '☐'} ${esc(s.texte)}</p>`).join('')}`).join('') || '<p>Aucun.</p>'}`;
  window.print();
}

// ---------- Confirmation ----------
function confirmBox(txt, ok) {
  const sh = $('sheet'); $('ov').classList.add('open');
  sh.innerHTML = `<h3>${esc(txt)}</h3><p class="meta">L'élément est masqué dans l'appli et marqué « supprimé » dans le Sheet.</p><div class="acts"><button class="danger" id="cfy">Supprimer</button><button class="btn ghost" data-close>Annuler</button></div>`;
  $('cfy').onclick = () => { closeAdd(); ok(); };
}

// ---------- Événements ----------
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return; const ds = b.dataset;
  if (ds.veh) { S.vi = ds.veh; S.sel = null; S.segP = 0; save(); render(); scrollTo(0,0); return; }
  if (ds.view) { S.view = ds.view; S.sel = null; render(); scrollTo(0,0); $('main').scrollTop = 0; if (ds.view === 'search' && $('q1')) $('q1').focus(); return; }
  if (ds.t) { sel(ds.t, ds.id); return; }
  if ('back' in ds) { S.sel = null; render(); return; }
  if ('add' in ds) { openAdd(ds.add); return; }
  if (ds.type) { openAdd(ds.type); return; }
  if ('close' in ds) { closeAdd(); return; }
  if (ds.segp) { S.segP = +ds.segp; render(); return; }
  if (ds.act === 'login') { login(); return; }
  if (ds.act === 'sync') { sync(); return; }
  if (ds.act === 'export') { exportPdf(); return; }
  const x = S.sel && find(S.sel.t, S.sel.id); if (!x) return; const t = S.sel.t;
  if (ds.doc) { openDoc(ds.doc); return; }
  if (ds.ps) { x.statut = PS[+ds.ps]; touch(t, x); toast('Statut : ' + x.statut); render(); return; }
  if (ds.st) { const s = find('Etapes', ds.st); s.fait = !yes(s.fait); touch('Etapes', s); render(); return; }
  if (ds.act === 'addst') { const v = $('nst').value.trim(); if (v) { touch('Etapes', {id: uid(), projet_id: x.id, ordre: steps(x.id).length + 1, texte: v, fait: false, supprime: false}); render(); } return; }
  if (ds.act === 'echdone') { const v = veh(); x.dernier_km = v.km; x.derniere_date = today(); touch(t, x); touch('Journal', {id: uid(), vehicule_id: S.vi, date: today(), km: v.km, titre: x.titre, cout: '', notes: '', supprime: false}); toast('Échéance remise à zéro et notée au journal'); render(); return; }
  if (ds.act === 'mount') { const v = veh(); x.statut = PS[3]; touch(t, x); touch('Journal', {id: uid(), vehicule_id: S.vi, date: today(), km: v.km, titre: x.nom + ' montée', cout: x.prix, notes: x.reference ? 'Réf ' + x.reference : '', supprime: false}); toast('Notée au journal'); render(); return; }
  if (ds.act === 'dg2pc') { openAdd('Pieces'); return; }
  if (ds.act === 'del') { confirmBox('Supprimer « ' + (x.titre || x.nom) + ' » ?', () => { x.supprime = true; touch(t, x); if (t === 'Projets') steps(x.id).forEach(s => { s.supprime = true; touch('Etapes', s); }); S.sel = null; toast('Supprimé'); render(); }); return; }
});
async function openDoc(id) {
  const d = find('Documents', id); if (!d) return; S.vw = d;
  const local = await blobUrl(d.id);
  if (d.type === 'pdf') {
    if (d.drive_id && navigator.onLine) { window.open('https://drive.google.com/file/d/' + encodeURIComponent(d.drive_id) + '/view', '_blank'); return; }
    if (local) { window.open(local, '_blank'); return; }
    toast('PDF disponible une fois en ligne'); return;
  }
  let u = local;
  if (!u && d.drive_id && navigator.onLine && tokenOk()) {
    try { const r = await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(d.drive_id) + '?alt=media', {headers: {Authorization: 'Bearer ' + TOK.t}}); if (r.ok) { const b = await r.blob(); await fput(d.id, b); u = await blobUrl(d.id); } } catch (e) {}
  }
  if (!u) { toast(navigator.onLine ? 'Connecte-toi pour voir cette photo' : 'Photo disponible une fois en ligne'); return; }
  $('vwn').textContent = d.nom; $('vwc').innerHTML = `<img src="${u}" alt="${esc(d.nom)}">`; $('vw').classList.add('open');
}
const closeVw = () => { $('vw').classList.remove('open'); $('vwc').innerHTML = ''; };
$('vwx').onclick = closeVw;
$('vwdel').onclick = () => { if (S.vw) { S.vw.supprime = true; touch('Documents', S.vw); closeVw(); renderDet(); toast('Document supprimé'); } };
$('fab').onclick = () => openAdd('');
$('dbg').onclick = () => { S.sel = null; render(); };
$('ov').addEventListener('click', e => { if (e.target.id === 'ov') closeAdd(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if ($('vw').classList.contains('open')) closeVw(); else if ($('ov').classList.contains('open')) closeAdd(); else if (S.sel) { S.sel = null; render(); } } });
document.addEventListener('change', async e => {
  if (!('up' in e.target.dataset)) return;
  const x = S.sel && find(S.sel.t, S.sel.id); if (!x) return;
  const n = await addFiles(S.sel.t, x, [...e.target.files]); toast(n + ' document' + (n > 1 ? 's' : '') + ' ajouté' + (n > 1 ? 's' : '')); renderDet(); renderMain();
});
document.addEventListener('input', e => {
  if (e.target.id === 'q1' || e.target.id === 'q2') { S.q = e.target.value; if (S.view !== 'search') { S.view = 'search'; S.sel = null; render(); const q = $(e.target.id); q.focus(); q.setSelectionRange(q.value.length, q.value.length); } else { renderMain(); const q = $(e.target.id); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } } return; }
  const k = e.target.dataset.edit, x = S.sel && find(S.sel.t, S.sel.id); if (!k || !x) return;
  let v = e.target.value; if (NUMS.includes(k)) v = num(v);
  x[k] = v; touch(S.sel.t, x);
  if (S.sel.t === 'Diagnostics') { const p = dgP(x); e.target.parentNode.classList.toggle('done', !!String(v).trim()); $('dgr').innerHTML = ring(p,150,7,String(x.resultat ?? '').trim() ? '#8fd3a8' : '#ffb547',Math.round(p*4) + '/4','étapes'); }
  renderMain();
});
addEventListener('online', () => { render(); sync(); });
addEventListener('offline', () => refreshChip());
matchMedia('(min-width:980px)').addEventListener('change', render);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

render(); countPF().then(refreshChip); sync();
}
