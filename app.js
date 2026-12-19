import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, signOut, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, setDoc, deleteDoc, updateDoc, addDoc, collection, query, where,
  orderBy, onSnapshot, serverTimestamp, arrayUnion, arrayRemove, getDocs, writeBatch, Timestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { firebaseConfig } from "./firebase-config.js";
import {
  parseAmountToCents, extractTotal, extractDate,
  recurringDue, monthKeyOf, norm, buildCsv, validTx, validDocId
} from "./logic.js";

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
  handles: {},
  wroteHandle: false,
  recurring: [],
  recChecked: false,
  recRunning: false,
  editingRec: null,
  recType: "expense",
  search: { txs: [], unsub: null },
  stats: { mode: "month", anchor: firstOfMonth(new Date()), txs: [] },
  unsubStats: null,
  carry: { on: false, from: "" },
  carryCents: null,
  unsubCarry: null,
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
  // popover trafia na wierzch, więc komunikat jest widoczny także nad otwartymi oknami
  try { if (t.showPopover && !t.matches(":popover-open")) t.showPopover(); } catch {}
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove("show");
    setTimeout(() => { try { if (t.hidePopover && t.matches(":popover-open")) t.hidePopover(); } catch {} }, 300);
  }, 2400);
}

// ---------- Firebase ----------
if (firebaseConfig.apiKey === "WKLEJ_TUTAJ") {
  show("view-auth");
  $("auth-error").textContent = "Najpierw uzupełnij plik firebase-config.js (patrz instrukcja).";
  throw new Error("Brak konfiguracji Firebase");
}
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
auth.languageCode = "pl"; // wiadomość z linkiem do zmiany hasła przyjdzie po polsku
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
$("auth-reset").addEventListener("click", async () => {
  const input = $("auth-email"), info = $("auth-info"), errBox = $("auth-error");
  info.textContent = ""; errBox.textContent = "";
  const email = input.value.trim();
  if (!email || !input.checkValidity()) {
    errBox.textContent = "Wpisz swój adres e-mail w polu powyżej, a potem kliknij „Nie pamiętam hasła”.";
    input.focus();
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    info.textContent = "Jeśli konto z takim adresem istnieje, wysłaliśmy na niego link do ustawienia nowego hasła. Sprawdź też folder ze spamem.";
  } catch (err) {
    errBox.textContent = AUTH_ERRORS[err.code] || "Nie udało się wysłać wiadomości. Spróbuj za chwilę.";
  }
});
const doLogout = () => signOut(auth);
$("logout").addEventListener("click", doLogout);
$("house-logout").addEventListener("click", doLogout);

onAuthStateChanged(auth, async (user) => {
  state.user = user;
  state.unsubTx?.(); state.unsubHouse?.(); state.unsubStats?.(); state.unsubCarry?.();
  state.unsubTx = state.unsubHouse = state.unsubStats = state.unsubCarry = null;
  state.carry = { on: false, from: "" }; state.carryCents = null;
  state.askedName = false; state.wroteHandle = false; state.recChecked = false;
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
  showPanel("home");
  $("house-code-show").textContent = state.householdId;

  state.unsubHouse = onSnapshot(doc(db, "households", state.householdId), (snap) => {
    const cats = snap.data()?.categories;
    state.categories = Array.isArray(cats) && cats.length ? cats : DEFAULT_CATEGORIES;
    renderCategoriesUI();

    state.members = snap.data()?.members || {};
    state.handles = snap.data()?.handles || {};
    state.recurring = snap.data()?.recurring || [];
    renderRecurring();

    const c = snap.data()?.carry;
    const newCarry = { on: !!c?.on, from: typeof c?.from === "string" ? c.from : "" };
    const carryChanged = newCarry.on !== state.carry.on || newCarry.from !== state.carry.from;
    state.carry = newCarry;
    if (carryChanged) { renderCarrySettings(); subscribeCarry(); }
    // raz na uruchomienie (po odpowiedzi serwera) dodaj zaległe wpisy ze stałych pozycji
    if (!snap.metadata.fromCache && !state.recChecked) { state.recChecked = true; runRecurring(); }
    // zapamiętaj początek e-maila, żeby stare wpisy (sprzed imion) też pokazywały imię
    const prefix = (state.user.email || "").split("@")[0];
    if (!snap.metadata.fromCache && !state.wroteHandle && state.handles[state.user.uid] !== prefix) {
      state.wroteHandle = true;
      updateDoc(doc(db, "households", state.householdId), { ["handles." + state.user.uid]: prefix }).catch(console.error);
    }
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
    if (!$("panel-stats").classList.contains("hidden")) renderStats();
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
  subscribeCarry();
  render();
}

// ---------- Przenoszenie salda z poprzednich miesięcy ----------
const MONTH_KEY_RE = /^\d{4}-\d{2}$/;

// czy dla oglądanego miesiąca saldo z wcześniejszych miesięcy się liczy
function carryApplies() {
  return state.carry.on && MONTH_KEY_RE.test(state.carry.from) && monthKeyOf(state.month) > state.carry.from;
}

// Saldo = przychody − wydatki ze wszystkich miesięcy od "from" do miesiąca poprzedzającego oglądany.
// Liczone na bieżąco z transakcji, więc edycja lub usunięcie starego wpisu od razu je poprawia.
function subscribeCarry() {
  state.unsubCarry?.();
  state.unsubCarry = null;
  if (!carryApplies()) { state.carryCents = 0; render(); return; }
  state.carryCents = null; // do czasu odpowiedzi pokazujemy "…", żeby nie mignęła zła kwota
  const q = query(
    collection(db, "households", state.householdId, "transactions"),
    where("date", ">=", state.carry.from + "-01"), where("date", "<", ymd(state.month)), orderBy("date", "desc")
  );
  state.unsubCarry = onSnapshot(q, (snap) => {
    let sum = 0;
    snap.forEach((d) => {
      const t = d.data();
      sum += t.type === "income" ? t.amountCents : -t.amountCents;
    });
    state.carryCents = sum;
    render();
  }, (err) => { console.error(err); toast("Błąd odczytu salda z poprzednich miesięcy"); });
  render();
}

function fillMonthSelect(sel, selected) {
  const now = new Date();
  const fmtM = new Intl.DateTimeFormat("pl-PL", { month: "long", year: "numeric" });
  sel.replaceChildren();
  for (let i = 1; i >= -60; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const o = document.createElement("option");
    o.value = monthKeyOf(d);
    o.textContent = fmtM.format(d);
    sel.append(o);
  }
  if (selected && ![...sel.options].some((o) => o.value === selected)) {
    const [y, m] = selected.split("-").map(Number);
    const o = document.createElement("option");
    o.value = selected;
    o.textContent = fmtM.format(new Date(y, m - 1, 1));
    sel.append(o);
  }
  if (selected) sel.value = selected;
}

function renderCarrySettings() {
  $("carry-mode").value = state.carry.on ? "on" : "off";
  $("carry-from-label").classList.toggle("hidden", !state.carry.on);
  fillMonthSelect($("carry-from"), state.carry.from || monthKeyOf(new Date()));
}

function saveCarry(on, from) {
  state.carry = { on, from };
  updateDoc(doc(db, "households", state.householdId), { carry: { on, from } })
    .catch((err) => { console.error(err); toast("Nie udało się zapisać ustawienia"); });
  renderCarrySettings();
  subscribeCarry();
  if (!$("panel-stats").classList.contains("hidden")) renderStats();
}
$("carry-mode").addEventListener("change", () => {
  const on = $("carry-mode").value === "on";
  saveCarry(on, state.carry.from || monthKeyOf(new Date()));
  toast(on ? "Saldo będzie przenoszone" : "Wyłączono przenoszenie salda");
});
$("carry-from").addEventListener("change", () => {
  saveCarry(state.carry.on, $("carry-from").value);
  toast("Zapisano");
});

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
  if (t.byUid && state.members[t.byUid]) return state.members[t.byUid];
  if (!t.byUid && t.by) {
    // stary wpis: dopasuj zapisany początek e-maila do osoby, która ma już imię
    const uid = Object.keys(state.handles).find((u) => state.handles[u] === t.by);
    if (uid && state.members[uid]) return state.members[uid];
  }
  return t.by || "";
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
  const applies = carryApplies();
  const loadingCarry = applies && state.carryCents == null;
  const carry = applies && state.carryCents != null ? state.carryCents : 0;
  const available = income + carry; // pieniądze do dyspozycji w tym miesiącu
  const remaining = available - expense;
  const r = $("remaining");
  r.textContent = loadingCarry ? "…" : fmt(remaining);
  r.classList.toggle("neg", !loadingCarry && remaining < 0);
  $("sum-income").textContent = fmt(income);
  $("sum-expense").textContent = fmt(expense);
  $("carry-box").classList.toggle("hidden", !applies);
  $("sum-carry").textContent = loadingCarry ? "…" : (carry > 0 ? "+" : carry < 0 ? "−" : "") + fmt(Math.abs(carry));
  $("sum-carry").className = carry > 0 ? "pos" : carry < 0 ? "neg" : "";

  const bar = $("spent-bar");
  const pct = available > 0 ? Math.min(100, (expense / available) * 100) : (expense > 0 ? 100 : 0);
  bar.style.width = (loadingCarry ? 0 : pct) + "%";
  bar.classList.toggle("over", !loadingCarry && expense > available);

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
    l.append(el("div", "s", [d, isInc ? "przychód" : t.category, nameFor(t), t.recId ? "stały" : ""].filter(Boolean).join(" · ")));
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
    .catch((err) => { console.error(err); toast("Nie udało się zapisać imienia"); });
  state.members[state.user.uid] = name; // od razu pokaż zmianę
  render();
  if (state.stats && !$("panel-stats").classList.contains("hidden")) renderStats();
  $("dlg-settings").close();
  toast("Zapisano imię");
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

// ---------- Zakładki i statystyki ----------
function showPanel(name) {
  const stats = name === "stats";
  $("panel-home").classList.toggle("hidden", stats);
  $("panel-stats").classList.toggle("hidden", !stats);
  $("tab-home").classList.toggle("on", !stats);
  $("tab-stats").classList.toggle("on", stats);
  window.scrollTo(0, 0);
  if (stats) {
    state.stats.anchor = firstOfMonth(state.month);
    subscribeStats();
  } else {
    state.unsubStats?.();
    state.unsubStats = null;
  }
}
$("tab-home").addEventListener("click", () => showPanel("home"));
$("tab-stats").addEventListener("click", () => showPanel("stats"));

$("stats-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]");
  if (!b || b.dataset.mode === state.stats.mode) return;
  state.stats.mode = b.dataset.mode;
  subscribeStats();
});
function shiftStats(n) {
  const a = state.stats.anchor;
  state.stats.anchor = state.stats.mode === "year"
    ? new Date(a.getFullYear() + n, a.getMonth(), 1)
    : new Date(a.getFullYear(), a.getMonth() + n, 1);
  subscribeStats();
}
$("stats-prev").addEventListener("click", () => shiftStats(-1));
$("stats-next").addEventListener("click", () => shiftStats(1));

function statsRange() {
  const a = state.stats.anchor;
  if (state.stats.mode === "year") {
    return { start: new Date(a.getFullYear(), 0, 1), end: new Date(a.getFullYear() + 1, 0, 1), label: String(a.getFullYear()) };
  }
  return {
    start: new Date(a.getFullYear(), a.getMonth(), 1),
    end: new Date(a.getFullYear(), a.getMonth() + 1, 1),
    label: a.toLocaleDateString("pl-PL", { month: "long", year: "numeric" })
  };
}

function subscribeStats() {
  state.unsubStats?.();
  state.stats.txs = [];
  const { start, end } = statsRange();
  const q = query(
    collection(db, "households", state.householdId, "transactions"),
    where("date", ">=", ymd(start)), where("date", "<", ymd(end)), orderBy("date", "desc")
  );
  state.unsubStats = onSnapshot(q, (snap) => {
    state.stats.txs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderStats();
  }, (err) => { console.error(err); toast("Błąd odczytu statystyk"); });
  renderStats();
}

const PALETTE = ["#1f8a5b", "#3b82c4", "#e0a030", "#c8423b", "#8a5bc8", "#2bb3a6", "#d1639a", "#7b8a96"];
const SVGNS = "http://www.w3.org/2000/svg";
const moneyShort = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN", maximumFractionDigits: 0 });

function svgEl(tag, attrs, text) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}

function renderStats() {
  const { start, end, label } = statsRange();
  $("stats-label").textContent = label;
  for (const b of $("stats-seg").children) b.classList.toggle("on", b.dataset.mode === state.stats.mode);

  const body = $("stats-body");
  body.replaceChildren();
  const txs = state.stats.txs;
  const isYear = state.stats.mode === "year";
  const daysInMonth = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  const buckets = Array.from({ length: isYear ? 12 : daysInMonth }, () => ({ inc: 0, exp: 0 }));

  let income = 0, expense = 0;
  const byCat = new Map(), byPerson = new Map(), byPersonCat = new Map();
  for (const t of txs) {
    const d = new Date(t.date + "T12:00:00");
    const b = buckets[isYear ? d.getMonth() : d.getDate() - 1];
    if (!b) continue;
    if (t.type === "income") { income += t.amountCents; b.inc += t.amountCents; }
    else {
      expense += t.amountCents; b.exp += t.amountCents;
      byCat.set(t.category, (byCat.get(t.category) || 0) + t.amountCents);
      const who = nameFor(t) || "Nieznane";
      byPerson.set(who, (byPerson.get(who) || 0) + t.amountCents);
      if (!byPersonCat.has(who)) byPersonCat.set(who, new Map());
      const pc = byPersonCat.get(who);
      pc.set(t.category, (pc.get(t.category) || 0) + t.amountCents);
    }
  }
  const balance = income - expense;

  // średnie: do dziś w bieżącym okresie, w pełnych okresach całość
  const now = new Date();
  let avgLabel, avgVal;
  if (isYear) {
    const months = now.getFullYear() === start.getFullYear() ? now.getMonth() + 1 : 12;
    avgLabel = "Średnio miesięcznie"; avgVal = expense / months;
  } else {
    const current = now.getFullYear() === start.getFullYear() && now.getMonth() === start.getMonth();
    avgLabel = "Średnio dziennie"; avgVal = expense / (current ? now.getDate() : daysInMonth);
  }

  const tile = (k, v, cls, wide) => {
    const t = el("div", "tile" + (wide ? " wide" : ""));
    t.append(el("div", "k", k), el("div", "v " + (cls || ""), v));
    return t;
  };
  const tiles = el("div", "tiles");
  tiles.append(
    tile("Przychody", fmt(income), "pos"),
    tile("Wydatki", fmt(expense), "neg"),
    // przy włączonym przenoszeniu salda statystyki pokazują wynik samego okresu, więc nazywamy to inaczej niż "Zostało"
    tile(state.carry.on ? (balance >= 0 ? "Nadwyżka okresu" : "Niedobór okresu") : (balance >= 0 ? "Zostało" : "Deficyt"),
      fmt(Math.abs(balance)), balance >= 0 ? "pos" : "neg"),
    tile("Oszczędności", income > 0 ? Math.round((balance / income) * 100) + "%" : "–"),
    tile(avgLabel, fmt(Math.round(avgVal)), ""),
    tile("Transakcje", String(txs.length), "")
  );
  body.append(tiles);

  const block = (title) => {
    body.append(el("h3", "", title));
    const c = el("div", "card");
    body.append(c);
    return c;
  };

  if (!txs.length) {
    block("Brak danych").append(el("div", "empty", "W tym okresie nie ma jeszcze transakcji."));
    return;
  }

  // --- wydatki wg kategorii (wykres kołowy) ---
  if (expense > 0) {
    const card = block("Wydatki wg kategorii");
    const entries = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
    const R = 38, C = 2 * Math.PI * R;
    const svg = svgEl("svg", { viewBox: "0 0 100 100", class: "donut", role: "img", "aria-label": "Wydatki wg kategorii" });
    svg.append(svgEl("circle", { cx: 50, cy: 50, r: R, fill: "none", stroke: "var(--line)", "stroke-width": 14 }));
    let off = 0;
    entries.forEach(([, cents], i) => {
      const len = (cents / expense) * C;
      svg.append(svgEl("circle", {
        cx: 50, cy: 50, r: R, fill: "none", stroke: PALETTE[i % PALETTE.length], "stroke-width": 14,
        "stroke-dasharray": `${len} ${C - len}`, "stroke-dashoffset": -off, transform: "rotate(-90 50 50)"
      }));
      off += len;
    });
    svg.append(svgEl("text", { x: 50, y: 47, class: "lbl" }, "Wydatki"));
    svg.append(svgEl("text", { x: 50, y: 58, class: "val" }, moneyShort.format(expense / 100)));
    const wrap = el("div", "donut-wrap");
    wrap.append(svg);
    card.append(wrap);

    const legend = el("div", "legend");
    entries.forEach(([cat, cents], i) => {
      const row = el("div", "lrow");
      const dot = el("span", "dot");
      dot.style.background = PALETTE[i % PALETTE.length];
      row.append(dot, el("span", "nm", cat),
        el("span", "pc", Math.round((cents / expense) * 100) + "%"), el("span", "am", fmt(cents)));
      legend.append(row);
    });
    card.append(legend);
  }

  // --- wykres słupkowy: dni (miesiąc) albo miesiące (rok) ---
  {
    const card = block(isYear ? "Przychody i wydatki wg miesięcy" : "Wydatki wg dni");
    const max = Math.max(1, ...buckets.map((b) => (isYear ? Math.max(b.inc, b.exp) : b.exp)));
    const bars = el("div", "bars" + (isYear ? " year" : ""));
    const mk = (cents, inc) => {
      const v = el("div", "bar-v" + (inc ? " inc" : ""));
      v.style.height = cents > 0 ? Math.max(2, (cents / max) * 100) + "%" : "0";
      return v;
    };
    buckets.forEach((b, i) => {
      const col = el("div", "bcol");
      const stack = el("div", "bstack");
      if (isYear) stack.append(mk(b.inc, true), mk(b.exp, false)); else stack.append(mk(b.exp, false));
      const lab = isYear
        ? new Date(start.getFullYear(), i, 1).toLocaleDateString("pl-PL", { month: "narrow" })
        : ((i + 1) === 1 || (i + 1) % 5 === 0 ? String(i + 1) : "");
      col.append(stack, el("div", "blabel", lab));
      col.addEventListener("click", () => {
        if (isYear) {
          const m = new Date(start.getFullYear(), i, 1).toLocaleDateString("pl-PL", { month: "long" });
          toast(`${m}: +${fmt(b.inc)} / −${fmt(b.exp)}`);
        } else {
          toast(`${i + 1}. dnia: ${fmt(b.exp)}`);
        }
      });
      bars.append(col);
    });
    card.append(bars);
    if (isYear) {
      const lg = el("div", "chart-legend");
      const a = el("span"); const ai = el("i"); ai.style.background = "var(--green)"; a.append(ai, "Przychody");
      const b2 = el("span"); const bi = el("i"); bi.style.background = "var(--red)"; b2.append(bi, "Wydatki");
      lg.append(a, b2);
      card.append(lg);
    }
  }

  // --- kto ile wydał ---
  if (byPerson.size >= 1) {
    const card = block("Kto ile wydaje");
    [...byPerson.entries()].sort((a, b) => b[1] - a[1]).forEach(([who, cents]) => {
      const row = el("div", "cat-row");
      const top = el("div", "top");
      top.append(el("span", "", who), el("b", "", `${fmt(cents)} · ${Math.round((cents / expense) * 100)}%`));
      const bar = el("div", "bar");
      const fill = el("div", "fill");
      fill.style.width = (cents / expense) * 100 + "%";
      bar.append(fill);
      row.append(top, bar);
      const favs = [...(byPersonCat.get(who) || new Map()).entries()]
        .sort((a, b) => b[1] - a[1]).slice(0, 3)
        .map(([c, v]) => `${c} ${fmt(v)}`).join(" · ");
      if (favs) {
        const line = el("div", "muted small", favs);
        line.style.marginTop = "6px";
        row.append(line);
      }
      card.append(row);
    });
  }

  // --- największe wydatki ---
  const top = txs.filter((t) => t.type !== "income").sort((a, b) => b.amountCents - a.amountCents).slice(0, 5);
  if (top.length) {
    body.append(el("h3", "", "Największe wydatki"));
    const list = el("div", "card list");
    for (const t of top) {
      const item = el("div", "item");
      const l = el("div", "l");
      l.append(el("div", "t", t.note || t.category));
      const d = new Date(t.date + "T12:00:00").toLocaleDateString("pl-PL", { day: "numeric", month: "short" });
      l.append(el("div", "s", [d, t.category, nameFor(t)].filter(Boolean).join(" · ")));
      item.append(l, el("div", "amt", "−" + fmt(t.amountCents)));
      item.addEventListener("click", () => openDialog(t));
      list.append(item);
    }
    body.append(list);
  }
}

// ---------- Stałe pozycje (wydatki i przychody co miesiąc) ----------
function fillCatSelect(sel, selected) {
  sel.replaceChildren();
  const cats = !selected || state.categories.includes(selected) ? state.categories : [...state.categories, selected];
  for (const c of cats) {
    const o = document.createElement("option");
    o.value = o.textContent = c;
    sel.append(o);
  }
  if (selected) sel.value = selected;
}

function renderRecurring() {
  const box = $("rec-list");
  box.replaceChildren();
  if (!state.recurring.length) { box.append(el("div", "muted small", "Brak stałych pozycji.")); return; }
  for (const r of state.recurring) {
    const isInc = r.type === "income";
    const item = el("div", "item");
    const l = el("div", "l");
    l.append(el("div", "t", r.note));
    l.append(el("div", "s", `${isInc ? "przychód" : r.category} · ${r.day}. dnia miesiąca`));
    item.append(l, el("div", "amt " + (isInc ? "pos" : ""), (isInc ? "+" : "−") + fmt(r.amountCents)));
    item.addEventListener("click", () => openRecDialog(r));
    box.append(item);
  }
}

function setRecType(type) {
  state.recType = type;
  for (const b of $("rec-type-seg").children) b.classList.toggle("on", b.dataset.type === type);
  $("r-cat-label").classList.toggle("hidden", type === "income");
}
$("rec-type-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-type]");
  if (b) setRecType(b.dataset.type);
});

function openRecDialog(r) {
  state.editingRec = r?.id || null;
  $("rec-title").textContent = r ? "Edytuj stałą pozycję" : "Nowa stała pozycja";
  $("r-delete").classList.toggle("hidden", !r);
  $("r-start-label").classList.toggle("hidden", !!r);
  fillCatSelect($("r-category"), r?.category);
  $("r-amount").value = r ? (r.amountCents / 100).toFixed(2).replace(".", ",") : "";
  $("r-note").value = r?.note || "";
  $("r-day").value = r?.day || 1;
  $("r-start").value = "next";
  setRecType(r?.type || "expense");
  $("dlg-rec").showModal();
}
$("rec-add").addEventListener("click", () => openRecDialog(null));
$("r-cancel").addEventListener("click", () => $("dlg-rec").close());

function saveRecurring(list) {
  state.recurring = list;
  updateDoc(doc(db, "households", state.householdId), { recurring: JSON.parse(JSON.stringify(list)) })
    .catch((err) => { console.error(err); toast("Nie udało się zapisać"); });
  renderRecurring();
}

$("rec-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const cents = parseAmountToCents($("r-amount").value);
  if (!cents) { toast("Wpisz poprawną kwotę"); return; }
  const note = $("r-note").value.trim();
  if (!note) { toast("Wpisz nazwę"); return; }
  const day = Math.min(31, Math.max(1, parseInt($("r-day").value, 10) || 1));
  const type = state.recType;
  const base = {
    type, amountCents: cents, note, day,
    category: type === "income" ? "Przychód" : $("r-category").value
  };
  if (state.editingRec) {
    saveRecurring(state.recurring.map((r) => (r.id === state.editingRec ? { ...r, ...base } : r)));
  } else {
    const now = new Date();
    const startMonth = $("r-start").value === "this"
      ? monthKeyOf(now)
      : monthKeyOf(new Date(now.getFullYear(), now.getMonth() + 1, 1));
    saveRecurring([...state.recurring, {
      id: randomCode(10), ...base, startMonth, by: myName(), byUid: state.user.uid
    }]);
  }
  $("dlg-rec").close();
  toast("Zapisano");
  runRecurring();
});

$("r-delete").addEventListener("click", () => {
  if (!state.editingRec) return;
  if (!confirm("Usunąć tę stałą pozycję?\n\nWpisy, które już się dodały, zostaną na liście.")) return;
  saveRecurring(state.recurring.filter((r) => r.id !== state.editingRec));
  $("dlg-rec").close();
  toast("Usunięto");
});

// Dodaje wpisy za miesiące, w których dzień płatności już minął. Aplikacja nie działa w tle,
// więc dzieje się to przy otwarciu. Identyfikator wpisu jest stały, więc nic się nie zdubluje.
async function runRecurring() {
  if (state.recRunning || !state.householdId) return;
  state.recRunning = true;
  try {
    const col = collection(db, "households", state.householdId, "transactions");
    const last = new Map();
    let added = 0;
    for (const r of state.recurring) {
      for (const due of recurringDue(r)) {
        const ref = doc(col, `rec_${r.id}_${due.key}`);
        if (!(await getDoc(ref)).exists()) {
          setDoc(ref, {
            type: r.type, amountCents: r.amountCents, category: r.category, note: r.note,
            date: due.date, by: r.by || "", byUid: r.byUid || "", recId: r.id,
            createdAt: serverTimestamp()
          }).catch(console.error);
          added++;
        }
        last.set(r.id, due.key);
      }
    }
    if (last.size) {
      state.recurring = state.recurring.map((r) => (last.has(r.id) ? { ...r, lastMonth: last.get(r.id) } : r));
      updateDoc(doc(db, "households", state.householdId), { recurring: JSON.parse(JSON.stringify(state.recurring)) })
        .catch(console.error);
      renderRecurring();
    }
    if (added) toast(added === 1 ? "Dodano 1 stały wpis" : `Dodano stałe wpisy: ${added}`);
  } catch (err) {
    console.error(err); // np. brak internetu, spróbujemy przy następnym otwarciu
  } finally {
    state.recRunning = false;
  }
}

// ---------- Szukanie i filtrowanie ----------
function searchRange() {
  const scope = $("s-scope").value;
  const y = state.month.getFullYear(), m = state.month.getMonth();
  if (scope === "month") return [ymd(new Date(y, m, 1)), ymd(new Date(y, m + 1, 1))];
  if (scope === "year") return [`${y}-01-01`, `${y + 1}-01-01`];
  if (scope === "custom") {
    // wartości to "RRRR-MM"; zamiana kolejności, gdy "Od" jest późniejsze niż "Do"
    let a = $("s-from").value, b = $("s-to").value;
    if (a > b) [a, b] = [b, a];
    const [by, bm] = b.split("-").map(Number);
    return [`${a}-01`, ymd(new Date(by, bm, 1))]; // koniec: pierwszy dzień miesiąca po "Do"
  }
  return null;
}

// Lista miesięcy do wyboru: 5 lat wstecz do 12 miesięcy w przód, najnowsze na górze
function fillMonthPickers() {
  const now = new Date();
  const fmtM = new Intl.DateTimeFormat("pl-PL", { month: "long", year: "numeric" });
  for (const id of ["s-from", "s-to"]) {
    const sel = $(id);
    sel.replaceChildren();
    for (let i = 12; i >= -60; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const o = document.createElement("option");
      o.value = monthKeyOf(d);
      o.textContent = fmtM.format(d);
      sel.append(o);
    }
  }
  const cur = monthKeyOf(state.month);
  $("s-from").value = cur;
  $("s-to").value = cur;
}

function updateSearchScope() {
  $("s-custom").classList.toggle("hidden", $("s-scope").value !== "custom");
  subscribeSearch();
}

function subscribeSearch() {
  state.search.unsub?.();
  state.search.txs = [];
  const col = collection(db, "households", state.householdId, "transactions");
  const r = searchRange();
  const q = r
    ? query(col, where("date", ">=", r[0]), where("date", "<", r[1]), orderBy("date", "desc"))
    : query(col, orderBy("date", "desc"));
  state.search.unsub = onSnapshot(q, (snap) => {
    state.search.txs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    refreshSearchFilters();
    renderSearch();
  }, (err) => { console.error(err); toast("Błąd wyszukiwania"); });
  renderSearch();
}

function fillFilter(sel, first, values) {
  const cur = sel.value;
  sel.replaceChildren();
  const o0 = document.createElement("option");
  o0.value = ""; o0.textContent = first;
  sel.append(o0);
  for (const v of values) {
    const o = document.createElement("option");
    o.value = o.textContent = v;
    sel.append(o);
  }
  sel.value = values.includes(cur) ? cur : "";
}

function refreshSearchFilters() {
  const txs = state.search.txs;
  const cats = [...new Set([...state.categories, ...txs.map((t) => t.category)])].filter(Boolean);
  const who = [...new Set(txs.map((t) => nameFor(t)).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pl"));
  fillFilter($("s-cat"), "Wszystkie kategorie", cats);
  fillFilter($("s-who"), "Wszystkie osoby", who);
}

function renderSearch() {
  const q = norm($("s-q").value.trim());
  const type = $("s-type").value, cat = $("s-cat").value, who = $("s-who").value;
  const rows = state.search.txs.filter((t) =>
    (!type || t.type === type) && (!cat || t.category === cat) && (!who || nameFor(t) === who) &&
    (!q || norm([t.note, t.category, nameFor(t)].join(" ")).includes(q)));

  let inc = 0, exp = 0;
  for (const t of rows) { if (t.type === "income") inc += t.amountCents; else exp += t.amountCents; }
  $("s-summary").textContent = rows.length
    ? `${rows.length} wyników · wydatki ${fmt(exp)} · przychody ${fmt(inc)}`
    : "Brak wyników";

  const list = $("s-list");
  list.replaceChildren();
  for (const t of rows.slice(0, 200)) {
    const isInc = t.type === "income";
    const item = el("div", "item");
    const l = el("div", "l");
    l.append(el("div", "t", t.note || (isInc ? "Przychód" : t.category)));
    const d = new Date(t.date + "T12:00:00").toLocaleDateString("pl-PL", { day: "numeric", month: "short", year: "numeric" });
    l.append(el("div", "s", [d, isInc ? "przychód" : t.category, nameFor(t), t.recId ? "stały" : ""].filter(Boolean).join(" · ")));
    item.append(l, el("div", "amt " + (isInc ? "pos" : ""), (isInc ? "+" : "−") + fmt(t.amountCents)));
    item.addEventListener("click", () => openDialog(t));
    list.append(item);
  }
  if (rows.length > 200) list.append(el("div", "empty", "Pokazano pierwsze 200 wyników. Zawęź wyszukiwanie."));
}

$("open-search").addEventListener("click", () => {
  $("s-q").value = ""; $("s-scope").value = "month"; $("s-type").value = "";
  $("s-cat").value = ""; $("s-who").value = "";
  fillMonthPickers();
  $("s-custom").classList.add("hidden");
  $("dlg-search").showModal();
  subscribeSearch();
});
$("s-close").addEventListener("click", () => $("dlg-search").close());
$("dlg-search").addEventListener("close", () => { state.search.unsub?.(); state.search.unsub = null; });
$("s-q").addEventListener("input", renderSearch);
for (const id of ["s-type", "s-cat", "s-who"]) $(id).addEventListener("change", renderSearch);
$("s-scope").addEventListener("change", updateSearchScope);
$("s-from").addEventListener("change", subscribeSearch);
$("s-to").addEventListener("change", subscribeSearch);

// ---------- Eksport CSV, kopia zapasowa, przywracanie ----------
let exportFile = null;

async function fetchAllTx() {
  const snap = await getDocs(query(collection(db, "households", state.householdId, "transactions"), orderBy("date", "asc")));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function prepareExport(kind) {
  const status = $("x-status");
  $("x-ready").classList.add("hidden");
  exportFile = null;
  status.textContent = "Pobieram dane…";
  try {
    const txs = await fetchAllTx();
    const stamp = ymd(new Date());
    let name, mime, text;
    if (kind === "csv") {
      name = `budzet-${stamp}.csv`; mime = "text/csv";
      text = buildCsv(txs, nameFor);
    } else {
      name = `budzet-kopia-${stamp}.json`; mime = "application/json";
      // w kopii celowo nie ma kodu budżetu (to klucz dostępu do waszych danych)
      text = JSON.stringify({
        app: "budzet", version: 1, exportedAt: new Date().toISOString(),
        categories: state.categories,
        recurring: state.recurring,
        transactions: txs.map((t) => ({
          id: t.id, type: t.type, amountCents: t.amountCents, category: t.category, note: t.note || "",
          date: t.date, by: nameFor(t), byUid: t.byUid || "", recId: t.recId || "",
          createdAtMs: t.createdAt?.toMillis?.() ?? null
        }))
      }, null, 1);
    }
    exportFile = { name, blob: new Blob([text], { type: mime }) };
    $("x-info").textContent = `${name} · ${txs.length} transakcji`;
    $("x-ready").classList.remove("hidden");
    status.textContent = "";
  } catch (err) {
    console.error(err);
    status.textContent = "Nie udało się pobrać danych. Sprawdź połączenie z internetem.";
  }
}

$("open-export").addEventListener("click", () => {
  exportFile = null;
  $("x-ready").classList.add("hidden");
  $("x-status").textContent = "";
  $("dlg-export").showModal();
});
$("x-close").addEventListener("click", () => $("dlg-export").close());
$("x-csv").addEventListener("click", () => prepareExport("csv"));
$("x-json").addEventListener("click", () => prepareExport("json"));

// Zapis w osobnym kliknięciu: arkusz udostępniania w iPhonie wymaga bezpośredniego dotknięcia
$("x-save").addEventListener("click", async () => {
  if (!exportFile) return;
  const file = new File([exportFile.blob], exportFile.name, { type: exportFile.blob.type });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: exportFile.name });
      return;
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    console.error(err);
  }
  const url = URL.createObjectURL(exportFile.blob);
  const a = document.createElement("a");
  a.href = url; a.download = exportFile.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

const MONTH_RE = /^\d{4}-\d{2}$/;
function validRec(r) {
  return !!r && typeof r === "object" && validDocId(r.id) && (r.type === "expense" || r.type === "income") &&
    Number.isInteger(r.amountCents) && r.amountCents > 0 && typeof r.category === "string" && r.category.length <= 60 &&
    typeof r.note === "string" && r.note.length > 0 && Number.isInteger(r.day) && r.day >= 1 && r.day <= 31 &&
    MONTH_RE.test(r.startMonth || "");
}
function cleanRec(r) {
  const out = {
    id: r.id, type: r.type, amountCents: r.amountCents, category: r.category, note: r.note.slice(0, 80),
    day: r.day, startMonth: r.startMonth, by: String(r.by || "").slice(0, 60), byUid: String(r.byUid || "").slice(0, 128)
  };
  if (MONTH_RE.test(r.lastMonth || "")) out.lastMonth = r.lastMonth;
  return out;
}
function cleanTx(t) {
  const out = {
    type: t.type, amountCents: t.amountCents, category: t.category, date: t.date,
    note: String(t.note || "").slice(0, 200), by: String(t.by || "").slice(0, 60),
    byUid: typeof t.byUid === "string" ? t.byUid.slice(0, 128) : "",
    createdAt: Number.isFinite(t.createdAtMs) ? Timestamp.fromMillis(t.createdAtMs) : serverTimestamp()
  };
  if (t.recId) out.recId = String(t.recId).slice(0, 64);
  return out;
}

$("x-restore").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  const status = $("x-status");
  try {
    const data = JSON.parse(await file.text());
    if (data?.app !== "budzet" || !Array.isArray(data.transactions)) throw new Error("To nie jest plik kopii zapasowej tej aplikacji.");
    const txs = data.transactions.filter(validTx);
    const skipped = data.transactions.length - txs.length;
    if (!txs.length) throw new Error("W pliku nie ma poprawnych transakcji.");
    const msg = `Wczytać ${txs.length} transakcji z kopii?\n\nWpisy o tym samym identyfikatorze zostaną nadpisane wersją z kopii.` +
      (skipped ? `\nPominięte uszkodzone wpisy: ${skipped}.` : "");
    if (!confirm(msg)) return;

    status.textContent = "Przywracam… nie zamykaj aplikacji.";
    const col = collection(db, "households", state.householdId, "transactions");
    for (let i = 0; i < txs.length; i += 400) {
      const batch = writeBatch(db);
      for (const t of txs.slice(i, i + 400)) {
        batch.set(validDocId(t.id) ? doc(col, t.id) : doc(col), cleanTx(t));
      }
      await batch.commit();
    }

    const cats = (Array.isArray(data.categories) ? data.categories : [])
      .filter((c) => typeof c === "string" && c.trim() && c.length <= 60).map((c) => c.trim());
    if (cats.length) await updateDoc(doc(db, "households", state.householdId), { categories: arrayUnion(...cats) });

    const have = new Set(state.recurring.map((r) => r.id));
    const recs = (Array.isArray(data.recurring) ? data.recurring : []).filter(validRec).filter((r) => !have.has(r.id)).map(cleanRec);
    if (recs.length) saveRecurring([...state.recurring, ...recs]);

    status.textContent = `Przywrócono ${txs.length} transakcji.`;
    toast("Przywrócono dane z kopii");
  } catch (err) {
    console.error(err);
    status.textContent = err instanceof SyntaxError ? "Nie udało się odczytać pliku (to nie jest poprawny JSON)." : (err.message || "Nie udało się przywrócić danych.");
  }
});

// ---------- PWA ----------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(console.error);
}
