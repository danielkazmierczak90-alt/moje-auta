// Moje auta: koszty, terminy płatności, transport, części, zdjęcia i oferty dla klientów.
// Dane w Supabase; dostęp tylko po zalogowaniu i tylko dla adresów z tabeli dostep (reguły w bazie, baza.sql).
const SUPA_URL = 'https://ubephfycwzffrlsqunjl.supabase.co';
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InViZXBoZnljd3pmZnJsc3F1bmpsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcxMDA1MzYsImV4cCI6MjExMjY3NjUzNn0.rnLNZ06VVjpjgnMiwAYHDxkky4LXIkGq_w1-_jVzETs';
const sb = supabase.createClient(SUPA_URL, SUPA_KEY);

const ETAPY = [
  ['kupione', 'Kupione'], ['usa', 'Transport w USA'], ['port_usa', 'W porcie w USA'], ['statek', 'Na statku'],
  ['port_ue', 'W porcie (Gdynia / Rotterdam)'], ['odprawione', 'Odprawione'], ['naprawa', 'W naprawie'],
  ['gotowe', 'Gotowe do sprzedaży'], ['sprzedane', 'Sprzedane'],
];
const NAZWA_ETAPU = Object.fromEntries(ETAPY);
const nrEtapu = e => ETAPY.findIndex(([k]) => k === e);
const GRUPY = { zakup: 'Zakup w USA', transport: 'Transport USA → port', odprawa: 'Cło, akcyza, VAT, odprawa', polska: 'W Polsce', inne: 'Inne' };
const STATUSY_CZESCI = ['do zamówienia', 'zamówiona', 'jest'];
const VAT = 23;

// Armator po prefiksie numeru kontenera i strona śledzenia przesyłki.
const ARMATORZY = {
  MSC: { prefiksy: ['MSCU', 'MEDU', 'MSDU', 'MSMU', 'MSNU', 'MSBU', 'MSZU'], url: n => `https://www.msc.com/en/track-a-shipment?agencyPath=msc&trackingNumber=${n}` },
  Maersk: { prefiksy: ['MAEU', 'MSKU', 'MRKU', 'MRSU', 'MCAU', 'SUDU', 'MCPU', 'MSAU'], url: n => `https://www.maersk.com/tracking/${n}` },
  'Hapag-Lloyd': { prefiksy: ['HLCU', 'HLBU', 'HLXU', 'HAMU', 'UACU', 'UASU'], url: n => `https://www.hapag-lloyd.com/en/online-business/track/track-by-container-solution.html?container=${n}` },
  'CMA CGM': { prefiksy: ['CMAU', 'CGMU', 'APZU', 'APHU', 'ECMU', 'ANNU'], url: n => `https://www.cma-cgm.com/ebusiness/tracking/search?SearchBy=Container&Reference=${n}` },
  ONE: { prefiksy: ['ONEU', 'NYKU', 'MOLU', 'KKFU', 'KKTU'], url: n => `https://ecomm.one-line.com/one-ecom/manage-shipment/cargo-tracking?trakNoParam=${n}&trakNoType=CN` },
};
const armatorZNumeru = nr => Object.keys(ARMATORZY).find(a => ARMATORZY[a].prefiksy.includes((nr || '').trim().toUpperCase().slice(0, 4))) || '';

// ---------- pomocnicze ----------

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = (x, d = 0) => (Number(x) || 0).toLocaleString('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: 'always' });
const dzis = () => new Date().toLocaleDateString('sv-SE');
const dodajDni = (d, n) => { const t = new Date(d + 'T12:00:00'); t.setDate(t.getDate() + n); return t.toLocaleDateString('sv-SE'); };
const dniDo = d => Math.round((new Date(d + 'T12:00:00') - new Date(dzis() + 'T12:00:00')) / 86400000);
const data = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '';
const liczba = v => v === '' || v == null ? null : Number(String(v).replace(',', '.'));
const WALUTA = { USD: '$', EUR: '€', PLN: 'zł' };

function info(tekst) {
  const el = document.createElement('div');
  el.className = 'info'; el.textContent = tekst;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2500);
}
async function sprawdz(zapytanie) {
  const { data: d, error } = await zapytanie;
  if (error) { info('Błąd: ' + error.message); throw error; }
  return d;
}

// ---------- stan i obliczenia ----------

let S = { auta: [], koszty: [], czesci: [], zdjecia: [], cennik: [], ust: {}, filtr: 'aktywne', urle: {}, rodzaj: 'firma' };
try { S.rodzaj = localStorage.getItem('rodzaj') === 'klient' ? 'klient' : 'firma'; } catch {}
// auta na firmę i dla klientów (klient odprawia się sam, Rotterdam) są osobno: lista, liczniki i „do zrobienia”
const dlaKlienta = a => a.rodzaj === 'klient';
const autaRodzaju = () => S.auta.filter(a => (a.rodzaj || 'firma') === S.rodzaj);

// Supabase oddaje najwyżej 1000 wierszy naraz (2026-12-17: 1470 zdjęć – brakowało m.in. zdjęć z Atlantic), więc wczytujemy stronami.
async function wszystkie(zapytanie) {
  const wynik = [];
  for (let od = 0; ; od += 1000) {
    const czesc = await sprawdz(zapytanie().order('id').range(od, od + 999));
    wynik.push(...czesc);
    if (czesc.length < 1000) return wynik;
  }
}

async function wczytaj() {
  const [auta, koszty, czesci, zdjecia, cennik, ust, dokumenty, zapytania] = await Promise.all([
    sprawdz(sb.from('auta').select('*').order('data_zakupu', { ascending: false })),
    wszystkie(() => sb.from('koszty').select('*').order('kolejnosc')),
    wszystkie(() => sb.from('czesci').select('*').order('kolejnosc')),
    wszystkie(() => sb.from('zdjecia').select('*').order('kolejnosc').order('utworzono')),
    sprawdz(sb.from('cennik_czesci').select('*').order('kolejnosc')),
    sprawdz(sb.from('ustawienia').select('*')),
    wszystkie(() => sb.from('dokumenty').select('*').order('utworzono')),
    sprawdz(sb.from('zapytania').select('*').order('utworzono', { ascending: false }).limit(300)),
  ]);
  Object.assign(S, { auta, koszty, czesci, zdjecia, cennik, dokumenty, zapytania, ust: Object.fromEntries(ust.map(u => [u.klucz, u.wartosc])) });
}

const kosztyAuta = id => S.koszty.filter(k => k.auto_id === id);
const czesciAuta = id => S.czesci.filter(c => c.auto_id === id);
const zdjeciaAuta = id => S.zdjecia.filter(z => z.auto_id === id);
const dokumentyAuta = id => (S.dokumenty || []).filter(d => d.auto_id === id);
const kwota = k => k.faktycznie ?? k.plan;
function wPln(k, a) {
  const v = Number(kwota(k)) || 0;
  return k.waluta === 'USD' ? v * (Number(a.kurs_usd) || 0) : k.waluta === 'EUR' ? v * (Number(a.kurs_eur) || 0) : v;
}
// termin płatności: wpisany, a domyślnie: transport – X dni od załadunku (faktura przychodzi po zapakowaniu kontenera),
// cło/VAT/odprawa – dzień przypłynięcia (faktura od razu po przypłynięciu); bez tych dat terminu jeszcze nie ma
// auto na firmę przez Rotterdam: w Holandii tylko cło + odprawa, akcyza po przyjeździe do Polski, VAT przy sprzedaży
const odprawaNl = (k, a) => k.grupa === 'odprawa' && a.rodzaj === 'firma' && a.port_ue === 'ROTTERDAM'
  ? (k.vat ? 'vat' : /akcyz/i.test(k.nazwa || '') ? 'akcyza' : null) : null;
const terminLinii = (k, a) => k.termin
  || (k.grupa === 'transport' && a.data_zaladunku ? dodajDni(a.data_zaladunku, Number(S.ust.termin_transport_dni) || 10) : null)
  || (odprawaNl(k, a) === 'vat' ? null
    : odprawaNl(k, a) === 'akcyza' ? (nrEtapu(a.etap) >= nrEtapu('odprawione') ? dzis() : null)
    : k.grupa === 'odprawa' ? a.eta : null);
const opisTerminu = (k, a) => k.grupa === 'transport' ? 'po załadunku' : odprawaNl(k, a) === 'akcyza' ? 'po przyjeździe do Polski' : 'przy przypłynięciu';

// auta przeniesione z zeszytu: zysk jak w zeszycie (sprzedaż − koszt, bez przeliczania VAT)
const historyczne = a => !!(a.dane && a.dane.historyczne);
const rozliczenieBrutto = a => !!(a.dane && a.dane.rozliczenie === 'brutto');

function naprawa(a) {
  if (dlaKlienta(a)) return { czesci: 0, lakier: 0, blacharz: 0, razem: 0 };
  const czesci = czesciAuta(a.id).reduce((s, c) => s + (Number(c.cena) || 0) * (c.ilosc || 1), 0);
  // auto z zeszytu (dane.historyczne): lakiernik i reszta są w częściach jako kwoty, bez stałego polerowania
  const lakier = (a.lakier_elementy || 0) * (Number(S.ust.lakier_element) || 0) + (historyczne(a) ? 0 : Number(S.ust.polerowanie) || 0);
  return { czesci, lakier, blacharz: Number(a.blacharz) || 0, razem: czesci + lakier + (Number(a.blacharz) || 0) };
}

// naprawa dodana: są części, elementy do lakierowania albo kwota blacharza (samo polerowanie się nie liczy)
const maNaprawe = a => czesciAuta(a.id).length > 0 || (a.lakier_elementy || 0) > 0 || Number(a.blacharz) > 0;

function bilans(a) {
  let zVat = 0, vat = 0, zaplacono = 0;
  for (const k of kosztyAuta(a.id)) {
    const v = wPln(k, a);
    zVat += v; if (k.vat) vat += v; if (k.zaplacono) zaplacono += v;
  }
  const n = naprawa(a);
  // klient prywatny: VAT nie do odliczenia, liczą się całe koszty
  const bezVat = zVat - vat, razemNetto = (dlaKlienta(a) || rozliczenieBrutto(a) ? zVat : bezVat) + n.razem;
  const sprzedaz = Number(a.cena_sprzedazy) || 0;
  // klient prywatny: zysk = ile płaci klient − koszty (bez rozliczania VAT); firma: marża netto ze sprzedaży z VAT 23%
  const przychod = dlaKlienta(a) || rozliczenieBrutto(a) ? sprzedaz : sprzedaz / (1 + VAT / 100);
  return { zVat, vat, bezVat, zaplacono, naprawa: n, razemNetto, marza: sprzedaz ? przychod - razemNetto : null };
}

// Lista „do zrobienia”: płatności (zaległe i na 14 dni), części do zamówienia, przypłynięcia w ciągu 7 dni.
function doZrobienia() {
  const lista = [];
  for (const a of autaRodzaju()) {
    if (a.etap === 'sprzedane') continue;
    const grupy = {};
    for (const k of kosztyAuta(a.id)) {
      const t = terminLinii(k, a);
      if (k.zaplacono || !t || dniDo(t) > 14 || !Number(kwota(k))) continue;
      const g = grupy[k.grupa + t] ||= { typ: 'platnosc', a, t, grupa: k.grupa, pln: 0, czesci: {} };
      g.pln += wPln(k, a);
      g.czesci[k.waluta] = (g.czesci[k.waluta] || 0) + Number(kwota(k) || 0);
    }
    lista.push(...Object.values(grupy));
    const doZam = czesciAuta(a.id).filter(c => c.status === 'do zamówienia');
    const blisko = nrEtapu(a.etap) >= nrEtapu('port_ue') || (a.eta && dniDo(a.eta) <= 21);
    if (doZam.length && blisko) lista.push({ typ: 'czesci', a, t: a.eta || dzis(), ile: doZam.length });
    if (a.eta && nrEtapu(a.etap) < nrEtapu('port_ue') && dniDo(a.eta) <= 7) lista.push({ typ: 'eta', a, t: a.eta });
  }
  return lista.sort((x, y) => x.t.localeCompare(y.t));
}

// ---------- zdjęcia (prywatny kubeł: podpisane adresy na godzinę) ----------

async function urleZdjec(sciezki) {
  const brak = sciezki.filter(s => !S.urle[s]);
  if (brak.length) {
    const { data: d } = await sb.storage.from('zdjecia').createSignedUrls(brak, 3600);
    for (const x of d || []) if (x.signedUrl) S.urle[x.path] = x.signedUrl;
  }
  return sciezki.map(s => S.urle[s] || '');
}
const pierwszeZdjecie = id => zdjeciaAuta(id)[0];

// Zmniejsza zdjęcie do 1600 px (JPEG 0,82), żeby zmieściło się dużo zdjęć w darmowym limicie.
async function zmniejsz(plik) {
  const img = await createImageBitmap(plik);
  const s = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
}

async function wgrajZdjecia(a, pliki) {
  let nr = zdjeciaAuta(a.id).length;
  for (const [i, plik] of [...pliki].entries()) {
    info(`Wgrywam zdjęcie ${i + 1} z ${pliki.length}…`);
    const blob = await zmniejsz(plik);
    const sciezka = `${a.id}/${crypto.randomUUID()}.jpg`;
    const { error } = await sb.storage.from('zdjecia').upload(sciezka, blob, { contentType: 'image/jpeg' });
    if (error) { info('Błąd zdjęcia: ' + error.message); continue; }
    S.zdjecia.push(await sprawdz(sb.from('zdjecia').insert({ auto_id: a.id, sciezka, zrodlo: 'moje', kolejnosc: nr++ }).select().single()));
  }
  info('Zdjęcia wgrane');
}

// ---------- zdjęcia na stronę dla klientów ----------
// Na stronę idzie KOPIA zdjęcia (www/<auto>/<zdjęcie>.jpg): bez paska z numerem IAAI, z lepszym kontrastem, kolorem i ostrością.
// Każda kopia jest skanowana (OCR): zdjęcie z napisami (naklejka z VIN, lot, kartka z numerem) nie trafia na stronę.
// Kandydaci: ⭐ + Atlantic odbiór/załadunek/rozładunek; port USA tylko z ⭐ (tam są głównie zbliżenia naklejek). Reguły w baza.sql.
// Kandydaci na stronę: zdjęcia z aukcji i z Atlantic (także port). Które trafią na stronę i w jakiej kolejności, wybiera Claude
// w serwerze kalkulatora (serwer.py, wybierz_zdjecia_strony): www_kolejnosc 1..n, niewybrane null, www_ocenione = obejrzane.
const kandydatWww = z => z.w_ofercie || z.zrodlo === 'aukcja' || String(z.zrodlo).startsWith('atlantic-');
const naStronie = a => !!a && a.na_stronie && !dlaKlienta(a) && a.etap !== 'sprzedane';
let czytnik = null, przygotowuje = false;
const nieudane = new Set();

function czytnikTekstu() {
  czytnik = czytnik || new Promise((ok, zle) => {
    const sk = document.createElement('script');
    sk.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
    sk.onload = () => ok(Tesseract.createWorker('eng'));
    sk.onerror = () => { czytnik = null; zle(new Error('Nie wczytano OCR')); };
    document.head.appendChild(sk);
  });
  return czytnik;
}

// Napisy na zdjęciu: numer auta (VIN, końcówka VIN, lot) albo ≥ 20 pewnie odczytanych znaków; 0°, 90°, 270° (naklejki bywają obrócone).
// Zwykłe zdjęcie auta daje 0–14 znaków, naklejka z drzwi ok. 220 (test na 48 zdjęciach 2026-12-13).
async function maNapisy(c, a) {
  const w = await czytnikTekstu();
  const numery = [a.vin, a.vin && a.vin.slice(-6), a.lot].filter(x => x && x.length >= 5).map(x => x.toUpperCase());
  for (const kat of [0, 90, 270]) {
    const { data: d } = await w.recognize(c, { rotateRadians: kat * Math.PI / 180 });
    if (numery.some(n => d.text.toUpperCase().replace(/[^A-Z0-9]/g, '').includes(n))) return true;
    const znaki = d.words.filter(x => x.confidence > 60 && /[A-Z0-9]{3,}/i.test(x.text)).map(x => x.text).join('').replace(/[^A-Z0-9]/gi, '').length;
    if (znaki >= 20) return true;
  }
  return false;
}

// Kopia na stronę: IAAI ma na dole pasek z numerem (ok. 2% wysokości) – ucinamy 3% i proporcjonalnie boki (te same proporcje);
// max 1600 px, delikatnie więcej kontrastu i koloru, wyostrzenie.
async function kopiaWww(blob, a, z) {
  const img = await createImageBitmap(blob);
  let sx = 0, sw = img.width, sh = img.height;
  if (z.zrodlo === 'aukcja' && a.aukcja === 'iaai') {
    const d = Math.ceil(sh * 0.03), dw = Math.round(sw * d / sh);
    sh -= d; sx = Math.round(dw / 2); sw -= dw;
  }
  const sk = Math.min(1, 1600 / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * sk); c.height = Math.round(sh * sk);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.filter = 'contrast(1.06) saturate(1.12) brightness(1.03)';
  g.drawImage(img, sx, 0, sw, sh, 0, 0, c.width, c.height);
  g.filter = 'none';
  const obraz = g.getImageData(0, 0, c.width, c.height), p = obraz.data, o = new Uint8ClampedArray(p), W = c.width * 4;
  for (let y = 1; y < c.height - 1; y++) for (let x = 1; x < c.width - 1; x++) {
    const i = y * W + x * 4;
    for (let k = i; k < i + 3; k++) o[k] = p[k] + 0.35 * (p[k] - (p[k - 4] + p[k + 4] + p[k - W] + p[k + W]) / 4);
  }
  obraz.data.set(o); g.putImageData(obraz, 0, 0);
  return c;
}

// Robi brakujące kopie dla aut „Na stronie”, po jednej, aż nic nie zostanie (nowe zdjęcia z Atlantic dochodzą przy następnym otwarciu).
// Dane techniczne na stronę (silnik, napęd, skrzynia, paliwo, nadwozie) z VIN – baza NHTSA (vpic.nhtsa.dot.gov, bez klucza).
// Zapis w auta.dane.spec; na stronę trafia tylko wynik, nigdy VIN. Moc pomijamy: NHTSA podaje ją niedokładnie (Edge ST 315 zamiast 335 KM).
async function specZVin(vin) {
  const d = (await (await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(vin)}?format=json`)).json()).Results[0];
  const cyl = d.EngineCylinders, uklad = /V-Shaped/i.test(d.EngineConfiguration) ? 'V' : /In-Line/i.test(d.EngineConfiguration) ? 'R' : '';
  const elektr = d.ElectrificationLevel || '';
  const paliwo = /BEV|Battery/i.test(elektr) || /Electric/i.test(d.FuelTypePrimary) && !d.DisplacementL ? 'elektryczny'
    : /PHEV|Plug/i.test(elektr) ? 'hybryda plug-in' : /HEV|Hybrid/i.test(elektr) ? 'hybryda' : /Diesel/i.test(d.FuelTypePrimary) ? 'diesel' : /Gasoline/i.test(d.FuelTypePrimary) ? 'benzyna' : '';
  const naped = /AWD|4WD|4x4/i.test(d.DriveType) ? '4x4 (AWD)' : /FWD|Front/i.test(d.DriveType) ? 'na przednie koła' : /RWD|Rear/i.test(d.DriveType) ? 'na tylne koła' : '';
  const nadwozie = /Pickup/i.test(d.BodyClass) ? 'pickup' : /SUV|Sport Utility/i.test(d.BodyClass) ? 'SUV' : /Sedan/i.test(d.BodyClass) ? 'sedan'
    : /Convertible/i.test(d.BodyClass) ? 'kabriolet' : /Coupe/i.test(d.BodyClass) ? 'coupe' : /Hatchback/i.test(d.BodyClass) ? 'hatchback' : /Wagon/i.test(d.BodyClass) ? 'kombi' : '';
  const spec = {
    silnik: d.DisplacementL ? `${Number(d.DisplacementL).toFixed(1)}${cyl ? ` ${uklad}${cyl}` : ''}` : '',
    paliwo, naped, nadwozie,
    skrzynia: /Automatic/i.test(d.TransmissionStyle) ? 'automatyczna' + (d.TransmissionSpeeds ? `, ${d.TransmissionSpeeds} biegów` : '') : /Manual/i.test(d.TransmissionStyle) ? 'manualna' : '',
  };
  return Object.fromEntries(Object.entries(spec).filter(([, v]) => v));
}
async function uzupelnijSpec() {
  for (const a of S.auta.filter(a => naStronie(a) && a.vin && a.vin.length === 17 && !(a.dane && a.dane.spec))) {
    try { await zapiszAuto(a, { dane: { ...(a.dane || {}), spec: await specZVin(a.vin) } }); } catch (e) { console.warn('spec', a.nazwa, e); }
  }
}

async function przygotujStrone(postep = false) {
  if (przygotowuje) return;
  przygotowuje = true;
  const auto = z => S.auta.find(a => a.id === z.auto_id);
  const brak = () => S.zdjecia.filter(z => !z.sciezka_www && !nieudane.has(z.id) && kandydatWww(z) && naStronie(auto(z)));
  try {
    for (let z = brak()[0]; z; z = brak()[0]) {
      const a = auto(z);
      if (postep) info(`Zdjęcia na stronę: zostało ${brak().length}…`);
      try {
        const [url] = await urleZdjec([z.sciezka]);
        const c = await kopiaWww(await (await fetch(url)).blob(), a, z);
        const napisy = await maNapisy(c, a);
        const sciezka = `www/${z.auto_id}/${z.id}.jpg`;
        const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.88));
        const { error } = await sb.storage.from('zdjecia').upload(sciezka, blob, { contentType: 'image/jpeg', upsert: true });
        if (error) throw error;
        await sprawdz(sb.from('zdjecia').update({ sciezka_www: sciezka, www_napisy: napisy }).eq('id', z.id));
        Object.assign(z, { sciezka_www: sciezka, www_napisy: napisy });
      } catch (e) { nieudane.add(z.id); info('Błąd zdjęcia na stronę: ' + (e.message || e)); }
      if (location.hash === '#/auto/' + a.id) rysujZdjecia(a);
    }
    if (postep) info('Zdjęcia na stronę gotowe');
  } finally { przygotowuje = false; }
}

// ---------- widoki ----------

function szkielet(tresc) {
  const h = (w => w === 'auto' ? '' : w)(location.hash.replace(/^#\/?/, '').split('/')[0]);  // strona auta podświetla „Auta”
  const link = (adres, nazwa) => `<a href="#/${adres}" class="${h === adres ? 'on' : ''}">${nazwa}</a>`;
  $('#app').innerHTML = `<header><div class="in"><a href="#/" class="logo">🚗 Moje auta</a>
    <nav>${link('', 'Auta')}${link('transport', 'Transport')}${link('wyniki', 'Wyniki')}${link('zapytania', 'Zapytania' + (otwarteZapytania() ? ` <span class="badge bad">${otwarteZapytania()}</span>` : ''))}${link('ustawienia', 'Ustawienia')}</nav>
    <a href="#/dodaj" class="btn main dodaj">+ Dodaj auto</a></div></header><main>${tresc}</main>`;
}

function widokLogowania(blad = '') {
  $('#app').innerHTML = `<main><form class="box logowanie" id="log">
    <h2>🚗 Moje auta – logowanie</h2>
    <label>E-mail</label><input id="email" type="email" autocomplete="username" required>
    <label style="margin-top:8px">Hasło</label><input id="haslo" type="password" autocomplete="current-password" required>
    <p class="blad">${esc(blad)}</p>
    <button class="main" style="width:100%">Zaloguj</button></form></main>`;
  $('#log').onsubmit = async e => {
    e.preventDefault();
    const { error } = await sb.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#haslo').value });
    if (error) widokLogowania('Zły e-mail lub hasło.'); else start();
  };
}

function pozycjaZadania(z) {
  const a = z.a, kiedy = dniDo(z.t);
  const kl = kiedy < 0 ? 'bad' : kiedy <= 3 ? 'warn' : '';
  const termin = `<span class="badge ${kl}">${kiedy < 0 ? `${-kiedy} dni po terminie` : kiedy === 0 ? 'dziś' : `za ${kiedy} dni`} · ${data(z.t)}</span>`;
  const auto = `<a href="#/auto/${a.id}">${esc(ladnaNazwa(a))}</a>`;
  if (z.typ === 'platnosc') {
    const waluty = Object.entries(z.czesci).map(([w, v]) => `${fmt(v)} ${WALUTA[w]}`).join(' + ');
    return `<li>${termin}<span class="co">${auto}<span class="muted">${GRUPY[z.grupa]}</span></span><span class="kw">${waluty}</span></li>`;
  }
  if (z.typ === 'czesci') return `<li>${termin}<span class="co">${auto}<span class="muted">zamów części (${z.ile})</span></span><span class="kw"></span></li>`;
  return `<li>${termin}<span class="co">${auto}<span class="muted">przypływa do ${a.port_ue === 'ROTTERDAM' ? 'Rotterdamu' : 'Gdyni'}</span></span><span class="kw"></span></li>`;
}

async function widokListy() {
  const wszystkie = autaRodzaju(), kl = S.rodzaj === 'klient';
  const aktywne = wszystkie.filter(a => a.etap !== 'sprzedane');
  const zadania = doZrobienia();
  const platnosci = zadania.filter(z => z.typ === 'platnosc');
  const zalegle = platnosci.filter(z => dniDo(z.t) < 0).reduce((s, z) => s + z.pln, 0);
  const tydzien = platnosci.filter(z => dniDo(z.t) >= 0 && dniDo(z.t) <= 7).reduce((s, z) => s + z.pln, 0);
  // pieniądze na auta w trakcie (same koszty, bez napraw): zapłacone, jeszcze do zapłaty (wszystkie niezapłacone pozycje
  // bez względu na termin), razem; VAT do odliczenia osobno, bo wraca później
  const pieniadze = aktywne.reduce((s, a) => {
    for (const k of kosztyAuta(a.id)) {
      const v = wPln(k, a);
      if (k.zaplacono) s.zaplacone += v; else { s.doZaplaty += v; if (k.vat) s.vatDoZaplaty += v; }
      if (k.vat) s.vat += v;
    }
    return s;
  }, { zaplacone: 0, doZaplaty: 0, vat: 0, vatDoZaplaty: 0 });
  const filtry = [['aktywne', 'W trakcie'], ...ETAPY, ['wszystkie', 'Wszystkie']];
  const auta = wszystkie.filter(a => S.filtr === 'wszystkie' ? true : S.filtr === 'aktywne' ? a.etap !== 'sprzedane' : a.etap === S.filtr);
  const ile = r => S.auta.filter(a => (a.rodzaj || 'firma') === r && a.etap !== 'sprzedane').length;
  szkielet(`
    <div class="chips grupy"><span class="chip ${kl ? '' : 'on'}" data-r="firma">🏢 Na firmę (${ile('firma')})</span><span class="chip ${kl ? 'on' : ''}" data-r="klient">👤 Dla klientów (${ile('klient')})</span></div>
    <div class="sekcja">Płatności</div>
    <div class="grid">
      <div class="stat"><div class="et">${kl ? 'Auta klientów w trakcie' : 'Auta w trakcie'}</div><div class="v">${aktywne.length}</div></div>
      <div class="stat ${zalegle ? 'bad' : 'ok'}"><div class="et">Zaległe płatności</div><div class="v">${fmt(zalegle)} zł</div></div>
      <div class="stat ${tydzien ? 'warn' : 'ok'}"><div class="et">Do zapłaty w 7 dni</div><div class="v">${fmt(tydzien)} zł</div></div>
    </div>
    <div class="sekcja">Pieniądze w autach w trakcie <span>bez napraw</span></div>
    <div class="grid">
      <div class="stat ok"><div class="et">Zapłacone do tej pory</div><div class="v">${fmt(pieniadze.zaplacone)} zł</div></div>
      <div class="stat warn"><div class="et">Jeszcze do zapłaty</div><div class="v">${fmt(pieniadze.doZaplaty)} zł</div></div>
      <div class="stat razem"><div class="et">Razem potrzeba</div><div class="v">${fmt(pieniadze.zaplacone + pieniadze.doZaplaty)} zł</div></div>
      ${kl ? '' : `<div class="stat"><div class="et">VAT do odzyskania</div><div class="v">${fmt(pieniadze.vat)} zł</div>
        <div class="muted small">z tego jeszcze do zapłaty ${fmt(pieniadze.vatDoZaplaty)} zł</div></div>`}
    </div>
    ${bannerAtlantic()}
    <div class="box"><h2>Do zrobienia</h2>${zadania.length ? `<ul class="lista">${zadania.map(pozycjaZadania).join('')}</ul>` : '<p class="muted">Nic pilnego na najbliższe 2 tygodnie.</p>'}</div>
    <div class="sekcja">Auta</div>
    <div class="chips filtry">${filtry.map(([k, n]) => `<span class="chip ${S.filtr === k ? 'on' : ''}" data-f="${k}">${esc(n)}</span>`).join('')}</div>
    ${auta.length ? `<div class="karty">${auta.map(kartaAuta).join('')}</div>` : `<div class="box muted">Brak aut. Dodaj auto przyciskiem „Kupiłem” w panelu na stronie lotu Copart/IAAI albo przez <a href="#/dodaj">+ Dodaj</a>.</div>`}`);
  document.querySelectorAll('.chip[data-f]').forEach(c => c.onclick = () => { S.filtr = c.dataset.f; widokListy(); });
  document.querySelectorAll('[data-sprzedaj]').forEach(btn => btn.onclick = e => { e.preventDefault(); e.stopPropagation(); oznaczSprzedaz(btn.dataset.sprzedaj); });
  document.querySelectorAll('.chip[data-r]').forEach(c => c.onclick = () => {
    S.rodzaj = c.dataset.r;
    try { localStorage.setItem('rodzaj', S.rodzaj); } catch {}
    widokListy();
  });
  const pierwsze = auta.map(a => pierwszeZdjecie(a.id)).filter(Boolean);
  const urle = await urleZdjec(pierwsze.map(z => z.sciezka));
  pierwsze.forEach((z, i) => { const el = document.querySelector(`.karta[data-id="${z.auto_id}"] .foto`); if (el) el.style.backgroundImage = `url("${urle[i]}")`; });
}

// Synchronizacja z portalem Atlantic Express (rozszerzenie zapisuje stan w ustawieniach „atlantic_stan”).
function opisAtlantic() {
  const s = S.ust.atlantic_stan;
  if (!s) return { tekst: 'Jeszcze nie było synchronizacji. Otwórz portal Atlantic Express w Chrome z rozszerzeniem (zalogowany).', zle: false };
  const kiedy = new Date(s.t).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  if (s.ok) return { tekst: `Ostatnio ${kiedy}: zamówień ${s.zamowien}, dopasowanych do aut ${s.dopasowanych}, nowych faktur ${s.fakturDodanych}, nowych zdjęć ${s.zdjecAtlantic || 0}.`, zle: false };
  return { tekst: s.blad === 'sesja-wygasla' ? `Sesja portalu wygasła (${kiedy}). Otwórz portal Atlantic Express w Chrome i zaloguj się – reszta zrobi się sama.`
    : s.blad === 'brak-tokenu' ? `Rozszerzenie nie ma jeszcze połączenia z portalem (${kiedy}). Otwórz portal Atlantic Express w Chrome (zalogowany) – po kilkunastu sekundach ruszy synchronizacja.`
    : `Błąd ${kiedy}: ${s.blad}`, zle: true };
}
function bannerAtlantic() {
  const o = opisAtlantic();
  const stare = S.ust.atlantic_stan && Date.now() - Date.parse(S.ust.atlantic_stan.t) > 24 * 3600000;
  return o.zle || stare ? `<div class="box" style="border-color:var(--warn)"><b>Atlantic Express:</b> ${esc(o.tekst)}${stare && !o.zle ? ' (ponad dobę temu – czy Chrome z rozszerzeniem działa?)' : ''}</div>` : '';
}

// kolor znaczka etapu: w drodze – niebieski, w Polsce / w naprawie – pomarańczowy, gotowe i sprzedane – zielony
const KOLOR_ETAPU = { port_ue: 'warn', odprawione: 'warn', naprawa: 'warn', gotowe: 'ok', sprzedane: 'ok' };

// Sprzedaż prosto z listy: cena i data (obie można pominąć), albo cofnięcie sprzedaży (etap „gotowe”, cena zostaje).
async function oznaczSprzedaz(id) {
  const a = S.auta.find(x => x.id === id);
  if (!a) return;
  if (a.etap === 'sprzedane') {
    if (!confirm(`Cofnąć sprzedaż „${ladnaNazwa(a)}”? Auto wróci do „Gotowe do sprzedaży”.`)) return;
    await zapiszAuto(a, { etap: 'gotowe' });
  } else {
    const cena = prompt(`${ladnaNazwa(a)}\nCena sprzedaży (zł)${rozliczenieBrutto(a) ? ' – umowa KS' : ' – brutto'}. Puste = uzupełnię później:`, a.cena_sprzedazy ?? '');
    if (cena === null) return;
    const dzien = prompt('Data sprzedaży (RRRR-MM-DD). Puste = bez daty:', a.data_sprzedazy || dzis());
    if (dzien === null) return;
    if (dzien.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(dzien.trim())) { info('Zły format daty – wpisz np. 2026-12-13'); return; }
    await zapiszAuto(a, { etap: 'sprzedane', cena_sprzedazy: liczba(cena.replace(/\s/g, '')), data_sprzedazy: dzien.trim() || null });
  }
  info('Zapisano'); widokListy();
}

function kartaAuta(a) {
  const b = bilans(a);
  const eta = a.eta && nrEtapu(a.etap) < nrEtapu('port_ue') ? ` · ETA ${data(a.eta)}` : '';
  const kl = KOLOR_ETAPU[a.etap] || '';
  return `<a class="karta" href="#/auto/${a.id}" data-id="${a.id}"><div class="foto"></div><div class="opis">
    <div class="nazwa">${esc(ladnaNazwa(a))}</div>
    <div><span class="badge ${kl}">${esc(NAZWA_ETAPU[a.etap] || a.etap)}</span> <span class="muted small">${a.port_ue === 'ROTTERDAM' ? 'Rotterdam' : 'Gdynia'}${eta}</span>${a.na_stronie && !dlaKlienta(a) ? ' <span class="badge" title="Na stronie dla klientów">🌐 na stronie</span>' : ''}</div>
    ${dlaKlienta(a) ? `${a.klient ? `<div class="small">👤 ${esc(a.klient)}</div>` : ''}<div class="kwota"><span>Koszty</span><b>${fmt(b.zVat)} zł</b></div>`
                    : `<div class="kwota"><span>Pod domem, brutto</span><b>${fmt(b.zVat)} zł</b></div>${maNaprawe(a)
                        ? `<div class="kwota"><span>Naprawiony, brutto</span><b>${fmt(b.zVat + b.naprawa.razem)} zł</b></div>` : ''}`}
    ${b.marza != null ? `<div class="small">${dlaKlienta(a) ? 'Klient płaci' : rozliczenieBrutto(a) ? 'Umowa KS' : 'Sprzedaż'} ${fmt(a.cena_sprzedazy)} zł · ${dlaKlienta(a) || rozliczenieBrutto(a) ? 'zysk' : 'marża'} <b class="${b.marza >= 0 ? 'plus' : 'minus'}">${fmt(b.marza)} zł</b></div>` : ''}
    <div class="row" style="margin-top:2px"><button class="mini ${a.etap === 'sprzedane' ? '' : 'sprzedaj'}" data-sprzedaj="${a.id}">${a.etap === 'sprzedane' ? '↩ Cofnij sprzedaż' : 'Sprzedane ✓'}</button>
      ${a.etap === 'sprzedane' ? `<span class="muted small">${a.data_sprzedazy ? 'sprzedane ' + data(a.data_sprzedazy) : 'bez daty sprzedaży'}</span>` : ''}</div>
  </div></a>`;
}

// ---------- transport: auta w drodze jak na stronie głównej Atlantic Express (zdjęcie, dane, etapy z datami) ----------

// Etapy z portalu Atlantic (dane.atlantic.etapy: { nazwa: { f: faktyczna, p: planowana } }); bez danych z portalu
// daty bierzemy z pól auta (zakup, załadunek, ETA), a zaliczenie etapu z etapu ustawionego przy aucie.
function etapyTransportu(a) {
  const at = (a.dane && a.dane.atlantic) || {}, e = at.etapy || {};
  const nr = nrEtapu(a.etap);
  const port = a.port_ue === 'ROTTERDAM' ? 'Rotterdam' : 'Gdynia';
  const zPortalu = Object.keys(e).length > 0;
  // z portalu: etap zaliczony tylko z faktyczną datą; bez portalu: według etapu auta
  const krok = (nazwa, klucze, etap, zapas = null) => {
    const k = klucze.find(x => e[x]), d = k ? e[k] : {};
    const f = d.f || null, p = d.p || zapas;
    const zrobione = !!f || (!zPortalu && nr >= nrEtapu(etap));
    return { nazwa, data: f || p, faktyczna: !!f || (zrobione && !!p), zrobione };
  };
  return [
    { nazwa: 'Kupione', data: (e.new && e.new.f) || a.data_zakupu, faktyczna: true, zrobione: true },
    krok('Odebrane z aukcji', ['picked_up'], 'usa'),
    krok('W porcie w USA', ['received'], 'port_usa'),
    krok('Załadowane', ['loaded', 'loading'], 'statek', a.data_zaladunku),
    krok('Wypłynęło', ['sailed'], 'port_ue'),
    krok(`W porcie ${port}`, ['arrived'], 'port_ue', a.eta),
  ];
}

async function widokTransportu() {
  // w drodze: od zakupu do przypłynięcia (obie grupy, auta klientów oznaczone)
  const auta = S.auta.filter(a => nrEtapu(a.etap) <= nrEtapu('port_ue'))
    .sort((x, y) => (x.eta || '9999').localeCompare(y.eta || '9999') || (x.data_zakupu || '').localeCompare(y.data_zakupu || ''));
  const wiersz = a => {
    const at = (a.dane && a.dane.atlantic) || {}, kroki = etapyTransportu(a);
    const ostatni = kroki.map(k => k.zrobione).lastIndexOf(true);
    const nr = (a.kontener || '').trim().toUpperCase(), arm = a.armator || armatorZNumeru(nr);
    const eta = a.eta ? dniDo(a.eta) : null;
    return `<div class="tr-wiersz" data-id="${a.id}">
      <a class="tr-foto" href="#/auto/${a.id}"></a>
      <div class="tr-dane">
        <a href="#/auto/${a.id}" class="nazwa">${esc(ladnaNazwa(a))}</a> ${dlaKlienta(a) ? `<span class="badge">👤 ${esc(a.klient || 'klient')}</span>` : ''}
        <div class="muted small">${a.vin ? `VIN ${esc(a.vin)}` : ''}${a.lot ? ` · lot ${esc(a.lot)}` : ''}${at.nr ? ` · zam. ${esc(at.nr)}` : ''}</div>
        <div class="small">${esc(a.placowka || '')}${a.port_usa ? ` → ${esc(a.port_usa)}` : ''} → <b>${a.port_ue === 'ROTTERDAM' ? 'Rotterdam' : 'Gdynia'}</b></div>
        <div class="small">${nr ? `📦 ${arm ? `<a href="${esc(ARMATORZY[arm].url(encodeURIComponent(nr)))}" target="_blank" rel="noopener">${esc(nr)}</a> · ${esc(arm)}` : esc(nr)}` : '<span class="muted">📦 brak kontenera</span>'}${at.statek ? ` · 🚢 ${esc(at.statek)}` : ''}</div>
        ${eta != null && nrEtapu(a.etap) < nrEtapu('port_ue') ? `<div class="small">Przypłynie <b>${data(a.eta)}</b> <span class="muted">(${eta > 0 ? `za ${eta} dni` : eta === 0 ? 'dziś' : `${-eta} dni temu`})</span></div>` : ''}
      </div>
      <ol class="tr-etapy">${kroki.map((k, i) => `<li class="${k.zrobione ? 'ok' : ''} ${i === ostatni ? 'teraz' : ''}">
        <span class="kropka"></span><span class="n">${k.nazwa}</span>
        <span class="d ${k.faktyczna ? '' : 'plan'}">${k.data ? data(k.data) + (k.faktyczna ? '' : ' plan.') : '—'}</span></li>`).join('')}</ol>
    </div>`;
  };
  const synchro = opisAtlantic();
  szkielet(`<div class="box"><h2>Transport – auta w drodze (${auta.length})</h2>
      <p class="muted small">Daty z portalu Atlantic Express: <b>pogrubione</b> to faktyczne, szare „plan.” to przewidywane. ${esc(synchro.tekst)}</p></div>
    ${auta.length ? `<div class="box tr-lista">${auta.map(wiersz).join('')}</div>` : '<div class="box muted">Żadne auto nie jest w drodze.</div>'}`);
  const pierwsze = auta.map(a => pierwszeZdjecie(a.id)).filter(Boolean);
  const urle = await urleZdjec(pierwsze.map(z => z.sciezka));
  pierwsze.forEach((z, i) => { const el = document.querySelector(`.tr-wiersz[data-id="${z.auto_id}"] .tr-foto`); if (el) el.style.backgroundImage = `url("${urle[i]}")`; });
}

// ---------- wyniki: sprzedane auta, marże, czas od zakupu do sprzedaży, pieniądze w autach w trakcie ----------

const rokWyniku = a => (a.data_sprzedazy || a.data_zakupu || '').slice(0, 4);

function widokWynikow() {
  const kl = S.rodzaj === 'klient', auta = autaRodzaju();
  const lata = [...new Set(auta.filter(a => a.etap === 'sprzedane').map(rokWyniku).filter(Boolean))].sort().reverse();
  if (S.rokWynikow === undefined) S.rokWynikow = String(new Date().getFullYear());
  if (S.rokWynikow && !lata.includes(S.rokWynikow)) lata.unshift(S.rokWynikow);
  const bezDaty = auta.filter(a => a.etap === 'sprzedane' && !a.data_sprzedazy && (!S.rokWynikow || rokWyniku(a) === S.rokWynikow)).length;
  const sprzedane = auta.filter(a => a.etap === 'sprzedane' && (!S.rokWynikow || rokWyniku(a) === S.rokWynikow)).map(a => {
    const b = bilans(a);
    return { a, b, dni: a.data_sprzedazy ? Math.round((new Date(a.data_sprzedazy) - new Date(a.data_zakupu)) / 86400000) : null,
             proc: b.marza != null && b.razemNetto ? b.marza / b.razemNetto * 100 : null };
  }).sort((x, y) => (y.a.data_sprzedazy || '').localeCompare(x.a.data_sprzedazy || ''));
  const wTrakcie = auta.filter(a => a.etap !== 'sprzedane').map(a => ({ a, b: bilans(a), dni: -dniDo(a.data_zakupu) }));
  const ks = sprzedane.length > 0 && sprzedane.some(x => rozliczenieBrutto(x.a));  // umowy KS: zysk brutto, nie marża netto
  const zMarza = sprzedane.filter(x => x.b.marza != null), zDniami = sprzedane.filter(x => x.dni != null);
  const suma = zMarza.reduce((s, x) => s + x.b.marza, 0);
  const srednia = (l, f) => l.length ? l.reduce((s, x) => s + f(x), 0) / l.length : null;
  const sr = srednia(zMarza, x => x.b.marza), srProc = srednia(zMarza.filter(x => x.proc != null), x => x.proc), srDni = srednia(zDniami, x => x.dni);
  const mies = {};  // sprzedaż po miesiącach
  for (const x of zMarza) { const m = (x.a.data_sprzedazy || '').slice(0, 7) || 'bez daty'; (mies[m] ||= { ile: 0, zysk: 0 }); mies[m].ile++; mies[m].zysk += x.b.marza; }
  const kafel = (t, v, k = '') => `<div class="stat"><div class="muted small">${t}</div><div class="v ${k}">${v}</div></div>`;
  const nazwaMies = m => m === 'bez daty' ? m : new Date(m + '-15').toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' });
  const zl = v => v == null ? '—' : fmt(v) + ' zł';
  szkielet(`
    <div class="chips" style="margin-bottom:8px"><span class="chip ${kl ? '' : 'on'}" data-r="firma">🏢 Na firmę</span><span class="chip ${kl ? 'on' : ''}" data-r="klient">👤 Dla klientów</span></div>
    <div class="chips" style="margin-bottom:6px">${lata.map(r => `<span class="chip ${S.rokWynikow === r ? 'on' : ''}" data-rok="${r}">${r}</span>`).join('')}<span class="chip ${S.rokWynikow ? '' : 'on'}" data-rok="">Wszystkie lata</span></div>
    ${bezDaty ? `<p class="muted small" style="margin:0 0 12px">${bezDaty} ${bezDaty === 1 ? 'auto' : 'aut'} bez daty sprzedaży liczę według roku zakupu – dopisz datę przy aucie (przycisk „Sprzedane ✓” na liście albo pole „Data sprzedaży”).</p>` : ''}
    <div class="grid" style="margin-bottom:14px">
      ${kafel(S.rokWynikow ? `Sprzedanych aut w ${S.rokWynikow}` : 'Sprzedanych aut', sprzedane.length)}
      ${kafel(kl || ks ? 'Zysk razem' : 'Marża netto razem', zl(zMarza.length ? suma : null), suma >= 0 ? 'plus' : 'minus')}
      ${kafel(kl || ks ? 'Średni zysk na aucie' : 'Średnia marża na aucie', zl(sr))}
      ${kafel(kl || ks ? 'Średni zysk %' : 'Średnia marża %', srProc == null ? '—' : fmt(srProc, 1) + ' %')}
      ${kafel('Średnio od zakupu do sprzedaży', srDni == null ? '—' : fmt(srDni) + ' dni')}
      ${kafel('Auta w trakcie', wTrakcie.length)}
      ${kafel('Zapłacone za auta w trakcie', zl(wTrakcie.reduce((s, x) => s + x.b.zaplacono, 0)))}
      ${kafel('Pełny koszt aut w trakcie', zl(wTrakcie.reduce((s, x) => s + x.b.zVat + x.b.naprawa.razem, 0)))}
    </div>
    <div class="box"><h2>Sprzedane auta</h2>${sprzedane.length ? `<div class="tab"><table>
      <tr><th>Auto</th><th>Zakup</th><th>Sprzedaż</th><th class="n">Dni</th><th class="n">Koszt${kl || ks ? '' : ' netto'}</th><th class="n">${kl ? 'Klient zapłacił' : ks ? 'Sprzedaż' : 'Sprzedaż brutto'}</th><th class="n">${kl || ks ? 'Zysk' : 'Marża'}</th><th class="n">%</th></tr>
      ${sprzedane.map(x => `<tr><td><a href="#/auto/${x.a.id}">${esc(ladnaNazwa(x.a))}</a></td><td>${data(x.a.data_zakupu)}</td><td>${data(x.a.data_sprzedazy) || '<span class="muted">brak daty</span>'}</td>
        <td class="n">${x.dni ?? ''}</td><td class="n">${fmt(x.b.razemNetto)}${rozliczenieBrutto(x.a) ? ' <span class="badge" title="Umowa kupna-sprzedaży: kwoty brutto">KS</span>' : ''}</td><td class="n">${x.a.cena_sprzedazy ? fmt(x.a.cena_sprzedazy) : '—'}</td>
        <td class="n ${x.b.marza >= 0 ? 'plus' : 'minus'}">${x.b.marza != null ? fmt(x.b.marza) : '—'}</td><td class="n">${x.proc != null ? fmt(x.proc, 1) : ''}</td></tr>`).join('')}
    </table></div>` : '<p class="muted small">Jeszcze nic nie sprzedano. Auto trafia tu po ustawieniu etapu „Sprzedane” (z ceną i datą sprzedaży).</p>'}</div>
    ${Object.keys(mies).length ? `<div class="box"><h2>Po miesiącach</h2><div class="tab"><table><tr><th>Miesiąc</th><th class="n">Aut</th><th class="n">${kl ? 'Zysk' : 'Marża'}</th></tr>
      ${Object.entries(mies).sort((x, y) => y[0].localeCompare(x[0])).map(([m, v]) => `<tr><td>${nazwaMies(m)}</td><td class="n">${v.ile}</td><td class="n ${v.zysk >= 0 ? 'plus' : 'minus'}">${fmt(v.zysk)}</td></tr>`).join('')}</table></div></div>` : ''}
    <div class="box"><h2>Auta w trakcie</h2>${wTrakcie.length ? `<div class="tab"><table>
      <tr><th>Auto</th><th>Etap</th><th class="n">Dni od zakupu</th><th class="n">Zapłacono</th><th class="n">Pełny koszt${kl ? '' : ' z naprawą'}</th></tr>
      ${wTrakcie.sort((x, y) => y.dni - x.dni).map(x => `<tr><td><a href="#/auto/${x.a.id}">${esc(ladnaNazwa(x.a))}</a></td><td>${esc(NAZWA_ETAPU[x.a.etap] || x.a.etap)}</td>
        <td class="n">${x.dni}</td><td class="n">${fmt(x.b.zaplacono)}</td><td class="n">${fmt(x.b.zVat + x.b.naprawa.razem)}</td></tr>`).join('')}
    </table></div>` : '<p class="muted small">Brak.</p>'}</div>`);
  document.querySelectorAll('.chip[data-r]').forEach(c => c.onclick = () => {
    S.rodzaj = c.dataset.r;
    try { localStorage.setItem('rodzaj', S.rodzaj); } catch {}
    widokWynikow();
  });
  document.querySelectorAll('.chip[data-rok]').forEach(c => c.onclick = () => { S.rokWynikow = c.dataset.rok; widokWynikow(); });
}

// ---------- auto ----------

async function zapiszAuto(a, zmiany) {
  Object.assign(a, zmiany);
  await sprawdz(sb.from('auta').update(zmiany).eq('id', a.id));
}

function widokAuta(id) {
  const a = S.auta.find(x => x.id === id);
  if (!a) { szkielet('<div class="box">Nie ma takiego auta. <a href="#/">Wróć do listy</a></div>'); return; }
  S.rodzaj = a.rodzaj || 'firma';  // powrót do listy: ta sama grupa (firma / klienci)
  try { localStorage.setItem('rodzaj', S.rodzaj); } catch {}
  const pole = (k, etykieta, typ = 'text', dod = '') => `<div><label>${etykieta}</label><input data-a="${k}" type="${typ}" value="${esc(a[k] ?? '')}" ${dod}></div>`;
  const arm = a.armator || armatorZNumeru(a.kontener);
  szkielet(`
    <div class="box glowa">
      <div class="foto" id="glFoto"></div>
      <div>
        <h2 class="tytul-auta">${esc(ladnaNazwa(a))}</h2>
        <div class="muted small">${a.vin ? `VIN ${esc(a.vin)} · ` : ''}${a.lot ? `${esc((a.aukcja || '').toUpperCase())} lot ${esc(a.lot)} · ` : ''}kupione ${data(a.data_zakupu)}${a.link ? ` · <a href="${esc(a.link)}" target="_blank" rel="noopener">strona aukcji ↗</a>` : ''}</div>
        <div class="pola" style="margin-top:10px">
          <div><label>Etap</label><select data-a="etap">${ETAPY.map(([k, n]) => `<option value="${k}" ${a.etap === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
          <div><label>Port w Europie</label><select data-a="port_ue"><option value="GDYNIA">Gdynia</option><option value="ROTTERDAM" ${a.port_ue === 'ROTTERDAM' ? 'selected' : ''}>Rotterdam</option></select></div>
          ${dlaKlienta(a) ? '' : `<div><label>Sprzedaż</label><select id="umowa"><option value="vat">faktura VAT (marża netto)</option><option value="brutto" ${rozliczenieBrutto(a) ? 'selected' : ''}>umowa KS (brutto)</option></select></div>`}
          <div><label>Kupione</label><select data-a="rodzaj"><option value="firma">na firmę</option><option value="klient" ${dlaKlienta(a) ? 'selected' : ''}>dla klienta (prywatnie)</option></select></div>
          ${dlaKlienta(a) ? pole('klient', 'Klient (imię, telefon)') : ''}
        </div>
        <div class="row" style="margin-top:12px"><button class="main" id="oferta" style="${dlaKlienta(a) ? 'display:none' : ''}">Post / oferta na Facebooka</button><button id="linkKlienta" title="Prywatna strona z tym autem dla klienta: etapy transportu i zdjęcia (bez kosztów)">🔗 Link dla klienta</button><button class="bad" id="usun">Usuń auto</button>
          ${dlaKlienta(a) ? '' : `<label class="small" title="Pokazuj auto na stronie dla klientów (bez VIN, lotu i kosztów)"><input type="checkbox" data-a="na_stronie" ${a.na_stronie ? 'checked' : ''}> Na stronie dla klientów</label>
          <label class="small" title="Na stronie auto ma znaczek „Rezerwacja”"><input type="checkbox" data-a="zarezerwowane" ${a.zarezerwowane ? 'checked' : ''}> Zarezerwowane</label>`}</div>
        <div id="linkBox" class="small" style="margin-top:10px"></div>
      </div>
    </div>
    <div class="box"><h2>Podsumowanie</h2><div class="podsum" id="podsum"></div>
      <div class="pola" style="margin-top:10px">${dlaKlienta(a) ? pole('cena_sprzedazy', 'Klient płaci łącznie (zł)', 'number', 'step="500"') + pole('data_sprzedazy', 'Data rozliczenia', 'date')
        : pole('cena_sprzedazy', rozliczenieBrutto(a) ? 'Cena sprzedaży – umowa KS (zł)' : 'Cena sprzedaży brutto, faktura VAT (zł)', 'number', 'step="500" title="Na stronie dla klientów: cena „na gotowo”"') + pole('data_sprzedazy', 'Data sprzedaży', 'date')
          + pole('cena_do_naprawy', 'Cena „do naprawy” na stronę (zł)', 'number', 'step="500" title="Auto w stanie z aukcji, odprawione. Puste = na stronie tylko cena na gotowo"')}</div>
      ${dlaKlienta(a) ? '<p class="muted small">Auto klienta: cło, VAT i odprawę oraz akcyzę wpisujesz ręcznie w kosztach (kwoty z odprawy i z urzędu).</p>' : ''}</div>
    <div class="box"><h2>Transport</h2><div class="pola">
      ${pole('kontener', 'Numer kontenera')}
      <div><label>Armator</label><select data-a="armator"><option value="">— wybierz —</option>${Object.keys(ARMATORZY).map(n => `<option ${arm === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      ${pole('data_zaladunku', 'Data załadunku', 'date')}${pole('eta', 'Przypłynięcie (ETA)', 'date')}
      </div><div id="sledz" class="small" style="margin-top:8px"></div></div>
    <div class="box"><h2>Koszty</h2><div class="tab" id="koszty"></div>
      <div class="row" style="margin-top:8px"><select id="grupaKosztu" style="width:auto" title="Do której grupy dodać koszt">${Object.entries(GRUPY).map(([x, n]) => `<option value="${x}" ${x === 'inne' ? 'selected' : ''}>${n}</option>`).join('')}</select><button id="dodajKoszt">+ Dodaj koszt</button>
      <span class="muted small">Kurs: 1 $ = <input data-a="kurs_usd" type="number" step="0.0001" value="${esc(a.kurs_usd ?? '')}" style="width:90px;display:inline-block"> zł · 1 € = <input data-a="kurs_eur" type="number" step="0.0001" value="${esc(a.kurs_eur ?? '')}" style="width:90px;display:inline-block"> zł${a.dane && a.dane.kurs_z_dnia ? ` · NBP z ${data(a.dane.kurs_z_dnia)} (dzień zakupu) + 2 gr` : ''}</span></div></div>
    <div class="box" style="${dlaKlienta(a) ? 'display:none' : ''}"><h2>Części i naprawa</h2><div class="tab" id="czesci"></div>
      <div class="row" style="margin-top:8px">
        <input id="nowaCzesc" list="cennikLista" placeholder="Część z cennika albo własna nazwa" style="flex:1;min-width:200px">
        <datalist id="cennikLista">${S.cennik.filter(c => !c.zestaw).map(c => `<option value="${esc(c.nazwa)}">${fmt(c.cena)} zł</option>`).join('')}</datalist>
        <button id="dodajCzesc">+ Dodaj</button><button id="dodajZestaw" title="Pozycje doliczane do każdego auta (dół cennika)">+ Zestaw stały</button>
      </div>
      <div class="pola" style="margin-top:10px">${pole('lakier_elementy', `Elementy do lakierowania (× ${fmt(S.ust.lakier_element)} zł)`, 'number', 'min="0"')}${pole('blacharz', 'Blacharz (zł)', 'number', 'min="0" step="100"')}</div>
      <div id="sumaNaprawy" class="small" style="margin-top:8px"></div></div>
    <div class="box"><h2>Zdjęcia</h2><div class="zdjecia" id="zdjecia"></div>
      <div class="row" style="margin-top:10px"><label class="btn" style="margin:0;color:var(--text);font-size:15px">+ Dodaj zdjęcia<input id="pliki" type="file" accept="image/*" multiple hidden></label>
      <span class="muted small">Kliknij ☆, żeby dodać zdjęcie do oferty dla klienta (⭐ = w ofercie). Pierwsze zdjęcie jest główne.</span></div></div>
    <div class="box"><h2>Dokumenty</h2><div id="dokStan" class="chips" style="margin-bottom:8px"></div><div class="tab" id="dokumenty"></div>
      <div class="row" style="margin-top:10px"><select id="dokRodzaj" style="width:auto">${Object.entries(RODZAJE_DOK).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select>
      <label class="btn" style="margin:0;color:var(--text);font-size:15px">+ Dodaj dokument<input id="dokPliki" type="file" accept="application/pdf,image/*,.doc,.docx,.xls,.xlsx" multiple hidden></label>
      <span class="muted small">PDF albo zdjęcie dokumentu (np. z telefonu).</span></div></div>
    <div class="box"><h2>Dane auta</h2><div class="pola">
      ${pole('nazwa', 'Nazwa')}${pole('vin', 'VIN')}${pole('rok', 'Rocznik', 'number')}${pole('przebieg_km', 'Przebieg (km)', 'number')}
      ${pole('uszkodzenie', 'Uszkodzenie')}${pole('stan_auta', 'Stan (odpala / jeździ)')}${pole('placowka', 'Placówka w USA')}${pole('port_usa', 'Port w USA')}
      ${pole('data_zakupu', 'Data zakupu', 'date')}${pole('link', 'Link do aukcji')}</div>
      <label style="margin-top:10px">Notatka</label><textarea data-a="notatka" rows="3">${esc(a.notatka || '')}</textarea>
      ${dlaKlienta(a) ? '' : `<label style="margin-top:10px" title="Okienko „Wyposażenie” na stronie auta. Linia zakończona dwukropkiem = nazwa grupy, pod nią pozycje, po jednej w linii.">Wyposażenie na stronę (grupa zakończona „:”, pod nią pozycje po jednej w linii)</label><textarea data-a="wyposazenie" rows="12" placeholder="Bezpieczeństwo:&#10;asystent martwego pola&#10;kamera cofania&#10;&#10;Komfort:&#10;podgrzewane fotele">${esc(a.wyposazenie || '')}</textarea>`}</div>`);

  document.querySelectorAll('[data-a]').forEach(el => el.onchange = async () => {
    const k = el.dataset.a;
    let v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? liczba(el.value) : el.value.trim() || null;
    if (['lakier_elementy', 'blacharz'].includes(k)) v = v ?? 0;
    const zmiany = { [k]: v };
    if (k === 'kontener' && v && !a.armator && armatorZNumeru(v)) zmiany.armator = armatorZNumeru(v);
    if (k === 'nazwa' && !v) return;
    await zapiszAuto(a, zmiany);
    if (k === 'rodzaj') { widokAuta(a.id); return; }  // inny układ (bez części, inne podsumowanie)
    if (k === 'na_stronie') { rysujZdjecia(a); if (v) { przygotujStrone(true); uzupelnijSpec(); } }
    if (k === 'kontener' || k === 'armator') { const s = document.querySelector('[data-a="armator"]'); s.value = a.armator || ''; }
    odswiezAuto(a);
  });
  $('#usun').onclick = async () => {
    if (!confirm(`Usunąć „${a.nazwa}” razem z kosztami, częściami i zdjęciami? Tego nie da się cofnąć.`)) return;
    const sciezki = zdjeciaAuta(a.id).flatMap(z => [z.sciezka, z.sciezka_www].filter(Boolean)), dok = dokumentyAuta(a.id).map(d => d.sciezka);
    if (sciezki.length) await sb.storage.from('zdjecia').remove(sciezki);
    if (dok.length) await sb.storage.from('dokumenty').remove(dok);
    await sprawdz(sb.from('auta').delete().eq('id', a.id));
    S.auta = S.auta.filter(x => x !== a);
    location.hash = '#/';
  };
  $('#oferta').onclick = () => oknoOferty(a);
  $('#linkKlienta').onclick = () => linkKlienta(a);
  if (a.klient_kod) linkKlienta(a);
  if ($('#umowa')) $('#umowa').onchange = async e => {  // sposób sprzedaży zapisany w dane.rozliczenie
    const dane = { ...(a.dane || {}) };
    if (e.target.value === 'brutto') dane.rozliczenie = 'brutto'; else delete dane.rozliczenie;
    await zapiszAuto(a, { dane });
    widokAuta(a.id);
  };
  $('#dodajKoszt').onclick = async () => {
    const k = await sprawdz(sb.from('koszty').insert({ auto_id: a.id, grupa: $('#grupaKosztu').value, nazwa: 'Nowy koszt', waluta: 'PLN', plan: 0, kolejnosc: kosztyAuta(a.id).length + 100 }).select().single());
    S.koszty.push(k); odswiezAuto(a);
  };
  $('#dodajCzesc').onclick = async () => {
    const nazwa = $('#nowaCzesc').value.trim();
    if (!nazwa) return;
    const z = S.cennik.find(c => c.nazwa.toLowerCase() === nazwa.toLowerCase());
    await dodajCzesci(a, [{ nazwa: z ? z.nazwa : nazwa, cena: z ? z.cena : 0 }]);
    $('#nowaCzesc').value = '';
  };
  $('#dodajZestaw').onclick = () => dodajCzesci(a, S.cennik.filter(c => c.zestaw).map(c => ({ nazwa: c.nazwa, cena: c.cena, zestaw: true })));
  $('#pliki').onchange = async e => { await wgrajZdjecia(a, e.target.files); e.target.value = ''; rysujZdjecia(a); };
  $('#dokPliki').onchange = async e => { await wgrajDokumenty(a, e.target.files, $('#dokRodzaj').value); e.target.value = ''; rysujDokumenty(a); };
  odswiezAuto(a);
  rysujZdjecia(a);
  rysujDokumenty(a);
}

// ---------- link dla klienta: fordyzusa.com/moje-auto/#<kod> + PIN (dane: funkcja auto_klienta w bazie, bez kosztów) ----------

const STRONA_KLIENTA = 'https://fordyzusa.com/moje-auto/#';
const losowyKod = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const losowyPin = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');

async function linkKlienta(a, nowy = false) {
  const box = $('#linkBox');
  if (!a.klient_kod || nowy) await zapiszAuto(a, { klient_kod: losowyKod(), klient_pin: losowyPin() });
  const link = STRONA_KLIENTA + a.klient_kod;
  box.innerHTML = `<div class="row" style="align-items:center;gap:8px">
      <input readonly value="${esc(link)}" style="flex:1;min-width:220px" onclick="this.select()">
      <button id="kopiujLink">Kopiuj link</button><span>PIN: <b style="font-size:17px;letter-spacing:2px">${esc(a.klient_pin)}</b></span>
      <a href="${esc(link)}" target="_blank" rel="noopener">otwórz ↗</a>
      <button id="nowyLink" title="Stary link i PIN przestaną działać">Nowy link</button><button id="wylaczLink" class="bad">Wyłącz</button></div>
    <div class="muted">Wyślij klientowi link, a PIN podaj osobno (SMS / telefon). Klient widzi etapy transportu, statek, kontener, przypłynięcie i zdjęcia – bez kosztów.</div>`;
  $('#kopiujLink').onclick = async () => { await navigator.clipboard.writeText(link); info('Skopiowano link'); };
  $('#nowyLink').onclick = () => confirm('Zrobić nowy link i PIN? Stary link przestanie działać.') && linkKlienta(a, true);
  $('#wylaczLink').onclick = async () => {
    if (!confirm('Wyłączyć link? Klient nie otworzy już strony z autem.')) return;
    await zapiszAuto(a, { klient_kod: null, klient_pin: null });
    box.innerHTML = '';
  };
}

// ---------- dokumenty auta (prywatny kubeł „dokumenty”) ----------

const RODZAJE_DOK = { faktura_aukcja: 'Faktura z aukcji / dilera', title: 'Title', faktura_transport: 'Faktura za transport',
  odprawa: 'Odprawa / SAD', akcyza: 'Akcyza', tlumaczenie: 'Tłumaczenia', przeglad: 'Przegląd', faktura_naprawa: 'Faktury za naprawę',
  sprzedaz: 'Sprzedaż (faktura, umowa)', inne: 'Inne' };
// lista kontrolna: czego zwykle trzeba do rejestracji (auta klienta: tylko do odprawy)
const WYMAGANE_DOK = a => dlaKlienta(a) ? ['faktura_aukcja', 'title', 'faktura_transport']
  : ['faktura_aukcja', 'title', 'faktura_transport', 'odprawa', 'akcyza', 'tlumaczenie', 'przeglad'];

async function wgrajDokumenty(a, pliki, rodzaj) {
  for (const [i, plik] of [...pliki].entries()) {
    info(`Wgrywam dokument ${i + 1} z ${pliki.length}…`);
    const bezpieczna = plik.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '_').slice(-80);
    const sciezka = `${a.id}/${crypto.randomUUID()}-${bezpieczna}`;
    const { error } = await sb.storage.from('dokumenty').upload(sciezka, plik, { contentType: plik.type || 'application/octet-stream' });
    if (error) { info('Błąd dokumentu: ' + error.message); continue; }
    S.dokumenty.push(await sprawdz(sb.from('dokumenty').insert({ auto_id: a.id, rodzaj, nazwa: plik.name, sciezka, typ: plik.type, rozmiar: plik.size }).select().single()));
  }
  info('Dokumenty wgrane');
}

function rysujDokumenty(a) {
  const lista = dokumentyAuta(a.id), mamy = new Set(lista.map(d => d.rodzaj));
  $('#dokStan').innerHTML = WYMAGANE_DOK(a).map(r => `<span class="badge ${mamy.has(r) ? 'ok' : ''}">${mamy.has(r) ? '✓' : '○'} ${RODZAJE_DOK[r]}</span>`).join('');
  $('#dokumenty').innerHTML = lista.length ? `<table><tr><th>Rodzaj</th><th>Plik</th><th class="n">Rozmiar</th><th>Dodano</th><th></th></tr>
    ${lista.map(d => `<tr data-d="${d.id}"><td><select data-p="rodzaj">${Object.entries(RODZAJE_DOK).map(([k, n]) => `<option value="${k}" ${d.rodzaj === k ? 'selected' : ''}>${n}</option>`).join('')}</select></td>
      <td><a href="#" data-otworz>${esc(d.nazwa)}</a></td><td class="n">${d.rozmiar ? fmt(d.rozmiar / 1024) + ' KB' : ''}</td>
      <td>${data(d.utworzono.slice(0, 10))}</td><td><button class="mini bad" data-usun title="Usuń dokument">✕</button></td></tr>`).join('')}</table>`
    : '<p class="muted small">Brak dokumentów.</p>';
  $('#dokumenty').querySelectorAll('tr[data-d]').forEach(tr => {
    const d = S.dokumenty.find(x => x.id === tr.dataset.d);
    tr.querySelector('[data-otworz]').onclick = async e => {
      e.preventDefault();
      const okno = window.open('', '_blank');  // otwarte od razu (blokada wyskakujących okien), adres po podpisaniu
      const { data: u, error } = await sb.storage.from('dokumenty').createSignedUrl(d.sciezka, 600);
      if (error || !u) { if (okno) okno.close(); info('Nie udało się otworzyć dokumentu'); return; }
      if (okno) okno.location = u.signedUrl; else location.href = u.signedUrl;
    };
    tr.querySelector('[data-p]').onchange = async e => { d.rodzaj = e.target.value; await sprawdz(sb.from('dokumenty').update({ rodzaj: d.rodzaj }).eq('id', d.id)); rysujDokumenty(a); };
    tr.querySelector('[data-usun]').onclick = async () => {
      if (!confirm(`Usunąć dokument „${d.nazwa}”?`)) return;
      await sb.storage.from('dokumenty').remove([d.sciezka]);
      await sprawdz(sb.from('dokumenty').delete().eq('id', d.id));
      S.dokumenty = S.dokumenty.filter(x => x !== d); rysujDokumenty(a);
    };
  });
}

async function dodajCzesci(a, lista) {
  let nr = czesciAuta(a.id).length;
  const nowe = await sprawdz(sb.from('czesci').insert(lista.map(c => ({ auto_id: a.id, kolejnosc: nr++, ...c }))).select());
  S.czesci.push(...nowe);
  odswiezAuto(a);
}

function odswiezAuto(a) {
  if (!$('#podsum')) return;  // zapis skończył się po przejściu na inny widok
  const b = bilans(a);
  const kafel = (t, v, kl = '') => `<div class="stat"><div class="muted small">${t}</div><div class="v ${kl}">${v}</div></div>`;
  $('#podsum').innerHTML = dlaKlienta(a)
    ? kafel('Koszty razem', fmt(b.zVat) + ' zł') + kafel('Zapłacono', fmt(b.zaplacono) + ' zł') + kafel('Do zapłaty', fmt(b.zVat - b.zaplacono) + ' zł')
      + (b.marza != null ? kafel('Zysk', fmt(b.marza) + ' zł', b.marza >= 0 ? 'plus' : 'minus') : '')
    : rozliczenieBrutto(a)
    ? kafel('Koszt zakupu (brutto)', fmt(b.zVat) + ' zł') + kafel('Części i naprawa', fmt(b.naprawa.razem) + ' zł')
      + kafel('Razem koszt (brutto)', fmt(b.razemNetto) + ' zł') + kafel('Zapłacono', fmt(b.zaplacono) + ' zł')
      + (b.marza != null ? kafel('Zysk (umowa KS)', fmt(b.marza) + ' zł', b.marza >= 0 ? 'plus' : 'minus')
                          : kafel('Sprzedaj min. za', fmt(b.razemNetto) + ' zł', 'muted'))
    : kafel('Koszt pod domem z VAT', fmt(b.zVat) + ' zł') + kafel('Koszt bez VAT', fmt(b.bezVat) + ' zł')
    + kafel('Naprawa', fmt(b.naprawa.razem) + ' zł') + kafel('Razem netto', fmt(b.razemNetto) + ' zł')
    + kafel('Zapłacono', fmt(b.zaplacono) + ' zł')
    + (b.marza != null ? kafel('Marża netto', fmt(b.marza) + ' zł', b.marza >= 0 ? 'plus' : 'minus')
                        : kafel('Sprzedaj min. za', fmt(b.razemNetto * (1 + VAT / 100)) + ' zł', 'muted'));
  const nr = (a.kontener || '').trim().toUpperCase(), arm = a.armator || armatorZNumeru(nr);
  $('#sledz').innerHTML = nr && arm ? `<a href="${esc(ARMATORZY[arm].url(encodeURIComponent(nr)))}" target="_blank" rel="noopener">Śledź kontener ${esc(nr)} u ${esc(arm)} ↗</a>`
    : nr ? '<span class="muted">Wybierz armatora, żeby pojawił się link do śledzenia.</span>' : '<span class="muted">Wpisz numer kontenera, gdy spedytor go poda.</span>';
  rysujKoszty(a);
  rysujCzesci(a);
}

// Scalone wiersze w kosztach auta: opłaty aukcyjne + diler i cały transport jako jedna pozycja (szczegóły pod ▸).
const SCALENIA = {
  zakup: { klucz: 'aukcja', nazwa: 'Koszty aukcyjne (opłaty + diler)', filtr: k => !/^Cena auta/i.test(k.nazwa) },
  transport: { klucz: 'transport', nazwa: 'Transport (w USA + morski)', filtr: () => true },
};
const rozwiniete = new Set();  // „<id auta>:<klucz>” – scalenia rozwinięte do szczegółów

function wierszScalony(a, sc, w) {
  const id = `${a.id}:${sc.klucz}`, otwarte = rozwiniete.has(id);
  const waluty = [...new Set(w.map(k => k.waluta))], jednaWaluta = waluty.length === 1;
  const placone = w.filter(k => Number(kwota(k)));
  const wszystkieZaplacone = placone.length > 0 && placone.every(k => k.zaplacono);
  const terminy = placone.filter(k => !k.zaplacono).map(k => terminLinii(k, a)).filter(Boolean).sort();
  const t = terminy[0], po = t && dniDo(t) < 0;
  const zFaktury = w.some(k => k.faktycznie != null);
  return `<tr class="${wszystkieZaplacone ? 'zaplacone' : ''}" data-scal="${sc.klucz}">
    <td><button class="mini" data-rozwin title="${otwarte ? 'Zwiń' : 'Pokaż szczegóły'}">${otwarte ? '▾' : '▸'}</button> ${sc.nazwa} <span class="muted small">(${w.length})</span></td>
    <td class="n">${jednaWaluta ? fmt(w.filter(k => !k.zewn).reduce((s, k) => s + Number(k.plan || 0), 0), 2) : '—'}</td>
    <td class="n">${zFaktury && jednaWaluta ? fmt(w.reduce((s, k) => s + Number(kwota(k) || 0), 0), 2) : '—'}</td>
    <td>${jednaWaluta ? waluty[0] : 'różne'}</td>
    <td class="n">${fmt(w.reduce((s, k) => s + wPln(k, a), 0))}</td>
    <td>${t ? `<span style="${po ? 'color:var(--bad)' : ''}">${data(t)}</span>` : wszystkieZaplacone ? '' : `<span class="muted small">${sc.klucz === 'transport' ? 'po załadunku / fakturze' : '—'}</span>`}</td>
    <td><label style="margin:0;white-space:nowrap;color:var(--text)"><input data-zapl type="checkbox" ${wszystkieZaplacone ? 'checked' : ''}> ${wszystkieZaplacone ? data(placone.map(k => k.zaplacono).sort().pop()) : ''}</label></td>
    <td></td></tr>`;
}

function rysujKoszty(a) {
  const linie = kosztyAuta(a.id);
  let html = `<table><tr><th>Pozycja</th><th class="n">Wyliczone</th><th class="n">Z faktury</th><th>Waluta</th><th class="n">zł</th><th>Termin</th><th>Zapłacone</th><th></th></tr>`;
  const scalone = {};  // klucz scalenia → pozycje
  for (const [g, nazwaGrupy] of Object.entries(GRUPY)) {
    const w = linie.filter(k => k.grupa === g);
    if (!w.length) continue;
    const suma = w.reduce((s, k) => s + wPln(k, a), 0);
    html += `<tr class="grupa"><td colspan="4">${nazwaGrupy}</td><td class="n">${fmt(suma)}</td><td colspan="3"></td></tr>`;
    const sc = SCALENIA[g], doScalenia = sc ? w.filter(sc.filtr) : [];
    const scal = doScalenia.length >= 2, otwarte = scal && rozwiniete.has(`${a.id}:${sc.klucz}`);
    if (scal) scalone[sc.klucz] = doScalenia;
    for (const k of w) {
      const wScaleniu = scal && doScalenia.includes(k);
      if (wScaleniu && k === doScalenia[0]) html += wierszScalony(a, sc, doScalenia);
      if (wScaleniu && !otwarte) continue;
      const t = terminLinii(k, a), po = t && !k.zaplacono && dniDo(t) < 0;
      html += `<tr class="${k.zaplacono ? 'zaplacone' : ''} ${wScaleniu ? 'szczeg' : ''}" data-k="${k.id}">
        <td><input data-p="nazwa" value="${esc(k.nazwa)}" style="min-width:150px">${(k.zewn || '').startsWith('atl:') ? ' <span class="badge ok" title="Faktura pobrana z portalu Atlantic Express">Atlantic</span>' : ''}${k.vat ?' <span class="badge" title="VAT do odliczenia: nie wchodzi w koszt netto">VAT</span>' : ''}${dlaKlienta(a) && k.grupa === 'odprawa' && !Number(kwota(k)) ? ' <span class="badge warn">wpisz kwotę</span>' : ''}</td>
        <td class="n"><input data-p="plan" type="number" step="0.01" value="${esc(k.plan)}" style="width:95px"></td>
        <td class="n"><input data-p="faktycznie" type="number" step="0.01" value="${esc(k.faktycznie ?? '')}" placeholder="—" style="width:95px"></td>
        <td><select data-p="waluta">${Object.keys(WALUTA).map(x => `<option ${k.waluta === x ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
        <td class="n">${fmt(wPln(k, a))}</td>
        <td><input data-p="termin" type="date" value="${esc(k.termin || '')}" style="${po ? 'color:var(--bad)' : ''}">${!k.termin && t ? `<div class="muted small" style="${po ? 'color:var(--bad)' : ''}">${opisTerminu(k, a)}: ${data(t)}</div>`
          : !k.termin && !k.zaplacono && ['transport', 'odprawa'].includes(k.grupa) ? `<div class="muted small">${k.grupa === 'transport' ? 'termin po wpisaniu daty załadunku' : odprawaNl(k, a) === 'vat' ? 'VAT rozliczany przy sprzedaży' : odprawaNl(k, a) === 'akcyza' ? 'termin po przyjeździe do Polski (etap „Odprawione”)' : 'termin po wpisaniu ETA'}</div>` : ''}</td>
        <td><label style="margin:0;white-space:nowrap;color:var(--text)"><input data-p="zaplacono" type="checkbox" ${k.zaplacono ? 'checked' : ''}> ${k.zaplacono ? data(k.zaplacono) : ''}</label></td>
        <td>
          <button class="mini bad" data-usun title="Usuń pozycję">✕</button></td></tr>`;
    }
  }
  const b = bilans(a);
  html += `<tr class="suma"><td colspan="4">Razem z VAT</td><td class="n">${fmt(b.zVat)}</td><td colspan="3"></td></tr>
           <tr><td colspan="4" class="muted">w tym VAT do odliczenia</td><td class="n muted">${fmt(b.vat)}</td><td colspan="3"></td></tr></table>`;
  $('#koszty').innerHTML = html;
  $('#koszty').querySelectorAll('tr[data-scal]').forEach(tr => {
    const klucz = tr.dataset.scal, id = `${a.id}:${klucz}`, w = scalone[klucz];
    tr.querySelector('[data-rozwin]').onclick = () => { rozwiniete.has(id) ? rozwiniete.delete(id) : rozwiniete.add(id); rysujKoszty(a); };
    // „zapłacone” dla całości: zaznacza (dzisiejszą datą) albo odznacza wszystkie pozycje scalenia
    tr.querySelector('[data-zapl]').onchange = async e => {
      const v = e.target.checked ? dzis() : null;
      const zmienic = w.filter(k => v ? !k.zaplacono : k.zaplacono);
      zmienic.forEach(k => k.zaplacono = v);
      if (zmienic.length) await sprawdz(sb.from('koszty').update({ zaplacono: v }).in('id', zmienic.map(k => k.id)));
      odswiezAuto(a);
    };
  });
  $('#koszty').querySelectorAll('tr[data-k]').forEach(tr => {
    const k = S.koszty.find(x => x.id === tr.dataset.k);
    tr.querySelectorAll('[data-p]').forEach(el => el.onchange = async () => {
      const p = el.dataset.p;
      const v = p === 'zaplacono' ? (el.checked ? dzis() : null) : el.type === 'number' ? liczba(el.value) : el.value || null;
      if (p === 'plan' && v == null) return;
      if (p === 'nazwa' && !v) return;
      k[p] = v;
      await sprawdz(sb.from('koszty').update({ [p]: v }).eq('id', k.id));
      odswiezAuto(a);
    });
    tr.querySelector('[data-usun]').onclick = async () => {
      if (!confirm(`Usunąć pozycję „${k.nazwa}”?`)) return;
      await sprawdz(sb.from('koszty').delete().eq('id', k.id));
      S.koszty = S.koszty.filter(x => x !== k); odswiezAuto(a);
    };
  });
}

function rysujCzesci(a) {
  const lista = czesciAuta(a.id);
  const n = naprawa(a);
  $('#czesci').innerHTML = lista.length ? `<table><tr><th>Część</th><th class="n">Cena zł</th><th class="n">Szt.</th><th class="n">Razem</th><th>Status</th><th></th></tr>
    ${lista.map(c => `<tr data-c="${c.id}"><td>${esc(c.nazwa)}${c.zestaw ? ' <span class="badge">zestaw</span>' : ''}${!c.cena ? ' <span class="badge warn">wyceń ręcznie</span>' : ''}</td>
      <td class="n"><input data-p="cena" type="number" step="10" value="${esc(c.cena)}" style="width:90px"></td>
      <td class="n"><input data-p="ilosc" type="number" min="1" value="${c.ilosc}" style="width:60px"></td>
      <td class="n">${fmt(c.cena * c.ilosc)}</td>
      <td><select data-p="status">${STATUSY_CZESCI.map(s => `<option ${c.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
      <td><button class="mini bad" data-usun>✕</button></td></tr>`).join('')}</table>` : '<p class="muted small">Brak części. Dodaj z cennika albo wpisz własną (cenę wpiszesz ręcznie).</p>';
  $('#sumaNaprawy').innerHTML = `Części <b>${fmt(n.czesci)} zł</b> · lakiernik <b>${fmt(n.lakier)} zł</b> (${a.lakier_elementy || 0} × ${fmt(S.ust.lakier_element)} + polerowanie ${fmt(S.ust.polerowanie)}) · blacharz <b>${fmt(n.blacharz)} zł</b> · razem <b>${fmt(n.razem)} zł</b>`;
  $('#czesci').querySelectorAll('tr[data-c]').forEach(tr => {
    const c = S.czesci.find(x => x.id === tr.dataset.c);
    tr.querySelectorAll('[data-p]').forEach(el => el.onchange = async () => {
      const p = el.dataset.p, v = el.type === 'number' ? liczba(el.value) ?? (p === 'ilosc' ? 1 : 0) : el.value;
      c[p] = v;
      await sprawdz(sb.from('czesci').update({ [p]: v }).eq('id', c.id));
      odswiezAuto(a);
    });
    tr.querySelector('[data-usun]').onclick = async () => {
      await sprawdz(sb.from('czesci').delete().eq('id', c.id));
      S.czesci = S.czesci.filter(x => x !== c); odswiezAuto(a);
    };
  });
}

// zdjęcia z portalu Atlantic Express (zrodlo atlantic-…): podpis z etapem
const ETYKIETA_ZDJECIA = { 'atlantic-odbior': 'Atlantic: odbiór', 'atlantic-port': 'Atlantic: port USA', 'atlantic-zaladunek': 'Atlantic: załadunek',
                           'atlantic-rozladunek': 'Atlantic: rozładunek', 'atlantic-czesci': 'Atlantic: części' };

// Stan zdjęcia na stronie dla klientów (tylko przy autach „Na stronie”).
function stanWww(a, z) {
  if (!naStronie(a) || !kandydatWww(z)) return '';
  if (!z.sciezka_www) return ' <button disabled title="Czeka na przygotowanie kopii na stronę">⏳</button>';
  if (z.www_napisy) return ' <button data-w title="Nie na stronie: naklejka, numer albo licznik – kliknij, żeby jednak pokazać">🚫</button>';
  if (z.www_kolejnosc != null) return ` <button data-w title="Na stronie jako zdjęcie nr ${z.www_kolejnosc} – kliknij, żeby zdjąć">🌐 ${z.www_kolejnosc}</button>`;
  if (!z.www_ocenione) return ' <button disabled title="Czeka na wybór zdjęć na stronę (robi to serwer kalkulatora, gdy jest włączony)">🔎</button>';
  return ' <button data-w title="Niewybrane na stronę (powtórzone ujęcie albo słabsze) – kliknij, żeby dodać na koniec">➕</button>';
}

async function rysujZdjecia(a) {
  const lista = zdjeciaAuta(a.id);
  const urle = await urleZdjec(lista.map(z => z.sciezka));
  if (urle[0]) $('#glFoto').style.backgroundImage = `url("${urle[0]}")`;
  $('#zdjecia').innerHTML = lista.map((z, i) => `<div class="zdj ${z.w_ofercie ? '' : 'poza'}" data-z="${z.id}" style="background-image:url('${esc(urle[i])}')">
    ${ETYKIETA_ZDJECIA[z.zrodlo] ? `<span class="zdj-etyk">${ETYKIETA_ZDJECIA[z.zrodlo]} · ${data(z.utworzono.slice(0, 10))}</span>` : ''}
    <div class="akcje"><span><button data-o title="W ofercie dla klienta">${z.w_ofercie ? '⭐' : '☆'}</button>${stanWww(a, z)}</span>
    <span>${i ? '<button data-g title="Ustaw jako główne">⬆</button>' : ''}<button data-u title="Usuń zdjęcie">🗑</button></span></div></div>`).join('') || '<p class="muted small">Brak zdjęć.</p>';
  $('#zdjecia').querySelectorAll('.zdj').forEach((el, i) => {
    const z = lista[i];
    el.onclick = e => { if (e.target === el) oknoZdjecia(lista.map((z, j) => ({ url: urle[j], podpis: ETYKIETA_ZDJECIA[z.zrodlo] || '' })), i); };
    el.querySelector('[data-o]').onclick = async () => { z.w_ofercie = !z.w_ofercie; await sprawdz(sb.from('zdjecia').update({ w_ofercie: z.w_ofercie }).eq('id', z.id)); rysujZdjecia(a); if (naStronie(a)) przygotujStrone(true); };
    const w = el.querySelector('[data-w]');
    if (w) w.onclick = async () => {
      if (z.www_napisy && !confirm('Na tym zdjęciu jest naklejka, numer albo licznik. Na pewno pokazać je na stronie?')) return;
      let zmiana;
      if (z.www_kolejnosc != null && !z.www_napisy) {
        // zdjęte ze strony: kolejne przesuwają się o jedno miejsce
        const n = z.www_kolejnosc;
        zmiana = { www_kolejnosc: null };
        for (const x of zdjeciaAuta(a.id).filter(x => x.www_kolejnosc > n)) {
          x.www_kolejnosc -= 1; await sprawdz(sb.from('zdjecia').update({ www_kolejnosc: x.www_kolejnosc }).eq('id', x.id));
        }
      } else {
        // dodane ręcznie: na koniec
        zmiana = { www_napisy: false, www_ocenione: true, www_kolejnosc: Math.max(0, ...zdjeciaAuta(a.id).map(x => x.www_kolejnosc || 0)) + 1 };
      }
      Object.assign(z, zmiana); await sprawdz(sb.from('zdjecia').update(zmiana).eq('id', z.id)); rysujZdjecia(a);
    };
    el.querySelector('[data-u]').onclick = async () => {
      if (!confirm('Usunąć to zdjęcie?')) return;
      await sb.storage.from('zdjecia').remove([z.sciezka, z.sciezka_www].filter(Boolean));
      await sprawdz(sb.from('zdjecia').delete().eq('id', z.id));
      S.zdjecia = S.zdjecia.filter(x => x !== z); rysujZdjecia(a);
    };
    const g = el.querySelector('[data-g]');
    if (g) g.onclick = async () => {
      const nowa = [z, ...lista.filter(x => x !== z)];
      nowa.forEach((x, j) => x.kolejnosc = j);
      await Promise.all(nowa.map(x => sb.from('zdjecia').update({ kolejnosc: x.kolejnosc }).eq('id', x.id)));
      S.zdjecia.sort((p, q) => p.kolejnosc - q.kolejnosc);
      rysujZdjecia(a);
    };
  });
}

function okno(html) {
  const m = document.createElement('div');
  m.className = 'modal'; m.innerHTML = html;
  m.onclick = e => { if (e.target === m) m.remove(); };
  document.body.appendChild(m);
  return m;
}
// Galeria zdjęć auta: strzałki ‹ › i klawisze ← →, przesunięcie palcem na telefonie, Esc / ✕ / klik w tło zamyka.
function oknoZdjecia(zdjecia, start) {
  let i = start;
  const m = okno(`<div class="galeria"><img alt=""><button class="gal-zamknij" title="Zamknij (Esc)">✕</button>
    <button class="gal-strz lewo" title="Poprzednie (←)">‹</button><button class="gal-strz prawo" title="Następne (→)">›</button>
    <div class="gal-opis"></div></div>`);
  const img = m.querySelector('img'), opis = m.querySelector('.gal-opis');
  const pokaz = () => {
    img.src = zdjecia[i].url;
    opis.textContent = `${i + 1} / ${zdjecia.length}${zdjecia[i].podpis ? ' · ' + zdjecia[i].podpis : ''}`;
    for (const j of [i - 1, i + 1]) if (zdjecia[(j + zdjecia.length) % zdjecia.length]) new Image().src = zdjecia[(j + zdjecia.length) % zdjecia.length].url;  // sąsiednie od razu w pamięci
  };
  const idz = d => { i = (i + d + zdjecia.length) % zdjecia.length; pokaz(); };
  const zamknij = () => { m.remove(); document.removeEventListener('keydown', klawisz); };
  const klawisz = e => { if (!m.isConnected) return document.removeEventListener('keydown', klawisz);  // okno zamknięte zmianą widoku
    if (e.key === 'ArrowLeft') idz(-1); else if (e.key === 'ArrowRight') idz(1); else if (e.key === 'Escape') zamknij(); };
  document.addEventListener('keydown', klawisz);
  m.onclick = e => { if (e.target === m || e.target.classList.contains('galeria')) zamknij(); };
  m.querySelector('.lewo').onclick = () => idz(-1);
  m.querySelector('.prawo').onclick = () => idz(1);
  m.querySelector('.gal-zamknij').onclick = zamknij;
  let x0 = null;  // przesunięcie palcem
  img.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
  img.addEventListener('touchend', e => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 40) idz(dx < 0 ? 1 : -1); x0 = null; });
  if (zdjecia.length < 2) m.querySelectorAll('.gal-strz').forEach(b => b.style.display = 'none');
  pokaz();
}

// ---------- oferta dla klienta (bez żadnych kosztów zakupu) ----------

// Post na Facebooka wg szablonu „Fordy z USA” (skill fb-oferta), dla auta z własnego stanu: zamiast licytacji – dostępność.
// Bez kosztów zakupu. Nazwa normalną wielkością liter (krótkie oznaczenia wersji jak ST, SEL, GT zostają wielkie).
const USZKODZENIA = [[/ALL OVER/, 'uszkodzenia wielu stron'], [/LEFT FRONT|FRONT LEFT/, 'lewy przód'], [/RIGHT FRONT|FRONT RIGHT/, 'prawy przód'],
  [/LEFT REAR|REAR LEFT/, 'lewy tył'], [/RIGHT REAR|REAR RIGHT/, 'prawy tył'], [/FRONT/, 'przód'], [/REAR/, 'tył'], [/LEFT SIDE/, 'lewy bok'],
  [/RIGHT SIDE/, 'prawy bok'], [/SIDE/, 'bok'], [/ROOF/, 'dach'], [/UNDERCARRIAGE/, 'podwozie'], [/HAIL/, 'grad'], [/FLOOD|WATER/, 'zalanie'],
  [/MECHANICAL/, 'usterka mechaniczna'], [/VANDAL/, 'wandalizm'], [/BURN/, 'spalony'], [/MINOR DENT|SCRATCH/, 'drobne wgniecenia i rysy'],
  [/NORMAL WEAR/, 'normalne zużycie']];
const STANY_AUTA = [[/RUN.*DRIVE|DRIVE/, 'odpala i jedzie'], [/STATIONARY|NOT START|NO START/, 'nie odpala'], [/START/, 'odpala']];
const tlumacz = (tekst, slownik) => { const t = String(tekst || '').toUpperCase(); const z = slownik.find(([w]) => w.test(t)); return z ? z[1] : ''; };
const ladnaNazwa = a => `${a.rok || (/^\d{4}/.exec(a.nazwa) || [''])[0]} ${nazwaAuta(a)}`.trim();
const nazwaAuta = a => a.nazwa.replace(/^\d{4}\s+/, '').split(/\s+/)
  .map(w => w.length <= 3 && /^[A-Z0-9-]+$/.test(w) ? w : w.split('-').map(c => c.charAt(0) + c.slice(1).toLowerCase()).join('-')).join(' ');

function tekstOferty(a) {
  const naMiejscu = nrEtapu(a.etap) >= nrEtapu('odprawione');
  const dostepnosc = a.etap === 'gotowe' ? '✅ Dostępny od ręki – auto na miejscu, gotowe do odbioru'
    : naMiejscu ? '🔧 Auto na miejscu w Polsce, w przygotowaniu'
    : a.eta ? `🚢 Auto w drodze z USA – w Polsce ok. ${data(dodajDni(a.eta, a.port_ue === 'ROTTERDAM' ? 7 : 4))}` : '🚢 Auto w drodze z USA';
  const uszk = tlumacz(a.uszkodzenie, USZKODZENIA), stan = tlumacz(a.stan_auta, STANY_AUTA);
  const linie = [
    `🚘 ${nazwaAuta(a)}${a.rok ? ' ' + a.rok : ''}`,
    `💰 ${a.cena_sprzedazy ? fmt(a.cena_sprzedazy) + ' zł' : '… zł'}${rozliczenieBrutto(a) ? ', umowa kupna-sprzedaży' : ' brutto, faktura VAT'}`,
    dostepnosc,
    '',
    a.przebieg_km ? `📊 Przebieg: ${fmt(Math.round(a.przebieg_km / 1000))} tys. km` : null,
    uszk ? `⚠️ Uszkodzenie: ${uszk}` : null,
    stan ? `🔑 Stan: ${stan}` : null,
    a.vin ? `🔍 VIN: ${a.vin}` : null,
    '',
    '🔧 Na życzenie kompleksowa naprawa, modyfikacje i serwis – przygotujemy ten samochód do dalszego użytkowania.',
    '📩 Więcej informacji na priv lub telefonicznie:',
    '📞 Daniel: 736 768 158',
    '📍 Aleksandrów Kujawski',
    '🚢 Sprowadzamy auta z USA na zamówienie.',
  ];
  return linie.filter(l => l !== null).join('\n').replace(/\n{3,}/g, '\n\n');
}

async function oknoOferty(a) {
  const zdj = zdjeciaAuta(a.id).filter(z => z.w_ofercie);
  const m = okno(`<div class="box"><h2>Post / oferta na Facebooka</h2>
    <p class="muted small">Bez kosztów zakupu. Tekst możesz poprawić, zapisze się przy aucie. Zdjęcia: oznaczone ⭐ (${zdj.length}).</p>
    <textarea id="tekstOf" rows="10">${esc(a.opis_oferty || tekstOferty(a))}</textarea>
    <div class="row" style="margin-top:10px">
      <button class="main" id="kopiujOf">Kopiuj tekst</button>
      <button id="udostepnijOf" ${zdj.length ? '' : 'disabled'}>Udostępnij ze zdjęciami</button>
      <button id="pobierzOf" ${zdj.length ? '' : 'disabled'}>Pobierz zdjęcia</button>
      <button id="nowyOf" title="Ułóż tekst od nowa z aktualnych danych">Od nowa</button>
      <button id="zamknijOf" style="margin-left:auto">Zamknij</button></div></div>`);
  const tekst = () => m.querySelector('#tekstOf').value;
  const zapisz = () => tekst() !== (a.opis_oferty || tekstOferty(a)) && zapiszAuto(a, { opis_oferty: tekst() });
  const pliki = async () => {
    const urle = await urleZdjec(zdj.map(z => z.sciezka));
    return Promise.all(urle.map(async (u, i) => new File([await (await fetch(u)).blob()], `${a.nazwa.replace(/[^\w-]+/g, '_')}_${i + 1}.jpg`, { type: 'image/jpeg' })));
  };
  m.querySelector('#kopiujOf').onclick = async () => { await navigator.clipboard.writeText(tekst()); zapisz(); info('Skopiowano'); };
  m.querySelector('#nowyOf').onclick = () => { m.querySelector('#tekstOf').value = tekstOferty(a); };
  m.querySelector('#zamknijOf').onclick = () => { zapisz(); m.remove(); };
  m.querySelector('#udostepnijOf').onclick = async () => {
    zapisz(); info('Przygotowuję zdjęcia…');
    const f = await pliki();
    if (navigator.canShare && navigator.canShare({ files: f })) {
      try { await navigator.share({ files: f, text: tekst() }); } catch {}
    } else { await navigator.clipboard.writeText(tekst()); info('Ta przeglądarka nie udostępnia plików: tekst skopiowany, zdjęcia pobierz osobno'); }
  };
  m.querySelector('#pobierzOf').onclick = async () => {
    info('Pobieram zdjęcia…');
    for (const f of await pliki()) {
      const l = document.createElement('a');
      l.href = URL.createObjectURL(f); l.download = f.name; l.click();
      setTimeout(() => URL.revokeObjectURL(l.href), 5000);
    }
  };
}

// ---------- ręczne dodanie auta ----------

async function kursNbp(waluta) {
  try {
    const j = await (await fetch(`https://api.nbp.pl/api/exchangerates/rates/a/${waluta}/?format=json`)).json();
    return Math.round((j.rates[0].mid + 0.02) * 10000) / 10000;  // NBP + 2 gr (tyle drożej sprzedaje bank)
  } catch { return null; }
}

async function widokDodawania() {
  szkielet(`<form class="box" id="nowe"><h2>Dodaj auto ręcznie</h2>
    <p class="muted small">Najwygodniej dodawać auto przyciskiem „Kupiłem – dodaj do moich aut” w panelu kosztów na stronie lotu Copart/IAAI: wtedy koszty, dane i zdjęcia z aukcji wpiszą się same. Tu dodasz auto spoza aukcji albo uzupełnisz koszty ręcznie.</p>
    <div class="pola">
      <div><label>Kupione</label><select name="rodzaj"><option value="firma">na firmę</option><option value="klient" ${S.rodzaj === 'klient' ? 'selected' : ''}>dla klienta (prywatnie)</option></select></div>
      <div><label>Klient (imię, telefon)</label><input name="klient"></div>
      <div><label>Nazwa *</label><input name="nazwa" required placeholder="2022 FORD EDGE SEL"></div>
      <div><label>VIN</label><input name="vin"></div>
      <div><label>Rocznik</label><input name="rok" type="number"></div>
      <div><label>Przebieg (km)</label><input name="przebieg_km" type="number"></div>
      <div><label>Link do aukcji</label><input name="link"></div>
      <div><label>Data zakupu</label><input name="data_zakupu" type="date" value="${dzis()}"></div>
      <div><label>Cena auta ($)</label><input name="cena" type="number" step="25"></div>
      <div><label>Port w Europie</label><select name="port_ue"><option value="GDYNIA">Gdynia</option><option value="ROTTERDAM">Rotterdam</option></select></div>
      <div><label>Kurs USD (NBP + 2 gr)</label><input name="kurs_usd" type="number" step="0.0001"></div>
      <div><label>Kurs EUR (NBP + 2 gr)</label><input name="kurs_eur" type="number" step="0.0001"></div>
    </div>
    <div class="row" style="margin-top:12px"><button class="main">Dodaj auto</button></div></form>`);
  const f = $('#nowe');
  // dla klienta: Rotterdam (klient odprawia się sam)
  const rodzajZmiana = () => { const kl = f.rodzaj.value === 'klient'; f.klient.parentElement.style.display = kl ? '' : 'none'; if (kl) f.port_ue.value = 'ROTTERDAM'; };
  f.rodzaj.onchange = rodzajZmiana; rodzajZmiana();
  kursNbp('usd').then(k => { if (k && !f.kurs_usd.value) f.kurs_usd.value = k; });
  kursNbp('eur').then(k => { if (k && !f.kurs_eur.value) f.kurs_eur.value = k; });
  f.onsubmit = async e => {
    e.preventDefault();
    const v = n => f[n].value.trim() || null;
    const a = await sprawdz(sb.from('auta').insert({
      rodzaj: v('rodzaj'), klient: v('rodzaj') === 'klient' ? v('klient') : null,
      nazwa: v('nazwa'), vin: v('vin'), rok: liczba(v('rok')), przebieg_km: liczba(v('przebieg_km')), link: v('link'),
      data_zakupu: v('data_zakupu') || dzis(), port_ue: v('port_ue'), kurs_usd: liczba(v('kurs_usd')), kurs_eur: liczba(v('kurs_eur')),
      aukcja: /copart/i.test(v('link') || '') ? 'copart' : /iaai/i.test(v('link') || '') ? 'iaai' : null,
    }).select().single());
    const zakup = a.data_zakupu;
    const linie = [
      ['zakup', 'Cena auta', 'USD', liczba(v('cena')) || 0, zakup, zakup], ['zakup', 'Opłaty aukcyjne', 'USD', 0, zakup, zakup], ['zakup', 'Diler w USA', 'USD', 150, zakup, zakup],
      ['transport', 'Transport lądowy w USA', 'USD', 0], ['transport', 'Transport morski', 'USD', 0],
      ['odprawa', 'Cło', 'PLN', 0], ['odprawa', 'Akcyza', 'PLN', 0], ['odprawa', 'VAT importowy', 'PLN', 0, null, null, true],
      ['odprawa', a.port_ue === 'ROTTERDAM' ? 'Odprawa w Holandii' : 'Odprawa + rozformowanie kontenera', a.port_ue === 'ROTTERDAM' ? 'EUR' : 'PLN', a.port_ue === 'ROTTERDAM' ? 500 : 2000],
      ['odprawa', 'VAT od odprawy', a.port_ue === 'ROTTERDAM' ? 'EUR' : 'PLN', a.port_ue === 'ROTTERDAM' ? 115 : 460, null, null, true],
    ];
    // dla klienta: odprawa i akcyza jako dwie kwoty wpisywane ręcznie (bez wyliczeń i bez odliczania VAT)
    if (a.rodzaj === 'klient') linie.splice(linie.findIndex(l => l[0] === 'odprawa'), Infinity, ['odprawa', 'Cło, VAT, odprawa (Rotterdam)', 'PLN', 0], ['odprawa', 'Akcyza', 'PLN', 0]);
    S.koszty.push(...await sprawdz(sb.from('koszty').insert(linie.map(([grupa, nazwa, waluta, plan, termin, zaplacono, vat], i) =>
      ({ auto_id: a.id, kolejnosc: i, grupa, nazwa, waluta, plan, termin: termin || null, zaplacono: zaplacono || null, vat: !!vat }))).select()));
    S.auta.unshift(a);
    location.hash = '#/auto/' + a.id;
  };
}

// ---------- ustawienia ----------

function widokUstawien() {
  const u = S.ust;
  szkielet(`<div class="box"><h2>Stawki</h2><div class="pola">
      <div><label>Lakiernik: zł za element</label><input data-u="lakier_element" type="number" value="${esc(u.lakier_element)}"></div>
      <div><label>Polerowanie całego auta (zł)</label><input data-u="polerowanie" type="number" value="${esc(u.polerowanie)}"></div>
      <div><label>Termin płatności za transport (dni od załadunku)</label><input data-u="termin_transport_dni" type="number" value="${esc(u.termin_transport_dni)}"></div>
    </div><p class="muted small">Transport: faktura przychodzi po zapakowaniu auta do kontenera, termin liczony od daty załadunku. Cło, VAT, akcyza i odprawa: termin w dniu przypłynięcia (ETA), bo płacisz od razu po fakturze. Na firmę przez Rotterdam: w Holandii tylko cło i odprawa, akcyza po przyjeździe do Polski, VAT przy sprzedaży. Termin wpisany ręcznie przy pozycji ma pierwszeństwo.</p></div>
    <div class="box"><h2>Atlantic Express</h2><p class="small">${esc(opisAtlantic().tekst)}</p>
      <p class="muted small">Rozszerzenie co 3 godziny czyta portal spedytora (z Twojej sesji w Chrome) i dopasowuje zamówienia po VIN: wpisuje datę załadunku, przypłynięcie (ETA), kontener, armatora, port i etap, a faktury Atlantic dodaje do kosztów transportu z kwotą i terminem płatności. Wyliczony wcześniej transport jest wtedy oznaczany jako zastąpiony fakturą.</p></div>
    <div class="box"><h2>Cennik części</h2><div class="tab"><table><tr><th>Część</th><th class="n">Cena zł</th><th>Zestaw stały</th><th></th></tr>
      ${S.cennik.map(c => `<tr data-id="${c.id}"><td><input data-c="nazwa" value="${esc(c.nazwa)}"></td><td class="n"><input data-c="cena" type="number" value="${esc(c.cena)}" style="width:100px"></td>
        <td><input data-c="zestaw" type="checkbox" ${c.zestaw ? 'checked' : ''}></td><td><button class="mini bad" data-usun>✕</button></td></tr>`).join('')}
      </table></div><div class="row" style="margin-top:8px"><button id="nowaPoz">+ Dodaj pozycję</button></div></div>
    <div class="box"><h2>Konto</h2><div class="row"><input id="noweHaslo" type="password" placeholder="Nowe hasło (min. 8 znaków)" style="max-width:260px" autocomplete="new-password">
      <button id="zmienHaslo">Zmień hasło</button><button id="wyloguj" style="margin-left:auto">Wyloguj</button></div></div>`);
  document.querySelectorAll('[data-u]').forEach(el => el.onchange = async () => {
    S.ust[el.dataset.u] = liczba(el.value) ?? 0;
    await sprawdz(sb.from('ustawienia').upsert({ klucz: el.dataset.u, wartosc: S.ust[el.dataset.u] }));
    info('Zapisano');
  });
  document.querySelectorAll('tr[data-id]').forEach(tr => {
    const c = S.cennik.find(x => String(x.id) === tr.dataset.id);
    tr.querySelectorAll('[data-c]').forEach(el => el.onchange = async () => {
      const p = el.dataset.c, v = p === 'zestaw' ? el.checked : p === 'cena' ? liczba(el.value) ?? 0 : el.value.trim();
      if (p === 'nazwa' && !v) return;
      c[p] = v; await sprawdz(sb.from('cennik_czesci').update({ [p]: v }).eq('id', c.id)); info('Zapisano');
    });
    tr.querySelector('[data-usun]').onclick = async () => {
      if (!confirm(`Usunąć „${c.nazwa}” z cennika?`)) return;
      await sprawdz(sb.from('cennik_czesci').delete().eq('id', c.id));
      S.cennik = S.cennik.filter(x => x !== c); widokUstawien();
    };
  });
  $('#nowaPoz').onclick = async () => {
    S.cennik.push(await sprawdz(sb.from('cennik_czesci').insert({ nazwa: 'Nowa część', cena: 0, kolejnosc: 99 }).select().single()));
    widokUstawien();
  };
  $('#zmienHaslo').onclick = async () => {
    const h = $('#noweHaslo').value;
    if (h.length < 8) { info('Hasło musi mieć min. 8 znaków'); return; }
    const { error } = await sb.auth.updateUser({ password: h });
    info(error ? 'Błąd: ' + error.message : 'Hasło zmienione');
    $('#noweHaslo').value = '';
  };
  $('#wyloguj').onclick = async () => { await sb.auth.signOut(); widokLogowania(); };
}

// ---------- zapytania ze strony dla klientów ----------
// Formularze strony (szukam auta, link z aukcji, oddzwonienie, powiadomienie o przyjeździe, finansowanie) zapisują się
// w tabeli zapytania przez funkcję wyslij_zapytanie (baza.sql). „Powiadom” przy aucie, które już jest w Polsce, świeci się na czerwono.
const TYP_ZAPYTANIA = { szukam: '🔎 Szuka auta', aukcja: '🔗 Link z aukcji', oddzwon: '📞 Oddzwonić', powiadom: '🔔 Powiadomić o przyjeździe',
  finansowanie: '💳 Leasing / kredyt', auto: '🚗 Pytanie o auto' };
const autoJest = a => !!a && nrEtapu(a.etap) >= nrEtapu('odprawione');
const otwarteZapytania = () => (S.zapytania || []).filter(z => !z.zalatwione && (z.typ !== 'powiadom' || autoJest(S.auta.find(a => a.id === z.auto_id)))).length;

function widokZapytan() {
  // najpierw otwarte (spam albo stare sprawy nie zasłaniają nowych); załatwione dopiero po zaznaczeniu
  const wszystkie = S.zapytania || [];
  const lista = wszystkie.filter(z => S.zalatwioneTez || !z.zalatwione);
  const wiersz = z => {
    const a = S.auta.find(x => x.id === z.auto_id);
    const czeka = z.typ === 'powiadom' && !z.zalatwione && !autoJest(a);
    const kiedy = new Date(z.utworzono).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const tresc = esc(z.tresc || '').replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
    return `<li data-id="${z.id}" style="${z.zalatwione ? 'opacity:.55' : ''}">
      <span class="badge ${z.zalatwione ? '' : czeka ? 'warn' : 'bad'}">${kiedy}</span>
      <span class="co"><b>${TYP_ZAPYTANIA[z.typ] || esc(z.typ)}</b> · ${esc(z.imie || '')} <a href="tel:${esc(z.telefon)}">${esc(z.telefon)}</a>
        ${a ? `<span class="muted">· <a href="#/auto/${a.id}">${esc(ladnaNazwa(a))}</a>${z.typ === 'powiadom' ? (autoJest(a) ? ' – <b>auto już jest, zadzwoń</b>' : ` – czeka (${esc(NAZWA_ETAPU[a.etap] || a.etap)})`) : ''}</span>` : ''}
        ${tresc ? `<span class="muted" style="white-space:pre-wrap">${tresc}</span>` : ''}</span>
      <span class="kw"><label class="small"><input type="checkbox" data-z ${z.zalatwione ? 'checked' : ''}> załatwione</label></span></li>`;
  };
  szkielet(`<div class="box"><h2>Zapytania ze strony</h2>
    <label class="small"><input type="checkbox" id="zalTez" ${S.zalatwioneTez ? 'checked' : ''}> pokaż też załatwione (${wszystkie.filter(z => z.zalatwione).length})</label>
    ${lista.length ? `<ul class="lista">${lista.map(wiersz).join('')}</ul>` : `<p class="muted">${wszystkie.length ? 'Wszystkie zapytania są załatwione.' : 'Na razie nikt nic nie wysłał przez formularze na stronie.'}</p>`}
    <p class="muted small">„Powiadomić o przyjeździe” czeka, aż auto będzie odprawione – wtedy liczy się w menu jako do zrobienia.</p></div>`);
  $('#zalTez').onchange = e => { S.zalatwioneTez = e.target.checked; widokZapytan(); };
  document.querySelectorAll('[data-z]').forEach(el => el.onchange = async () => {
    const z = lista.find(x => x.id === el.closest('li').dataset.id);
    z.zalatwione = el.checked;
    await sprawdz(sb.from('zapytania').update({ zalatwione: z.zalatwione }).eq('id', z.id));
    widokZapytan();
  });
}

// ---------- start ----------

function trasa() {
  const h = location.hash.replace(/^#\/?/, '');
  document.querySelectorAll('.modal').forEach(m => m.remove());  // okna (oferta, zdjęcie) nie zostają po zmianie widoku
  window.scrollTo(0, 0);
  if (h.startsWith('auto/')) widokAuta(h.slice(5));
  else if (h === 'dodaj') widokDodawania();
  else if (h === 'transport') widokTransportu();
  else if (h === 'wyniki') widokWynikow();
  else if (h === 'ustawienia') widokUstawien();
  else if (h === 'zapytania') widokZapytan();
  else widokListy();
}

async function start() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { widokLogowania(); return; }
  try { await wczytaj(); } catch { return; }
  if (!S.ust.lakier_element && !S.cennik.length) {
    $('#app').innerHTML = '<main><div class="box">To konto nie ma dostępu do danych. <button id="wyl">Wyloguj</button></div></main>';
    $('#wyl').onclick = async () => { await sb.auth.signOut(); widokLogowania(); };
    return;
  }
  window.onhashchange = trasa;
  trasa();
  przygotujStrone();
  uzupelnijSpec();
}
start();
