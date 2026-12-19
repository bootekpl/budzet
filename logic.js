// Czysta logika, bez zależności od przeglądarki (testowana osobno)

// Zamienia tekst z pola ("12,50", "1 234.5") na grosze. Zwraca null, gdy kwota jest niepoprawna.
export function parseAmountToCents(input) {
  if (input == null) return null;
  let s = String(input).trim().replace(/\s/g, "").replace(/zł|pln/gi, "");
  if (!s) return null;
  if (s.includes(",") && s.includes(".")) {
    // ostatni separator jest dziesiętny, pozostałe to tysiące
    const dec = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
    s = s.slice(0, dec).replace(/[.,]/g, "") + "." + s.slice(dec + 1);
  } else {
    s = s.replace(",", ".");
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return cents > 0 ? cents : null;
}

const AMOUNT_RE = /(\d{1,3}(?: \d{3})+|\d+)\s?[.,]\s?(\d{2})(?!\d)/g;

function amountsIn(line) {
  const out = [];
  for (const m of line.matchAll(AMOUNT_RE)) {
    const whole = m[1].replace(/ /g, "");
    const cents = parseInt(whole, 10) * 100 + parseInt(m[2], 10);
    if (cents > 0 && cents < 100000000) out.push(cents);
  }
  return out;
}

// Szuka kwoty do zapłaty w tekście z OCR paragonu.
// Zwraca { cents, how } albo { cents: null }.
export function extractTotal(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const payRe = /do\s*zap[łl1]aty|nale[żz]no[śs][ćc]|zap[łl1]ata\s*(?:razem)?|amount\s*due/i;
  const sumRe = /\b(suma|razem|total|ogółem|ogolem)\b/i;
  const vatRe = /ptu|vat|podatek|netto|rabat|opust/i;

  const scan = (test, allowVat) => {
    const found = [];
    lines.forEach((line, i) => {
      if (!test.test(line)) return;
      if (!allowVat && vatRe.test(line)) return;
      let a = amountsIn(line);
      if (!a.length && lines[i + 1] && !vatRe.test(lines[i + 1])) a = amountsIn(lines[i + 1]); // kwota w następnej linii
      found.push(...a);
    });
    return found;
  };

  let c = scan(payRe, true);
  if (c.length) return { cents: Math.max(...c), how: "do zapłaty" };
  c = scan(sumRe, false);
  if (c.length) return { cents: Math.max(...c), how: "suma" };

  const all = lines.filter((l) => !vatRe.test(l)).flatMap(amountsIn);
  if (all.length) return { cents: Math.max(...all), how: "największa kwota" };
  return { cents: null, how: null };
}

// Szuka daty na paragonie (YYYY-MM-DD lub DD.MM.YYYY). Zwraca "YYYY-MM-DD" albo null.
export function extractDate(text, today = new Date()) {
  const s = String(text || "");
  let y, mo, d;
  let m = s.match(/\b(20\d{2})[-./](\d{2})[-./](\d{2})\b/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else {
    m = s.match(/\b(\d{2})[-./](\d{2})[-./](20\d{2})\b/);
    if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  }
  if (!m) return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  if (dt > today) return null;
  if (today - dt > 1000 * 60 * 60 * 24 * 366) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// ---------- Stałe wydatki ----------
const p2 = (n) => String(n).padStart(2, "0");
export const ymdOf = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const monthKeyOf = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;

// "2026-12" -> "2027-01"
export function nextMonthKey(key) {
  const [y, m] = key.split("-").map(Number);
  return monthKeyOf(new Date(y, m, 1));
}

// Data wpisu w danym miesiącu; w krótszych miesiącach ostatni dzień miesiąca
export function recDate(key, day) {
  const [y, m] = key.split("-").map(Number);
  const dim = new Date(y, m, 0).getDate();
  return new Date(y, m - 1, Math.min(day, dim));
}

// Które miesiące czekają na wpis ze stałej pozycji (tylko do dziś włącznie)
export function recurringDue(r, today = new Date()) {
  const out = [];
  if (!r || r.active === false || !/^\d{4}-\d{2}$/.test(r.startMonth || "")) return out;
  const day = Math.min(31, Math.max(1, parseInt(r.day, 10) || 1));
  const todayYmd = ymdOf(today), nowKey = monthKeyOf(today);
  let key = /^\d{4}-\d{2}$/.test(r.lastMonth || "") ? nextMonthKey(r.lastMonth) : r.startMonth;
  for (let i = 0; i < 240 && key <= nowKey; i++) {
    const d = recDate(key, day);
    if (ymdOf(d) > todayYmd) break;
    out.push({ key, date: ymdOf(d) });
    key = nextMonthKey(key);
  }
  return out;
}

// ---------- Szukanie ----------
// małe litery, bez polskich znaków: "Żabka" == "zabka"
export function norm(s) {
  return String(s || "").toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// ---------- CSV ----------
export function csvCell(v, isText) {
  let s = String(v ?? "");
  if (isText && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // ochrona przed formułami w Excelu
  return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function buildCsv(txs, nameFor = (t) => t.by || "") {
  const rows = [["Data", "Typ", "Kwota", "Kategoria", "Opis", "Osoba", "Stały"]];
  for (const t of txs) {
    rows.push([
      t.date, t.type === "income" ? "Przychód" : "Wydatek",
      (t.amountCents / 100).toFixed(2).replace(".", ","),
      t.category, t.note || "", nameFor(t), t.recId ? "tak" : ""
    ]);
  }
  // BOM, żeby Excel poprawnie czytał polskie znaki; średnik jako separator (polski Excel)
  return "\ufeff" + rows.map((r) => r.map((c, i) => csvCell(c, i >= 3 && i <= 5)).join(";")).join("\r\n");
}

// ---------- Kopia zapasowa ----------
export function validTx(t) {
  return !!t && typeof t === "object" &&
    (t.type === "expense" || t.type === "income") &&
    Number.isInteger(t.amountCents) && t.amountCents > 0 && t.amountCents < 1e10 &&
    typeof t.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.date) &&
    typeof t.category === "string" && t.category.length > 0 && t.category.length <= 60;
}
export const validDocId = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(s);
