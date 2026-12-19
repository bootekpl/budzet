import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, setDoc, deleteDoc, updateDoc, addDoc, collection, query, where,
  orderBy, onSnapshot, serverTimestamp, arrayUnion, arrayRemove
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { firebaseConfig } from "./firebase-config.js";
import { parseAmountToCents, extractTotal, extractDate } from "./logic.js";

const DEFAULT_CATEGORIES = ["Jedzenie", "Dom i rachunki", "Transport", "Zdrowie", "Rozrywka", "Ubrania", "Inne"];
const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN" });
const fmt = (cents) => money.format(cents / 100);

const state = {
  user: null,
  householdId: null,
  categories: DEFAULT_CATEGORIES,
  month: firstOfMonth(new Date()),
  txs: [],
  members: {},
  askedName: false,
  editingId: null,
  type: "expense",
  unsubTx: null,
  unsubHouse: null
};

function firstOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function show(view) {
  for (const id of ["view-auth", "view-house", "view-main"]) $(id).classList.toggle("hidden", id !== view);
}
let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2400);
}

// ---------- Firebase ----------
if (firebaseConfig.apiKey === "WKLEJ_TUTAJ") {
  show("view-auth");
  $("auth-error").textContent = "Najpierw uzupełnij plik firebase-config.js (patrz instrukcja).";
  throw new Error("Brak konfiguracji Firebase");
}
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

const AUTH_ERRORS = {
  "auth/invalid-credential": "Zły e-mail lub hasło.",
  "auth/invalid-email": "Niepoprawny adres e-mail.",
  "auth/email-already-in-use": "Takie konto już istnieje. Użyj przycisku Zaloguj.",
  "auth/weak-password": "Hasło jest za słabe (min. 6 znaków).",
  "auth/too-many-requests": "Za dużo prób. Spróbuj za chwilę.",
  "auth/network-request-failed": "Brak połączenia z internetem."
};

// ---------- Logowanie ----------
$("auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("auth-error").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, $("auth-email").value.trim(), $("auth-pass").value);
  } catch (err) {
    $("auth-error").textContent = AUTH_ERRORS[err.code] || "Nie udało się zalogować.";
  }
});
$("auth-register").addEventListener("click", async () => {
  const form = $("auth-form");
  if (!form.reportValidity()) return;
  $("auth-error").textContent = "";
  try {
    await createUserWithEmailAndPassword(auth, $("auth-email").value.trim(), $("auth-pass").value);
  } catch (err) {
    $("auth-error").textContent = AUTH_ERRORS[err.code] || "Nie udało się założyć konta.";
  }
});
const doLogout = () => signOut(auth);
$("logout").addEventListener("click", doLogout);
$("house-logout").addEventListener("click", doLogout);

onAuthStateChanged(auth, async (user) => {
  state.user = user;
  state.unsubTx?.(); state.unsubHouse?.();
  state.unsubTx = state.unsubHouse = null;
  if (!user) { state.householdId = null; show("view-auth"); return; }
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    state.householdId = snap.exists() ? snap.data().householdId : null;
  } catch { state.householdId = null; }
  if (state.householdId) startMain(); else show("view-house");
});

// ---------- Wspólny budżet ----------
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function randomCode(len = 8) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

$("house-create").addEventListener("click", async () => {
  $("house-error").textContent = "";
  try {
    const code = randomCode();
    await setDoc(doc(db, "users", state.user.uid), { householdId: code, email: state.user.email });
    await setDoc(doc(db, "households", code), {
      categories: DEFAULT_CATEGORIES,
      createdBy: state.user.uid,
      createdAt: serverTimestamp()
    });
    state.householdId = code;
    startMain();
  } catch (err) {
    console.error(err);
    $("house-error").textContent = "Nie udało się utworzyć budżetu. Sprawdź reguły Firestore.";
  }
});

$("house-join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("house-error").textContent = "";
  const code = $("house-code").value.trim().toUpperCase();
  try {
    await setDoc(doc(db, "users", state.user.uid), { householdId: code, email: state.user.email });
    const snap = await getDoc(doc(db, "households", code));
    if (!snap.exists()) {
      await deleteDoc(doc(db, "users", state.user.uid));
      $("house-error").textContent = "Nie ma budżetu o takim kodzie.";
      return;
    }
    state.householdId = code;
    startMain();
  } catch (err) {
    console.error(err);
    $("house-error").textContent = "Nie udało się dołączyć. Sprawdź kod i połączenie.";
  }
});

// ---------- Główny ekran ----------
function startMain() {
  show("view-main");
  $("house-code-show").textContent = state.householdId;

  state.unsubHouse = onSnapshot(doc(db, "households", state.householdId), (snap) => {
    const cats = snap.data()?.categories;
    state.categories = Array.isArray(cats) && cats.length ? cats : DEFAULT_CATEGORIES;
    renderCategoriesUI();

    state.members = snap.data()?.members || {};
    const mine = state.members[state.user.uid];
    if (mine && document.activeElement !== $("my-name")) $("my-name").value = mine;
    // przy pierwszym wejściu poproś o imię (dopiero po odpowiedzi serwera, nie z pamięci podręcznej)
    if (!mine && !state.askedName && !snap.metadata.fromCache) {
      state.askedName = true;
      $("dlg-settings").showModal();
      $("my-name").focus();
      toast("Ustaw swoje imię");
    }
    render();
  });
  subscribeMonth();
}

function subscribeMonth() {
  state.unsubTx?.();
  const start = ymd(state.month);
  const end = ymd(new Date(state.month.getFullYear(), state.month.getMonth() + 1, 1));
  const q = query(
    collection(db, "households", state.householdId, "transactions"),
    where("date", ">=", start), where("date", "<", end), orderBy("date", "desc")
  );
  state.unsubTx = onSnapshot(q, (snap) => {
    state.txs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, (err) => { console.error(err); toast("Błąd odczytu danych"); });
  render();
}

$("month-prev").addEventListener("click", () => shiftMonth(-1));
$("month-next").addEventListener("click", () => shiftMonth(1));
function shiftMonth(n) {
  state.month = new Date(state.month.getFullYear(), state.month.getMonth() + n, 1);
  subscribeMonth();
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// imię bieżącej osoby (albo początek adresu e-mail, dopóki nie ustawi imienia)
function myName() {
  return state.members[state.user.uid] || (state.user.email || "").split("@")[0];
}
// kto dodał transakcję: aktualne imię z listy członków, a dla starych wpisów zapisany tekst
function nameFor(t) {
  return (t.byUid && state.members[t.byUid]) || t.by || "";
}

function render() {
  $("month-label").textContent = state.month.toLocaleDateString("pl-PL", { month: "long", year: "numeric" });

  let income = 0, expense = 0;
  const byCat = new Map();
  for (const t of state.txs) {
    if (t.type === "income") income += t.amountCents;
    else {
      expense += t.amountCents;
      byCat.set(t.category, (byCat.get(t.category) || 0) + t.amountCents);
    }
  }
  const remaining = income - expense;
  const r = $("remaining");
  r.textContent = fmt(remaining);
  r.classList.toggle("neg", remaining < 0);
  $("sum-income").textContent = fmt(income);
  $("sum-expense").textContent = fmt(expense);

  const bar = $("spent-bar");
  const pct = income > 0 ? Math.min(100, (expense / income) * 100) : (expense > 0 ? 100 : 0);
  bar.style.width = pct + "%";
  bar.classList.toggle("over", expense > income);

  // kategorie
  const catList = $("cat-list");
  catList.replaceChildren();
  if (!byCat.size) catList.append(el("div", "empty", "Brak wydatków w tym miesiącu"));
  [...byCat.entries()].sort((a, b) => b[1] - a[1]).forEach(([cat, cents]) => {
    const row = el("div", "cat-row");
    const top = el("div", "top");
    top.append(el("span", "", cat), el("b", "", fmt(cents)));
    const bar = el("div", "bar");
    const fill = el("div", "fill");
    fill.style.width = (expense ? (cents / expense) * 100 : 0) + "%";
    bar.append(fill);
    row.append(top, bar);
    catList.append(row);
  });

  // transakcje
  const list = $("tx-list");
  list.replaceChildren();
  if (!state.txs.length) list.append(el("div", "empty", "Brak transakcji. Dodaj pierwszą przyciskiem +"));
  const sorted = [...state.txs].sort((a, b) =>
    b.date.localeCompare(a.date) || (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  for (const t of sorted) {
    const item = el("div", "item");
    const l = el("div", "l");
    const isInc = t.type === "income";
    l.append(el("div", "t", t.note || (isInc ? "Przychód" : t.category)));
    const d = new Date(t.date + "T12:00:00").toLocaleDateString("pl-PL", { day: "numeric", month: "short" });
    l.append(el("div", "s", [d, isInc ? "przychód" : t.category, nameFor(t)].filter(Boolean).join(" · ")));
    const amt = el("div", "amt " + (isInc ? "pos" : ""), (isInc ? "+" : "−") + fmt(t.amountCents));
    item.append(l, amt);
    item.addEventListener("click", () => openDialog(t));
    list.append(item);
  }
}

// ---------- Dodawanie / edycja ----------
function setType(type) {
  state.type = type;
  for (const b of $("type-seg").children) b.classList.toggle("on", b.dataset.type === type);
  $("cat-label").classList.toggle("hidden", type === "income");
  $("scan-row").classList.toggle("hidden", type === "income");
  if (type === "income") $("scan-status").textContent = "";
}
$("type-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-type]");
  if (b) setType(b.dataset.type);
});

function fillCategorySelect(selected) {
  const sel = $("f-category");
  sel.replaceChildren();
  for (const c of state.categories) {
    const o = document.createElement("option");
    o.value = o.textContent = c;
    sel.append(o);
  }
  if (selected && !state.categories.includes(selected)) {
    const o = document.createElement("option");
    o.value = o.textContent = selected;
    sel.append(o);
  }
  if (selected) sel.value = selected;
}

function openDialog(tx) {
  state.editingId = tx?.id || null;
  $("add-title").textContent = tx ? "Edytuj transakcję" : "Nowa transakcja";
  $("f-delete").classList.toggle("hidden", !tx);
  $("scan-status").textContent = "";
  fillCategorySelect(tx?.category);
  $("f-amount").value = tx ? (tx.amountCents / 100).toFixed(2).replace(".", ",") : "";
  $("f-note").value = tx?.note || "";
  $("f-date").value = tx?.date || ymd(new Date());
  setType(tx?.type || "expense");
  $("receipt-input").value = "";
  if (!$("dlg-add").open) $("dlg-add").showModal();
}
$("open-add").addEventListener("click", () => openDialog(null));
$("f-cancel").addEventListener("click", () => $("dlg-add").close());

// przycisk aparatu na pasku: otwiera formularz i od razu wybór zdjęcia
$("open-scan").addEventListener("click", () => {
  openDialog(null);
  $("receipt-input").click();
});

$("add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const cents = parseAmountToCents($("f-amount").value);
  if (!cents) { toast("Wpisz poprawną kwotę"); return; }
  const data = {
    type: state.type,
    amountCents: cents,
    category: state.type === "income" ? "Przychód" : $("f-category").value,
    note: $("f-note").value.trim(),
    date: $("f-date").value,
    by: myName(),
    byUid: state.user.uid
  };
  const col = collection(db, "households", state.householdId, "transactions");
  try {
    // zapis lokalny działa też offline; nie czekamy na serwer
    if (state.editingId) {
      const { by, byUid, ...rest } = data;
      updateDoc(doc(col, state.editingId), rest).catch(console.error);
    } else {
      addDoc(col, { ...data, createdAt: serverTimestamp() }).catch(console.error);
    }
    // przełącz widok na miesiąc zapisanej transakcji
    const d = new Date(data.date + "T12:00:00");
    if (d.getFullYear() !== state.month.getFullYear() || d.getMonth() !== state.month.getMonth()) {
      state.month = firstOfMonth(d);
      subscribeMonth();
    }
    $("dlg-add").close();
    toast("Zapisano");
  } catch (err) {
    console.error(err);
    toast("Nie udało się zapisać");
  }
});

$("f-delete").addEventListener("click", async () => {
  if (!state.editingId) return;
  if (!confirm("Usunąć tę transakcję?")) return;
  deleteDoc(doc(db, "households", state.householdId, "transactions", state.editingId)).catch(console.error);
  $("dlg-add").close();
  toast("Usunięto");
});

// ---------- Skanowanie paragonu ----------
let tesseractLoading;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve();
  tesseractLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
    s.onload = resolve;
    s.onerror = () => { tesseractLoading = null; reject(new Error("Nie można załadować OCR")); };
    document.head.append(s);
  });
  return tesseractLoading;
}

// zmniejsza zdjęcie i robi czarno-białe z kontrastem: OCR jest szybszy i dokładniejszy
async function preprocess(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.filter = "grayscale(1) contrast(1.4)";
  ctx.drawImage(bmp, 0, 0, w, h);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
}

$("receipt-input").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const status = $("scan-status");
  try {
    status.textContent = "Przygotowuję zdjęcie…";
    const img = await preprocess(file);
    status.textContent = "Ładuję moduł rozpoznawania (przy pierwszym razie to chwilę trwa)…";
    await loadTesseract();
    const { data } = await window.Tesseract.recognize(img, "pol+eng", {
      logger: (m) => {
        if (m.status === "recognizing text") status.textContent = `Czytam paragon… ${Math.round(m.progress * 100)}%`;
      }
    });
    const { cents, how } = extractTotal(data.text);
    const date = extractDate(data.text);
    if (date) $("f-date").value = date;
    if (cents) {
      $("f-amount").value = (cents / 100).toFixed(2).replace(".", ",");
      status.textContent = `Znaleziono kwotę (${how}). Sprawdź, czy się zgadza.`;
    } else {
      status.textContent = "Nie udało się odczytać kwoty. Wpisz ją ręcznie.";
    }
  } catch (err) {
    console.error(err);
    status.textContent = "Skanowanie nie wyszło (potrzebny internet przy pierwszym użyciu). Wpisz kwotę ręcznie.";
  }
});

// ---------- Ustawienia ----------
$("open-settings").addEventListener("click", () => $("dlg-settings").showModal());
$("settings-close").addEventListener("click", () => $("dlg-settings").close());
$("copy-code").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(state.householdId); toast("Skopiowano kod"); }
  catch { toast("Przytrzymaj kod, żeby go skopiować"); }
});

$("name-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("my-name").value.trim().slice(0, 30);
  if (!name) { toast("Wpisz imię"); return; }
  updateDoc(doc(db, "households", state.householdId), { ["members." + state.user.uid]: name })
    .then(() => toast("Zapisano imię"))
    .catch((err) => { console.error(err); toast("Nie udało się zapisać imienia"); });
});

function renderCategoriesUI() {
  const box = $("cat-chips");
  box.replaceChildren();
  for (const c of state.categories) {
    const chip = el("span", "chip");
    chip.append(el("span", "", c));
    const x = el("button", "chip-x", "×");
    x.type = "button";
    x.setAttribute("aria-label", "Usuń kategorię " + c);
    x.addEventListener("click", () => deleteCategory(c));
    chip.append(x);
    box.append(chip);
  }
}

function deleteCategory(name) {
  if (state.categories.length <= 1) { toast("Musi zostać przynajmniej jedna kategoria"); return; }
  if (!confirm(`Usunąć kategorię „${name}”?\n\nStare transakcje z tą kategorią zostaną na liście bez zmian.`)) return;
  updateDoc(doc(db, "households", state.householdId), { categories: arrayRemove(name) }).catch(console.error);
  toast("Usunięto kategorię");
}
$("cat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("new-cat").value.trim();
  if (!name) return;
  if (state.categories.some((c) => c.toLowerCase() === name.toLowerCase())) { toast("Taka kategoria już jest"); return; }
  updateDoc(doc(db, "households", state.householdId), { categories: arrayUnion(name) }).catch(console.error);
  $("new-cat").value = "";
  toast("Dodano kategorię");
});

// ---------- PWA ----------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(console.error);
}
