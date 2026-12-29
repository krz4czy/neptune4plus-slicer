# 🖨️ Neptune Slicer — STL/ZIP → G-code na iPhone'a

**🌐 Strona na żywo:** https://krz4czy.github.io/neptune4plus-slicer/ •
**📦 Repozytorium:** https://github.com/krz4czy/neptune4plus-slicer

Webappka do cięcia plików **STL** na **.gcode** dla drukarki **Elegoo Neptune 4 Plus**
(filament **PETG**, dysza 0,4 mm, stół 320×320×385 mm).

Cięcie odbywa się **w 100% w przeglądarce** (telefon/komputer) — żadne pliki nie są
wysyłane na serwer. Strona jest statyczna i hostowana na **GitHub Pages**.

## ✨ Najważniejsze cechy

- 📱 **iPhone-first** — duże przyciski, obsługa palcem, podgląd 3D modelu, który można obracać przeciągnięciem.
- 📂 **Dowolne rozszerzenie pliku** — model rozpoznawany po *zawartości* (magic bytes), nie po nazwie.
  Działa też plik bez rozszerzenia albo nazwany np. `.txt`.
  Główny przycisk wyboru celowo **nie ma** atrybutu `accept`, bo Safari na iOS wyszarza
  pliki nieznanych typów (m.in. `.stl`) — to najczęstsza przyczyna „nie mogę wgrać pliku”.
- 🗜️ **ZIP i 3MF** — po wrzuceniu archiwum aplikacja sama je rozpakowuje. Gdy w ZIP-ie jest
  kilka modeli, wybierasz tryb: **Pojedynczy model** (lista jak dawniej) albo
  **Wszystkie na stole** — zaznaczasz, które modele mają trafić do wspólnego wydruku,
  a aplikacja sama układa je na stole 320 × 320 mm (pakowanie półkowe,58 z obrotem o 90°,
  gdy się opłaca) i tnie wszystko jednym przebiegiem. Jeśli razem się nie mieszczą,
  ostrzega przed cięciem i blokuje start do czasu zmniejszenia skali lub odznaczenia modelu.
  Obsługuje też STL o dziwnej nazwie *wewnątrz* ZIP-a.
- 🎛️ **Profil PETG** — dysza 242°C, stół 80°C, pierwsza warstwa wolniej, wentylator od 3. warstwy,
  retrakcja + Z-hop dla direct-drive, linia czyszcząca i skirt. Presety: **Referencja** (domyślny — wygląd ze zdjęcia: 0,16 mm, 4 ścianki, 246°C, ścianka zewn. 35 mm/s, gęste błyszczące ścianki i pełne skóry) / Standard / Mocny / Szybki / Dokładny.
- 🧭 **Interfejs PRO** — zakładki Model / Ustawienia / Eksport ze stałym przyciskiem akcji na dole, cieniowany podgląd 3D (Iso/Przód/Góra/Bok, obrót palcem), karty profili, kontrola przedstartowa (preflight: stół, skóry, temperatury, prędkość ścianki) i zapamiętywanie ustawień w przeglądarce.
- ✂️ **Własny slicer w JS** — warstwy, ścianki (3D offset), infill **gyroid** (domyślnie, prawdziwa
  powierzchnia TPMS cięta warstwa po warstwie) albo klasyczne linie 45°/−45°,
  warstwy dolne/górne solid, szacunek zużycia filamentu i czasu druku.
- ⏱️ **Czas druku w G-code** — plik zawiera metadane `;TIME:` oraz `; estimated printing time = …`
  (format Moonraker/Fluidd), dzięki czemu interfejs drukarki pokazuje pozostały czas i godzinę zakończenia.
- 🌳 **Automatyczne podpory drzewiaste** — aplikacja sama wykrywa zwisy (sufity,
  daszki, podbródki figury itp.), stawia pnie w wolnym miejscu pod modelem
  (albo na niższej części modelu), a od nich rozchodzą się ukośne gałęzie
  zakończone plasterkami styku ułożonymi równolegle do powierzchni.
  Gałęzie, które kolidowałyby z modelem, zamieniane są na pionowe słupki.
  Można je wyłączyć albo zmienić kąt zwisu (45°/55°/70°).
- 🔒 **Prywatnie** — wszystko lokalnie w przeglądarce; po zapisaniu strony na iPhonie
  działa też **offline** (JSZip osadzony w pliku).

## 🚀 Postawienie na GitHub Pages (3 kroki)

Repozytorium zawiera workflow `.github/workflows/pages.yml`, który po wypchnięciu
kodu na gałąź `main` sam wdraża stronę na GitHub Pages.

### Wariant A — 3 minuty: utwórz puste repo i wypchnij kod

1. Wejdź na <https://github.com/new> i utwórz **puste** repo (np. `neptune4plus-slicer`), **nie** dodawaj README.
2. Rozpakuj folder projektu (albo użyj pobranego wcześniej archiwum repo) i wypchnij kod:

   ```bash
   cd neptune4plus-slicer
   git init -b main
   git add -A && git commit -m "Neptune Slicer: STL/ZIP -> G-code (Neptune 4 Plus, PETG)"
   git remote add origin https://github.com/<twoja-nazwa>/neptune4plus-slicer.git
   git push -u origin main
   ```

   (Jeśli folder pochodzi z tego workspace'u, `git init`/`commit` możesz pominąć —
   repo jest już zainicjowane i zacommitowane.)
3. W repo: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Poczekaj ~1 min na workflow (zakładka **Actions**), a potem otwórz stronę:
   `https://<twoja-nazwa-uzytkownika>.github.io/neptune4plus-slicer/`

### Wariant B — z terminala / `gh`

```bash
cd neptune4plus-slicer
gh repo create neptune4plus-slicer --public --source=. --remote=origin --push
# potem w Settings -> Pages ustaw Source: GitHub Actions (workflow zrobi resztę)
```

> Uwaga: workflow wymaga uprawnienia „Pages” — jest ustawione w pliku workflow
> (`permissions: pages: write`). W **Settings → Actions → General → Workflow permissions**
> zostaw opcję „Read and write permissions”, jeśli pojawi się pytanie.

### Dodanie strony do ekranu głównego iPhone'a

Otwórz adres Pages w Safari → Udostępnij → **„Dodaj do ekranu początkowego”**.
Aplikacja będzie dostępna jak zwykła apka — i działa offline po pierwszym wczytaniu.

## 🛠️ Rozwój lokalny

```bash
# edytujesz pliki w src/, potem składasz jednopplikowy index.html:
python3 build.py

# lokalny podgląd:
python3 -m http.server 8000   # http://localhost:8000

# testy slicera:
node test/slicer.test.js
```

Struktura:

| Plik | Opis |
|---|---|
| `index.html` | gotowa, jednopplikowa strona (generowana przez `build.py`) |
| `src/template.html` | szkielet strony (UI po polsku) |
| `src/styles.css` | style iPhone-first |
| `src/slicer.js` | parser STL/3MF + slicer + generator G-code (Klipper) |
| `src/app.js` | obsługa plików (dowolne rozszerzenie, ZIP), UI, podgląd 3D |
| `vendor/jszip.min.js` | JSZip 3.10.1 (MIT) — rozpakowywanie ZIP-ów, osadzany w `index.html` |
| `icons/` + `manifest.webmanifest` | Ikona na pulpit (180/192/512 + maskable, generowane skryptem `tools/make_icons.py`) i nazwa „Neptune Slicer” po dodaniu strony do ekranu początkowego |
| `test/slicer.test.js` | testy Node |
| `.github/workflows/pages.yml` | wdrożenie na GitHub Pages |

## ⚙️ Jak działają ustawienia PETG

| Parametr | Domyślnie | Uwagi |
|---|---|---|
| Wysokość warstwy | 0,16 mm (profil Referencja) | 0,12 = detalicznie, 0,28 = szybko |
| Ścianki | 4 | ile obwiedni; wpływa na wytrzymałość i gładkość ścianek |
| Wypełnienie | 20% | linie 45° domyślnie; dół i góra modelu zawsze pełne (skóry 4/4 w Referencji) |
| Wzór wypełnienia | linie 45°/−45° | szybsze i wytrzymałe do części; gyroid (falujące 3D) dostępny w profilach Mocny/Dokładny |
| Dysza | 246°C (Referencja) | PETG: 242–250°C typowo; błyszczące ścianki ze zdjęcia wymagają pełnego stopienia w dyszy |
| Stół | 80°C | PETG: 70–90°C |
| Prędkość druku (wypełnienie) | 80 mm/s | suwak do 100 mm/s, limit przepływu 10 mm³/s; osobno w trybie PRO: ścianka zewn. 35, wewn. 55, warstwy solidne 50 mm/s (profil Referencja); 1. warstwa 30 mm/s, dojazdy 250 mm/s; estymata czasu uwzględnia przyspieszenia i zwalnianie na zakrętach |
| Warstwy górne/dolne (solid) | 3 / 3 | osobno konfigurowalne; płaskie powierzchnie w środku modelu też dostają pełne warstwy |
| Szew | z tyłu modelu | chowany na tylnej krawędzi obrysu zewnętrznego |
| Pressure advance | 0,045 mm | `SET_PRESSURE_ADVANCE` w kodzie startowym (PETG direct-drive) |
| Brim | wyłączony | opcjonalnie 3/5/8 mm pierwszej warstwy |
| Retrakcja / Z-hop | 0,8 mm / 0,3 mm | direct drive w Neptune 4 Plus |
| Podpory drzewiaste | włączone | automatyczne; pnie + gałęzie + plasterki styku, interface cięty w połowie prędkości |
| Kąt zwisu | od 55° od poziomu | 45° = więcej podpór (ostrożniej), 70° = tylko prawie poziome sufity |

## ⚠️ Ograniczenia (świadomie)

- **Podpory są uproszczone** wobec Orca/PrusaSlicera (pnie + gałęzie, bez zaawansowanej
  optymalizacji) — przy bardzo skomplikowanych modelach z krytycznymi, cieniutkimi zwisami
  porównaj wynik w profesjonalnym slicerze na komputerze. Podpory zdejmuj na zimno,
  odłamując je powoli od modelu.
- To slicer „lekki” (uproszczone infille gyroid/linie, offset ścianek bez zaawansowanej optymalizacji ścieżek) —
  świetny do większości modeli pobieranych z Thingiverse/Printables, ale nie zastąpi w pełni
  profesjonalnego slicera stacjonarnego.
- Duże modele (setki tysięcy trójkątów) na starszym iPhonie mogą ciąć się kilkadziesiąt sekund —
  na pasku postępu widać warstwy, to normalne.
- Pierwszy wydruk nowego modelu zawsze rób pod nadzorem i sprawdź pierwsze warstwy.

## 📄 Licencje

- Kod aplikacji (ten projekt): wolno używać i modyfikować.
- JSZip: MIT / GPLv3 (użyta licencja MIT) — <https://stuk.github.io/jszip/>
