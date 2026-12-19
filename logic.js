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
