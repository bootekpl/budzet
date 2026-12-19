# Budżet – wspólna aplikacja do finansów (PWA na iPhone'a)

Co potrafi:
- wspólny budżet dla dwóch osób (każda ma własne konto, widzicie to samo w czasie rzeczywistym),
- wydatki przypisane do kategorii + własne kategorie,
- przychody i licznik **„Zostało”** (przychody − wydatki) dla każdego miesiąca,
- skanowanie paragonu aparatem: aplikacja sama podpowiada kwotę (i datę), a ty ją tylko potwierdzasz,
- działa też bez internetu, a zmiany zsynchronizują się po powrocie zasięgu.

Nie potrzebujesz Maca ani płatnego konta Apple. Aplikację dodajecie do ekranu początkowego z Safari.

---

## Krok 1. Projekt Firebase (ok. 10 minut, za darmo)

1. Wejdź na https://console.firebase.google.com i zaloguj się kontem Google.
2. **Add project / Dodaj projekt** → nazwa np. `budzet` → Google Analytics możesz wyłączyć.
3. **Authentication** → **Get started** → zakładka **Sign-in method** → włącz **Email/Password**.
4. **Firestore Database** → **Create database** → lokalizacja europejska (np. `eur3`) → tryb **production**.
5. W Firestore wejdź w zakładkę **Rules**, wklej poniższe reguły i kliknij **Publish**:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    function inHousehold(hid) {
      return request.auth != null &&
        get(/databases/$(database)/documents/users/$(request.auth.uid)).data.householdId == hid;
    }

    match /users/{uid} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }

    match /households/{hid} {
      allow read, write: if inHousehold(hid);
      match /transactions/{tid} {
        allow read, write: if inHousehold(hid);
      }
    }
  }
}
```

6. Ustawienia projektu (ikona zębatki) → **Twoje aplikacje** → ikona **`</>`** (aplikacja internetowa) → nazwa dowolna → skopiuj obiekt `firebaseConfig`.
7. Otwórz plik `firebase-config.js` i wklej swoje wartości w miejsce `WKLEJ_TUTAJ`.

> Klucz API Firebase w aplikacji webowej nie jest tajny. Bezpieczeństwa pilnują reguły z punktu 5: dostęp do danych ma tylko ktoś, kto zna kod waszego budżetu.

## Krok 2. Wrzucenie aplikacji do internetu (HTTPS jest wymagane dla aparatu)

Najprościej, bez instalowania czegokolwiek:

1. Wejdź na https://app.netlify.com/drop
2. Przeciągnij cały folder `budzet` (ten z `index.html`) do okna.
3. Dostaniesz adres typu `https://nazwa.netlify.app`.
4. Wróć do Firebase → **Authentication → Settings → Authorized domains** → **Add domain** i dodaj ten adres (bez `https://`).

Alternatywa: GitHub Pages (wrzucasz pliki do repozytorium i włączasz Pages).

## Krok 3. Instalacja na iPhone'ach (oboje)

1. Otwórz adres aplikacji w **Safari**.
2. Przycisk **Udostępnij** → **Dodaj do ekranu początkowego**.
3. Uruchamiaj aplikację z ikony „Budżet”.

## Krok 4. Pierwsze uruchomienie

1. Osoba A: **Załóż konto** → **Utwórz nowy budżet**. Kod znajdziesz w ustawieniach (⚙︎).
2. Osoba B: **Załóż konto** → wpisuje kod od osoby A → **Dołącz**.

Od tej chwili widzicie te same dane.

---

## Jak tego używać

- **+** na środku: nowy wydatek lub przychód. Przełącznik u góry formularza wybiera typ.
- **📷**: skanowanie paragonu. Zrób zdjęcie, sprawdź podpowiedzianą kwotę, wybierz kategorię i zapisz.
- Dotknij transakcji na liście, żeby ją edytować lub usunąć.
- Strzałki ‹ › zmieniają miesiąc. „Zostało” liczy się osobno dla każdego miesiąca.
- ⚙︎: kod budżetu, dodawanie i usuwanie kategorii (×), wylogowanie.

## Dobrze wiedzieć

- Pierwsze skanowanie pobiera moduł rozpoznawania tekstu (kilka MB), więc potrzebny jest internet. Kolejne są szybsze.
- Zdjęć paragonów aplikacja **nie zapisuje**. Służą tylko do odczytania kwoty, więc nic nie zajmuje miejsca w bazie.
- Odczyt kwoty to podpowiedź, nie wyrocznia. Przy wyblakłych, pogniecionych paragonach wpisz kwotę ręcznie.
- Kwoty są trzymane w groszach, więc nie ma błędów zaokrągleń.
- Zmiana kodu aplikacji: po wgraniu nowej wersji zamknij aplikację i otwórz ją ponownie, żeby pobrała aktualizację.

## Pliki

| Plik | Do czego |
|---|---|
| `index.html`, `style.css` | wygląd |
| `app.js` | działanie aplikacji, Firebase, skanowanie |
| `logic.js` | odczyt kwoty z paragonu, parsowanie kwot i dat |
| `firebase-config.js` | **tu wklejasz swoją konfigurację** |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | tryb offline i instalacja na ekranie początkowym |
