"use strict";
// Dates for the Stardate app: labels computed on the phone (so "Today" is always true) and a
// small reader for dates typed in a to-do ("call Marc Friday"). No network, no storage.
(function (root) {
  const DAY = 86400000;
  const WD = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const WD_FR = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  // Whole words only: "Marc 5" and "decide 3" are not dates.
  const MONTH_WORDS = {};
  [["january", "jan"], ["february", "feb"], ["march", "mar"], ["april", "apr"], ["may"], ["june", "jun"], ["july", "jul"],
   ["august", "aug"], ["september", "sep", "sept"], ["october", "oct"], ["november", "nov"], ["december", "dec"]]
    .forEach((names, i) => names.forEach((n) => { MONTH_WORDS[n] = i; }));
  [["janvier", "janv"], ["fevrier", "fevr"], ["mars"], ["avril", "avr"], ["mai"], ["juin"], ["juillet", "juil"], ["aout"],
   ["septembre"], ["octobre"], ["novembre"], ["decembre"]]
    .forEach((names, i) => names.forEach((n) => { MONTH_WORDS[n] = i; }));
  const DAY_WORDS = {};
  WD.forEach((n, i) => { DAY_WORDS[n] = i; });
  WD_FR.forEach((n, i) => { DAY_WORDS[n] = i; });
  [["tue", 2], ["tues", 2], ["wed", 3], ["thu", 4], ["thur", 4], ["thurs", 4], ["fri", 5]].forEach((x) => { DAY_WORDS[x[0]] = x[1]; });

  const pad = (n) => (n < 10 ? "0" : "") + n;
  const iso = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  function parseIso(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
  }
  const daysBetween = (a, b) => Math.round((startOf(b) - startOf(a)) / DAY);
  const plain = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  function short(d) { return d.toLocaleDateString("en-CA", { weekday: "short" }); }
  function dayMonth(d, now) {
    const opt = { day: "numeric", month: "short" };
    if (now && d.getFullYear() !== now.getFullYear()) opt.year = "numeric";
    return d.toLocaleDateString("en-GB", opt);
  }
  function full(d) { return short(d) + " " + dayMonth(d); }

  // The label shown beside an item: { text, tone } where tone is late | today | soon | "".
  function dueLabel(isoDate, now) {
    const d = parseIso(isoDate);
    if (!d) return null;
    const n = daysBetween(now, d);
    if (n < 0) return { text: (-n === 1 ? "1 day" : -n + " days") + " late", tone: "late" };
    if (n === 0) return { text: "Today", tone: "today" };
    if (n === 1) return { text: "Tomorrow", tone: "soon" };
    if (n < 7) return { text: short(d), tone: "" };
    if (n < 14) return { text: full(d), tone: "" };
    return { text: dayMonth(d, now), tone: "" };
  }
  function time(hhmm) {
    const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ""));
    if (!m) return "";
    const h = +m[1];
    return (h % 12 === 0 ? 12 : h % 12) + ":" + m[2] + (h < 12 ? " AM" : " PM");
  }

  // Reads a date out of typed text. Returns { date: "YYYY-MM-DD", words: "Friday" } or null.
  // Numeric dates are day first, as in Quebec. Anything doubtful returns null: never guess.
  function readDate(text, now) {
    const today = startOf(now);
    const t = " " + plain(text).replace(/[.,;!?]/g, " ") + " ";
    const found = (d, words) => ({ date: iso(d), words: words });
    let m;
    if (/ (today|tonight|aujourd'hui|aujourdhui|ce soir) /.test(t)) return found(today, "today");
    if (/ (tomorrow|demain) /.test(t)) return found(addDays(today, 1), "tomorrow");
    if ((m = / in (\d{1,2}) days? /.exec(t)) || (m = / dans (\d{1,2}) jours? /.exec(t))) {
      return +m[1] > 0 && +m[1] <= 60 ? found(addDays(today, +m[1]), m[0].trim()) : null;
    }
    if (/ (next week|la semaine prochaine) /.test(t)) {
      const toMonday = ((8 - today.getDay()) % 7) || 7;
      return found(addDays(today, toMonday), "next week");
    }
    const words = t.trim().split(/\s+/);
    for (let i = 0; i + 1 < words.length; i++) {
      const a = words[i], b = words[i + 1];
      const day = /^\d{1,2}$/.test(a) ? +a : /^\d{1,2}$/.test(b) ? +b : 0;
      const word = /^\d{1,2}$/.test(a) ? b : a;
      if (!day || !Object.prototype.hasOwnProperty.call(MONTH_WORDS, word) || day > 31) continue;
      const month = MONTH_WORDS[word];
      let d = new Date(today.getFullYear(), month, day);
      if (d.getDate() !== day) return null;
      if (d < today) d = new Date(today.getFullYear() + 1, month, day);
      return found(d, a + " " + b);
    }
    if ((m = / (\d{1,2})\/(\d{1,2}) /.exec(t))) {
      const day = +m[1], month = +m[2] - 1;
      if (day < 1 || day > 31 || month < 0 || month > 11) return null;
      let d = new Date(today.getFullYear(), month, day);
      if (d.getDate() !== day) return null;
      if (d < today) d = new Date(today.getFullYear() + 1, month, day);
      return found(d, m[0].trim());
    }
    for (let i = 0; i < words.length; i++) {
      if (Object.prototype.hasOwnProperty.call(DAY_WORDS, words[i])) {
        const ahead = ((DAY_WORDS[words[i]] - today.getDay() + 7) % 7) || 7;
        return found(addDays(today, ahead), words[i]);
      }
    }
    return null;
  }

  const api = { iso, parseIso, addDays, startOf, daysBetween, dueLabel, readDate, short, dayMonth, full, time, plain };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SDDates = api;
})(typeof window !== "undefined" ? window : globalThis);
