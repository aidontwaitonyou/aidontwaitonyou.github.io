/* Val Next phone demo: call logic around the round-7 core. No network, no storage.
 * Works in the browser (window.ValApp) and in node (module.exports) for tests.
 */
(function (root) {
"use strict";
const Core = (typeof module !== "undefined" && module.exports) ? require("./core.js") : root.ValCore;

// Only businesses whose demo pages are already public are listed here.
const BUSINESSES = {
  "valor-plumbing": "Valor Plumbing",
  "bennett-plumbing": "Bennett Plumbing",
  "full-speed-plumbing": "Full Speed Plumbing and Drains",
};
const DEFAULT_SLUG = "valor-plumbing";


function businessFor(slug) {
  const s = String(slug || "").toLowerCase();
  return {slug: BUSINESSES[s] ? s : DEFAULT_SLUG, name: BUSINESSES[s] || BUSINESSES[DEFAULT_SLUG]};
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function fmtWindow(w) {
  if (!w) return "";
  if (typeof w === "string") return w;
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d)/.exec(w[0]), n = /T(\d\d)/.exec(w[1]);
  if (!m || !n) return String(w);
  const day = DAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()];
  const h = x => { x = +x; return (x % 12 || 12) + (x < 12 ? " AM" : " PM"); };
  return `${day} ${+m[2]}/${+m[3]}, ${h(m[4])} to ${h(n[1])} (preferred, not booked)`;
}
function fmtPhone(d) { return d && d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : (d || ""); }

const SUMMARY_FIELDS = [
  ["caller_name", "Caller name"], ["callback_number", "Callback number"], ["service_address", "Service address"],
  ["city", "City"], ["problem", "Problem"], ["urgency", "Urgency"], ["time_window", "Time window"],
  ["callback_needed", "Callback needed"], ["notes", "Notes"],
];
function summary(intake) {
  intake = intake || {};
  return SUMMARY_FIELDS.map(([k, label]) => {
    let v = intake[k];
    if (k === "time_window") v = fmtWindow(v);
    else if (k === "callback_number") v = fmtPhone(v);
    else if (k === "callback_needed") v = v ? "Yes" : "No";
    else if (k === "urgency") v = v === "urgent" ? "URGENT" : (v || "routine");
    return {key: k, label, value: v === undefined || v === null || v === "" ? "—" : String(v)};
  });
}

class ValCall {
  constructor(opts) {
    opts = opts || {};
    this.biz = businessFor(opts.slug);
    this.core = new Core.Conversation(opts.serviceCities || null);
    this.i = 0;
    this.callId = "web-" + Math.random().toString(36).slice(2, 10);
    this.nowIso = opts.nowIso || null;   // tests pin the clock; the page uses the real time
    this.last = null;
    this.ended = false;
    this.log = [];
  }
  greeting() {
    const g = `Hi, thanks for calling ${this.biz.name}. This is Val, an AI assistant. How can I help today?`;
    this.log.push(["Val", g]);
    return g;
  }
  askedField() { return this.last ? this.last.call_state.asked : "problem"; }
  // alts: [{transcript, confidence}] best first (browser speech alternatives).
  hear(alts) {
    if (this.ended) return {say: "", ended: true, out: this.last};
    if (typeof alts === "string") alts = [{transcript: alts}];
    alts = (alts || []).filter(a => a && typeof a.transcript === "string");
    let text = alts.length ? alts[0].transcript.trim() : "";
    this.log.push(["You", text]);
    let numberDisagree = false;
    if (this.askedField() === "callback_number" && alts.length > 1) {
      const top = Core.phoneNumber(text);
      const others = alts.slice(1).map(a => Core.phoneNumber(a.transcript)).filter(Boolean);
      if (top && others.some(n => n !== top)) numberDisagree = true;
    }
    // Disagreeing digit readings are never stored: the core treats an empty
    // transcript as unclear and asks for the number again (bounded retries).
    const out = this.core.turn({call_id: this.callId, turn_index: this.i++,
      transcript: numberDisagree ? "" : text, now_iso: this.nowIso, stt_confidence: null});
    let say = out.reply_text;
    if (this.biz.slug !== "valor-plumbing") say = say.replace(/\bValor Plumbing\b/g, this.biz.name);
    this.last = out;
    if (out.call_state.end_call) this.ended = true;
    this.log.push(["Val", say]);
    return {say, ended: this.ended, out, numberDisagree};
  }
  hangUp() {
    if (!this.ended) { this.hear("hang up"); this.log.pop(); this.log.pop(); }
    this.ended = true;
    return this.last;
  }
  summary() { return summary(this.last ? this.last.call_state.intake : {}); }
}

const api = {ValCall, businessFor, summary, fmtWindow, BUSINESSES};
if (typeof module !== "undefined" && module.exports) module.exports = api;
else root.ValApp = api;
})(typeof self !== "undefined" ? self : this);
