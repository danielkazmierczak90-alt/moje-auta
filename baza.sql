-- Schemat bazy „Moje auta” (Supabase). Dostęp tylko dla adresów z tabeli dostep (wpisywanych osobno, poza tym plikiem).
-- Uruchamiany przez Management API (/database/query); można go puścić ponownie – nie kasuje danych.

create table if not exists public.dostep (email text primary key);
alter table public.dostep enable row level security;  -- bez polityk: niewidoczna przez API

create or replace function public.ma_dostep() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.dostep where lower(email) = lower(auth.jwt() ->> 'email'))
$$;

create table if not exists public.auta (
  id uuid primary key default gen_random_uuid(),
  utworzono timestamptz not null default now(),
  aukcja text,                 -- copart | iaai | inne
  lot text,
  link text,
  vin text,
  nazwa text not null,
  rok int,
  marka text,
  model text,
  przebieg_km int,
  uszkodzenie text,
  stan_auta text,
  placowka text,
  port_usa text,
  port_ue text not null default 'GDYNIA',   -- GDYNIA | ROTTERDAM
  data_zakupu date not null default current_date,
  kurs_usd numeric,
  kurs_eur numeric,
  etap text not null default 'kupione',
  kontener text,
  armator text,
  data_zaladunku date,
  eta date,
  lakier_elementy int not null default 0,
  blacharz numeric not null default 0,
  cena_sprzedazy numeric,      -- brutto, zł
  data_sprzedazy date,
  opis_oferty text,
  notatka text,
  dane jsonb
);
alter table public.auta add column if not exists rodzaj text not null default 'firma';  -- firma | klient (klient odprawia się sam, Rotterdam)
alter table public.auta add column if not exists klient text;  -- dla kogo (imię, telefon)

create table if not exists public.koszty (
  id uuid primary key default gen_random_uuid(),
  auto_id uuid not null references public.auta on delete cascade,
  kolejnosc int not null default 0,
  grupa text not null,         -- zakup | transport | odprawa | polska | inne
  nazwa text not null,
  waluta text not null default 'PLN',   -- USD | EUR | PLN
  plan numeric not null default 0,      -- wyliczone przy zakupie
  faktycznie numeric,                   -- z faktury (puste = jak plan)
  vat boolean not null default false,   -- VAT do odliczenia (nie wchodzi w koszt netto)
  termin date,
  zaplacono date,
  zewn text                             -- identyfikator z zewnątrz (np. faktura Atlantic: atl:<nr>:<VIN>)
);
alter table public.koszty add column if not exists zewn text;
create unique index if not exists koszty_zewn on public.koszty (zewn) where zewn is not null;
create index if not exists koszty_auto on public.koszty (auto_id);

create table if not exists public.czesci (
  id uuid primary key default gen_random_uuid(),
  auto_id uuid not null references public.auta on delete cascade,
  kolejnosc int not null default 0,
  nazwa text not null,
  cena numeric not null default 0,      -- zł za sztukę
  ilosc int not null default 1,
  zestaw boolean not null default false,
  status text not null default 'do zamówienia',   -- do zamówienia | zamówiona | jest
  notatka text
);
create index if not exists czesci_auto on public.czesci (auto_id);

create table if not exists public.cennik_czesci (
  id bigint generated always as identity primary key,
  nazwa text not null,
  cena numeric not null,
  zestaw boolean not null default false,
  kolejnosc int not null default 0
);

create table if not exists public.zdjecia (
  id uuid primary key default gen_random_uuid(),
  auto_id uuid not null references public.auta on delete cascade,
  sciezka text not null,
  zrodlo text not null default 'moje',  -- aukcja | moje
  kolejnosc int not null default 0,
  w_ofercie boolean not null default true,
  utworzono timestamptz not null default now()
);
create index if not exists zdjecia_auto on public.zdjecia (auto_id);

create table if not exists public.ustawienia (klucz text primary key, wartosc jsonb not null);
insert into public.ustawienia values
  ('lakier_element', '600'), ('polerowanie', '400'), ('termin_transport_dni', '10')
on conflict do nothing;

do $$
declare t text;
begin
  foreach t in array array['auta','koszty','czesci','cennik_czesci','zdjecia','ustawienia'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tylko_my on public.%I', t);
    execute format('create policy tylko_my on public.%I for all to authenticated using (public.ma_dostep()) with check (public.ma_dostep())', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

-- zdjęcia: prywatny kubeł, tylko my
insert into storage.buckets (id, name, public) values ('zdjecia', 'zdjecia', false) on conflict (id) do nothing;
drop policy if exists zdjecia_tylko_my on storage.objects;
create policy zdjecia_tylko_my on storage.objects for all to authenticated
  using (bucket_id = 'zdjecia' and public.ma_dostep()) with check (bucket_id = 'zdjecia' and public.ma_dostep());

-- dokumenty auta (PDF, zdjęcia dokumentów): faktura z aukcji, title, faktura transportu, odprawa, tłumaczenie, przegląd…
create table if not exists public.dokumenty (
  id uuid primary key default gen_random_uuid(),
  auto_id uuid not null references public.auta on delete cascade,
  rodzaj text not null default 'inne',
  nazwa text not null,
  sciezka text not null,
  typ text,
  rozmiar int,
  utworzono timestamptz not null default now()
);
create index if not exists dokumenty_auto on public.dokumenty (auto_id);
alter table public.dokumenty enable row level security;
drop policy if exists tylko_my on public.dokumenty;
create policy tylko_my on public.dokumenty for all to authenticated using (public.ma_dostep()) with check (public.ma_dostep());
revoke all on public.dokumenty from anon;
grant select, insert, update, delete on public.dokumenty to authenticated;
insert into storage.buckets (id, name, public) values ('dokumenty', 'dokumenty', false) on conflict (id) do nothing;
drop policy if exists dokumenty_tylko_my on storage.objects;
create policy dokumenty_tylko_my on storage.objects for all to authenticated
  using (bucket_id = 'dokumenty' and public.ma_dostep()) with check (bucket_id = 'dokumenty' and public.ma_dostep());

-- ---------- publiczna oferta na stronie dla klientów (Desktop\Claude\strona) ----------
-- Na stronie tylko auta zaznaczone „Na stronie”, kupione na firmę i niesprzedane. Funkcja zwraca WYŁĄCZNIE pola bezpieczne:
-- bez VIN, lotu, linku aukcji, kosztów, kursów, danych klienta i notatek.
-- Zdjęcia: kandydaci = oznaczone ⭐ + z Atlantic odbiór/załadunek/rozładunek (port USA tylko z ⭐ – same zbliżenia naklejek).
-- Na stronę idzie KOPIA (sciezka_www: przycięty pasek IAAI, poprawiona jakość), robiona w „Moich autach” (app.js przygotujStrone),
-- i tylko gdy skan tekstu nie znalazł napisów (www_napisy = false: naklejki, VIN, numery). Oryginały nigdy nie są publiczne.
alter table public.auta add column if not exists na_stronie boolean not null default false;
alter table public.zdjecia add column if not exists sciezka_www text;
alter table public.zdjecia add column if not exists www_napisy boolean;   -- null = nie sprawdzone, true = napisy (ukryte), false = czyste

create or replace function public.zdjecie_publiczne(z public.zdjecia) returns boolean
language sql stable as $$
  select (z.w_ofercie or z.zrodlo in ('atlantic-odbior', 'atlantic-zaladunek', 'atlantic-rozladunek'))
    and z.sciezka_www is not null and z.www_napisy = false
$$;

create or replace function public.oferta_publiczna() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'nazwa', a.nazwa, 'rok', a.rok, 'przebieg_km', a.przebieg_km,
    'uszkodzenie', a.uszkodzenie, 'stan_auta', a.stan_auta, 'etap', a.etap, 'port_ue', a.port_ue,
    'eta', a.eta, 'cena', a.cena_sprzedazy, 'statek', a.dane -> 'atlantic' ->> 'statek',
    'zdjecia', (select coalesce(jsonb_agg(jsonb_build_object('sciezka', z.sciezka_www, 'zrodlo', z.zrodlo) order by z.kolejnosc, z.utworzono), '[]')
                from public.zdjecia z where z.auto_id = a.id and public.zdjecie_publiczne(z))
  ) order by a.data_zakupu desc), '[]')
  from public.auta a
  where a.na_stronie and a.rodzaj = 'firma' and a.etap <> 'sprzedane'
$$;
revoke all on function public.oferta_publiczna() from public;
grant execute on function public.oferta_publiczna() to anon, authenticated;

create or replace function public.plik_publiczny(sciezka text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.zdjecia z join public.auta a on a.id = z.auto_id
                 where z.sciezka_www = plik_publiczny.sciezka and a.na_stronie and a.rodzaj = 'firma'
                   and a.etap <> 'sprzedane' and public.zdjecie_publiczne(z))
$$;
drop policy if exists zdjecia_oferta on storage.objects;
create policy zdjecia_oferta on storage.objects for select to anon
  using (bucket_id = 'zdjecia' and public.plik_publiczny(name));

-- ---------- strona: dwie ceny, rezerwacja, zapytania z formularzy (2026-12-13) ----------
-- cena_sprzedazy = cena „na gotowo” (po naprawie, gotowe do rejestracji); cena_do_naprawy = auto w stanie z aukcji, odprawione.
alter table public.auta add column if not exists cena_do_naprawy numeric;   -- brutto, zł; puste = nie podajemy na stronie
alter table public.auta add column if not exists zarezerwowane boolean not null default false;

create or replace function public.oferta_publiczna() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'nazwa', a.nazwa, 'rok', a.rok, 'przebieg_km', a.przebieg_km,
    'uszkodzenie', a.uszkodzenie, 'stan_auta', a.stan_auta, 'etap', a.etap, 'port_ue', a.port_ue,
    'eta', a.eta, 'cena', a.cena_sprzedazy, 'cena_do_naprawy', a.cena_do_naprawy, 'zarezerwowane', a.zarezerwowane,
    'umowa_ks', coalesce(a.dane ->> 'rozliczenie' = 'brutto', false), 'statek', a.dane -> 'atlantic' ->> 'statek',
    'zdjecia', (select coalesce(jsonb_agg(jsonb_build_object('sciezka', z.sciezka_www, 'zrodlo', z.zrodlo) order by z.kolejnosc, z.utworzono), '[]')
                from public.zdjecia z where z.auto_id = a.id and public.zdjecie_publiczne(z))
  ) order by a.data_zakupu desc), '[]')
  from public.auta a
  where a.na_stronie and a.rodzaj = 'firma' and a.etap <> 'sprzedane'
$$;

-- Zapytania z formularzy strony (szukam auta, link z aukcji, oddzwonienie, powiadomienie o przyjeździe, finansowanie, pytanie o auto).
-- Anon NIE ma dostępu do tabeli: wysyła tylko przez wyslij_zapytanie() (sprawdza pola, auto musi być na stronie, limit na godzinę).
create table if not exists public.zapytania (
  id uuid primary key default gen_random_uuid(),
  utworzono timestamptz not null default now(),
  typ text not null,            -- szukam | aukcja | oddzwon | powiadom | finansowanie | auto
  auto_id uuid references public.auta on delete set null,
  imie text,
  telefon text not null,
  tresc text,
  zalatwione boolean not null default false
);
alter table public.zapytania enable row level security;
drop policy if exists tylko_my on public.zapytania;
create policy tylko_my on public.zapytania for all to authenticated using (public.ma_dostep()) with check (public.ma_dostep());
revoke all on public.zapytania from anon;
grant select, insert, update, delete on public.zapytania to authenticated;

create or replace function public.wyslij_zapytanie(typ text, telefon text, imie text default null, tresc text default null, auto_id uuid default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if typ not in ('szukam', 'aukcja', 'oddzwon', 'powiadom', 'finansowanie', 'auto') then raise exception 'zły typ'; end if;
  if length(regexp_replace(coalesce(telefon, ''), '\D', '', 'g')) not between 9 and 15 or length(telefon) > 30 then raise exception 'zły telefon'; end if;
  if length(coalesce(imie, '')) > 80 or length(coalesce(tresc, '')) > 2000 then raise exception 'za długie'; end if;
  if auto_id is not null and not exists (select 1 from public.auta a where a.id = wyslij_zapytanie.auto_id and a.na_stronie and a.rodzaj = 'firma' and a.etap <> 'sprzedane')
    then raise exception 'nie ma auta'; end if;
  if (select count(*) from public.zapytania z where z.utworzono > now() - interval '1 hour') >= 30 then raise exception 'limit'; end if;
  insert into public.zapytania (typ, telefon, imie, tresc, auto_id)
  values (typ, trim(telefon), nullif(trim(imie), ''), nullif(trim(tresc), ''), auto_id);
end $$;
revoke all on function public.wyslij_zapytanie(text, text, text, text, uuid) from public;
grant execute on function public.wyslij_zapytanie(text, text, text, text, uuid) to anon, authenticated;

-- ---------- poprawki po audycie (2026-12-13) ----------
-- Przebieg zaokrąglony do 1000 km: dokładny (np. 156802 km = 97432 mil) pozwala odnaleźć aukcję, VIN i cenę zakupu.
create or replace function public.oferta_publiczna() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'nazwa', a.nazwa, 'rok', a.rok, 'przebieg_km', round(a.przebieg_km, -3),
    'uszkodzenie', a.uszkodzenie, 'stan_auta', a.stan_auta, 'etap', a.etap, 'port_ue', a.port_ue,
    'eta', a.eta, 'cena', a.cena_sprzedazy, 'cena_do_naprawy', a.cena_do_naprawy, 'zarezerwowane', a.zarezerwowane,
    'umowa_ks', coalesce(a.dane ->> 'rozliczenie' = 'brutto', false), 'statek', a.dane -> 'atlantic' ->> 'statek',
    'zdjecia', (select coalesce(jsonb_agg(jsonb_build_object('sciezka', z.sciezka_www, 'zrodlo', z.zrodlo) order by z.kolejnosc, z.utworzono), '[]')
                from public.zdjecia z where z.auto_id = a.id and public.zdjecie_publiczne(z))
  ) order by a.data_zakupu desc), '[]')
  from public.auta a
  where a.na_stronie and a.rodzaj = 'firma' and a.etap <> 'sprzedane'
$$;

-- Limity formularzy: wspólny limit blokował wszystkich klientów, gdy jeden skrypt wysłał 30 zapytań.
-- Teraz: ten sam numer najwyżej 3 razy na 10 min, ten sam adres (skrót IP) 5 razy na 10 min, wszystko razem 200 na godzinę.
alter table public.zapytania add column if not exists nadawca text;   -- skrót md5 adresu IP (tylko do limitu), nie sam adres
create index if not exists zapytania_czas on public.zapytania (utworzono);

create or replace function public.wyslij_zapytanie(typ text, telefon text, imie text default null, tresc text default null, auto_id uuid default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  naglowki json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  ip text := coalesce(naglowki ->> 'cf-connecting-ip', split_part(naglowki ->> 'x-forwarded-for', ',', 1), '');
  kto text := md5('fordy:' || trim(ip));
  cyfry text := regexp_replace(coalesce(telefon, ''), '\D', '', 'g');
begin
  if typ not in ('szukam', 'aukcja', 'oddzwon', 'powiadom', 'finansowanie', 'auto') then raise exception 'zły typ'; end if;
  if length(cyfry) not between 9 and 15 or length(telefon) > 30 then raise exception 'zły telefon'; end if;
  if length(coalesce(imie, '')) > 80 or length(coalesce(tresc, '')) > 2000 then raise exception 'za długie'; end if;
  if auto_id is not null and not exists (select 1 from public.auta a where a.id = wyslij_zapytanie.auto_id and a.na_stronie and a.rodzaj = 'firma' and a.etap <> 'sprzedane')
    then raise exception 'nie ma auta'; end if;
  perform pg_advisory_xact_lock(hashtext('wyslij_zapytanie'));  -- liczenie i zapis jedno po drugim
  if (select count(*) from public.zapytania z where z.utworzono > now() - interval '10 minutes'
      and regexp_replace(z.telefon, '\D', '', 'g') = cyfry) >= 3 then raise exception 'limit'; end if;
  if ip <> '' and (select count(*) from public.zapytania z where z.utworzono > now() - interval '10 minutes' and z.nadawca = kto) >= 5
    then raise exception 'limit'; end if;
  if (select count(*) from public.zapytania z where z.utworzono > now() - interval '1 hour') >= 200 then raise exception 'limit'; end if;
  insert into public.zapytania (typ, telefon, imie, tresc, auto_id, nadawca)
  values (typ, trim(telefon), nullif(trim(imie), ''), nullif(trim(tresc), ''), auto_id, case when ip <> '' then kto end);
end $$;
revoke all on function public.wyslij_zapytanie(text, text, text, text, uuid) from public;
grant execute on function public.wyslij_zapytanie(text, text, text, text, uuid) to anon, authenticated;

-- ---------- strona: dane techniczne i sprzedane auta (2026-12-14) ----------
-- Sprzedane auto zostaje na stronie jeszcze 90 dni od sprzedaży (bez daty sprzedaży – zostaje) jako „Sprzedane”, bez ceny:
-- dowód, że auta naprawdę dojeżdżają, a linki udostępnione na Facebooku dalej działają. spec = dane techniczne z VIN (app.js specZVin).
create or replace function public.auto_na_stronie(a public.auta) returns boolean
language sql stable as $$
  select a.na_stronie and a.rodzaj = 'firma'
    and (a.etap <> 'sprzedane' or a.data_sprzedazy is null or a.data_sprzedazy >= current_date - 90)
$$;

create or replace function public.oferta_publiczna() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'nazwa', a.nazwa, 'rok', a.rok, 'przebieg_km', round(a.przebieg_km, -3),
    'uszkodzenie', a.uszkodzenie, 'stan_auta', a.stan_auta, 'etap', a.etap, 'port_ue', a.port_ue, 'eta', a.eta,
    'cena', case when a.etap <> 'sprzedane' then a.cena_sprzedazy end,
    'cena_do_naprawy', case when a.etap <> 'sprzedane' then a.cena_do_naprawy end,
    'zarezerwowane', a.zarezerwowane, 'sprzedane', a.etap = 'sprzedane',
    'umowa_ks', coalesce(a.dane ->> 'rozliczenie' = 'brutto', false), 'statek', a.dane -> 'atlantic' ->> 'statek',
    'spec', coalesce(a.dane -> 'spec', '{}'),
    'zdjecia', (select coalesce(jsonb_agg(jsonb_build_object('sciezka', z.sciezka_www, 'zrodlo', z.zrodlo) order by z.kolejnosc, z.utworzono), '[]')
                from public.zdjecia z where z.auto_id = a.id and public.zdjecie_publiczne(z))
  ) order by a.etap = 'sprzedane', a.data_zakupu desc), '[]')
  from public.auta a
  where public.auto_na_stronie(a)
$$;

create or replace function public.plik_publiczny(sciezka text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.zdjecia z join public.auta a on a.id = z.auto_id
                 where z.sciezka_www = plik_publiczny.sciezka and public.auto_na_stronie(a) and public.zdjecie_publiczne(z))
$$;

-- ---------- wybór zdjęć na stronę przez Claude (2026-12-14) ----------
-- Kandydaci: zdjęcia z aukcji i z Atlantic (odbiór, port, załadunek, rozładunek) z kopią www bez napisów (OCR).
-- Serwer kalkulatora (serwer.py, wybierz_zdjecia_strony) pokazuje je Claude, który wybiera komplet bez powtórzeń ujęć,
-- odrzuca naklejki z numerami i licznik, i układa kolejność: www_kolejnosc 1..n; niewybrane = null. www_ocenione = obejrzane.
alter table public.zdjecia add column if not exists www_kolejnosc int;
alter table public.zdjecia add column if not exists www_ocenione boolean not null default false;

-- na stronie: tylko wybrane
create or replace function public.zdjecie_publiczne(z public.zdjecia) returns boolean
language sql stable as $$
  select z.sciezka_www is not null and z.www_napisy = false and z.www_kolejnosc is not null
$$;

create or replace function public.oferta_publiczna() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'nazwa', a.nazwa, 'rok', a.rok, 'przebieg_km', round(a.przebieg_km, -3),
    'uszkodzenie', a.uszkodzenie, 'stan_auta', a.stan_auta, 'etap', a.etap, 'port_ue', a.port_ue, 'eta', a.eta,
    'cena', case when a.etap <> 'sprzedane' then a.cena_sprzedazy end,
    'cena_do_naprawy', case when a.etap <> 'sprzedane' then a.cena_do_naprawy end,
    'zarezerwowane', a.zarezerwowane, 'sprzedane', a.etap = 'sprzedane',
    'umowa_ks', coalesce(a.dane ->> 'rozliczenie' = 'brutto', false), 'statek', a.dane -> 'atlantic' ->> 'statek',
    'spec', coalesce(a.dane -> 'spec', '{}'),
    'zdjecia', (select coalesce(jsonb_agg(jsonb_build_object('sciezka', z.sciezka_www, 'zrodlo', z.zrodlo) order by z.www_kolejnosc), '[]')
                from public.zdjecia z where z.auto_id = a.id and public.zdjecie_publiczne(z))
  ) order by a.etap = 'sprzedane', a.data_zakupu desc), '[]')
  from public.auta a
  where public.auto_na_stronie(a)
$$;

-- Pobrać kopię (podpisany link) można dla zdjęć na stronie ORAZ dla jeszcze nieobejrzanych kopii bez napisów –
-- tych potrzebuje serwer kalkulatora do wyboru. Po obejrzeniu niewybrane przestają być dostępne.
create or replace function public.plik_publiczny(sciezka text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.zdjecia z join public.auta a on a.id = z.auto_id
                 where z.sciezka_www = plik_publiczny.sciezka and public.auto_na_stronie(a)
                   and (public.zdjecie_publiczne(z) or (not z.www_ocenione and z.www_napisy = false)))
$$;

-- wyposażenie na stronę auta (2026-12-29): tekst, linia kończąca się „:” = grupa, pozostałe = pozycje
alter table public.auta add column if not exists wyposazenie text;

-- ---------- strona: opis oferty i auta z Europy (2026-12-15) ----------
-- opis = auta.opis_oferty (kolor, wnętrze, wersja, gwarancja); z_usa = false dla aut kupionych w Europie (dane.pochodzenie = 'eu'):
-- strona nie pisze wtedy „sprowadzony z USA” i nie pokazuje etapów transportu.
create or replace function public.oferta_publiczna() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'nazwa', a.nazwa, 'rok', a.rok, 'przebieg_km', round(a.przebieg_km, -3),
    'uszkodzenie', a.uszkodzenie, 'stan_auta', a.stan_auta, 'etap', a.etap, 'port_ue', a.port_ue, 'eta', a.eta,
    'cena', case when a.etap <> 'sprzedane' then a.cena_sprzedazy end,
    'cena_do_naprawy', case when a.etap <> 'sprzedane' then a.cena_do_naprawy end,
    'zarezerwowane', a.zarezerwowane, 'sprzedane', a.etap = 'sprzedane',
    'umowa_ks', coalesce(a.dane ->> 'rozliczenie' = 'brutto', false), 'statek', a.dane -> 'atlantic' ->> 'statek',
    'spec', coalesce(a.dane -> 'spec', '{}'),
    'opis', a.opis_oferty, 'wyposazenie', a.wyposazenie, 'z_usa', coalesce(a.dane ->> 'pochodzenie', 'usa') = 'usa',
    'w_polsce', a.dane ->> 'w_polsce',  -- ręczna data „W Polsce ok.” (nadpisuje ETA z Atlantic + dni z portu)
    'zdjecia', (select coalesce(jsonb_agg(jsonb_build_object('sciezka', z.sciezka_www, 'zrodlo', z.zrodlo) order by z.www_kolejnosc), '[]')
                from public.zdjecia z where z.auto_id = a.id and public.zdjecie_publiczne(z))
  ) order by a.etap = 'sprzedane', a.data_zakupu desc), '[]')
  from public.auta a
  where public.auto_na_stronie(a)
$$;

-- ---------- link dla klienta: strona z jego autem (2026-12-21) ----------
-- fordyzusa.com/moje-auto/#<klient_kod> + PIN podawany klientowi osobno. Strona dostaje tylko transport i zdjęcia – bez kosztów i notatek.
-- Po dobrym PIN-ie funkcja zakłada sesję na 2 h; zdjęcia podpisuje tylko ktoś, kto wyśle jej token w nagłówku x-klient (polityka zdjecia_klienta).
-- Limit: 5 błędnych prób na 15 min dla linku albo adresu (skrót IP). Nowy kod w „Moich autach” = stary link przestaje działać.
alter table public.auta add column if not exists klient_kod text unique;
alter table public.auta add column if not exists klient_pin text;
create table if not exists public.klient_proby (czas timestamptz not null default now(), kod text, kto text, ok boolean not null);
create index if not exists klient_proby_czas on public.klient_proby (czas);
create table if not exists public.klient_sesje (token text primary key, auto_id uuid not null references public.auta on delete cascade, wygasa timestamptz not null);
alter table public.klient_proby enable row level security;  -- bez polityk: tylko przez funkcje
alter table public.klient_sesje enable row level security;
revoke all on public.klient_proby, public.klient_sesje from anon, authenticated;

create or replace function public.auto_klienta(kod text, pin text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  naglowki json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  ip text := coalesce(naglowki ->> 'cf-connecting-ip', split_part(naglowki ->> 'x-forwarded-for', ',', 1), '');
  nadawca text := md5('fordy:' || trim(ip));
  a public.auta;
  sesja text;
begin
  if length(coalesce(auto_klienta.kod, '')) not between 16 and 64 then return null; end if;
  perform pg_advisory_xact_lock(hashtext('auto_klienta'));
  delete from public.klient_proby p where p.czas < now() - interval '1 day';
  delete from public.klient_sesje s where s.wygasa < now();
  if (select count(*) from public.klient_proby p where not p.ok and p.czas > now() - interval '15 minutes'
      and (p.kod = auto_klienta.kod or (ip <> '' and p.kto = nadawca))) >= 5 then raise exception 'limit'; end if;
  select * into a from public.auta x where x.klient_kod = auto_klienta.kod;
  if not found or a.klient_pin is null or a.klient_pin <> coalesce(auto_klienta.pin, '') then
    insert into public.klient_proby (kod, kto, ok) values (auto_klienta.kod, case when ip <> '' then nadawca end, false);
    return null;  -- bez wyjątku, żeby próba została zapisana
  end if;
  sesja := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.klient_sesje values (sesja, a.id, now() + interval '2 hours');
  return jsonb_build_object(
    'sesja', sesja, 'nazwa', a.nazwa, 'rok', a.rok, 'vin', a.vin, 'data_zakupu', a.data_zakupu, 'etap', a.etap,
    'placowka', a.placowka, 'port_usa', a.port_usa, 'port_ue', a.port_ue, 'kontener', a.kontener, 'armator', a.armator,
    'data_zaladunku', a.data_zaladunku, 'eta', a.eta, 'statek', a.dane -> 'atlantic' ->> 'statek',
    'etapy', coalesce(a.dane -> 'atlantic' -> 'etapy', '{}'),
    'zdjecia', (select coalesce(jsonb_agg(jsonb_build_object('sciezka', z.sciezka, 'zrodlo', z.zrodlo)
                  order by z.zrodlo <> 'aukcja', z.zrodlo, z.kolejnosc, z.utworzono), '[]')
                from public.zdjecia z where z.auto_id = a.id));
end $$;
revoke all on function public.auto_klienta(text, text) from public;
grant execute on function public.auto_klienta(text, text) to anon, authenticated;

create or replace function public.plik_klienta(sciezka text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.klient_sesje s join public.zdjecia z on z.auto_id = s.auto_id
                 where s.token = nullif(current_setting('request.headers', true), '')::json ->> 'x-klient'
                   and s.wygasa > now() and z.sciezka = plik_klienta.sciezka)
$$;
drop policy if exists zdjecia_klienta on storage.objects;
create policy zdjecia_klienta on storage.objects for select to anon
  using (bucket_id = 'zdjecia' and public.plik_klienta(name));
