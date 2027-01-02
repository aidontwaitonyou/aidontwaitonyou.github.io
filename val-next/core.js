/* Val Next conversation core: JavaScript port of ChatGPT's round-8 core
 * (val-next/core/conversation.py @ ffe4635, tests @ 09847f3, + policy.next_window).
 * No network, no storage, no side effects. One Conversation per call.
 * Faithful port, checked by parity tests that replay the Python core's
 * recorded replies and call state turn by turn.
 */
(function (root) {
"use strict";

const REQUIRED = ["problem", "service_address", "city", "caller_name", "callback_number"];
const PROMPTS = {
  problem: "What's going on with the plumbing?",
  service_address: "What's the street address?",
  city: "What city is that in?",
  caller_name: "What's your name?",
  callback_number: "What's the best ten-digit callback number?",
};
const WORDS = {};
"zero one two three four five six seven eight nine".split(" ").forEach((w, i) => { WORDS[w] = String(i); });
WORDS.oh = "0";

const SFX = "(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|way|court|ct|place|pl|boulevard|blvd|highway|hwy|terrace|trail)";
const ADDRESS_SRC = "(?<![\\w-])\\d{1,6}\\s+[\\w .'-]+?\\b" + SFX + "\\b(?:\\s+" + SFX + "\\b)*(?:\\s+(?:NE|NW|SE|SW|North|South|East|West)\\b)?";
const ADDRESS = new RegExp(ADDRESS_SRC, "i");
const ADDRESS_CANDIDATE_SRC = "(?<![\\w-])\\d{1,6}(?:st|nd|rd|th|[a-z])?[ -]+(?:\\d{1,4}(?:st|nd|rd|th)?\\s+)?[a-z][a-z0-9 .'-]{0,95}";
const NAME = /\b(?:my name is|name is|this is|name's)\s+([a-z][a-z' -]{0,60}?)(?=\s+(?:and|phone|number|address|in)\b|[,.!?]|$)/i;
const LABELS = {"name": "caller_name", "number": "callback_number", "phone": "callback_number",
  "callback number": "callback_number", "phone number": "callback_number",
  "address": "service_address", "street address": "service_address", "city": "city",
  "problem": "problem"};
const FIELD_NAMES = {caller_name: "name", callback_number: "callback number",
  service_address: "street address", city: "city", problem: "plumbing problem"};
const YES_SRC = "(?:(?:yes|yeah|yep|yup|correct|right|okay|ok|sure|absolutely|that's right|that is right|that's correct|that is correct|that works|sounds good|perfect)(?: (?:yes|that's right|that is right|that's correct|that is correct|correct|right|that works|that works for me|works for me|sounds good|please|thank you|thanks|perfect))*)";
const NO_SRC = "(?:(?:no|nope|not right|that's wrong|that doesn't work(?: for me)?|doesn't work(?: for me)?|not quite|not correct|no thanks|no thank you)(?: (?:that's wrong|that doesn't work(?: for me)?|not right|sorry|thanks|thank you))*)";
const REPEAT = /\b(?:repeat|say that again|what did you say|come again|pardon)\b/i;
const GOODBYE_SRC = "(?:(?:no )?(?:that's|that is) (?:it|all)(?: i need)?|nothing else|(?:(?:thanks|thank you|okay|ok|never mind|nevermind) )?(?:bye|goodbye)|i have to go|hang up)(?: (?:thanks|thank you|bye|goodbye|please))*";
const CANCEL_SRC = "(?:actually )?(?:never mind|nevermind|cancel (?:that|it|the request|the callback)|i'll call back(?: later)?|i will call back(?: later)?)(?: (?:i'll call back(?: later)?|i will call back(?: later)?|bye|goodbye|thanks|thank you))*";
const CORRECTION = /\b(?:actually|correction|i meant|not quite|wrong|change|instead|sorry,? (?:it's|it is))\b/i;
const LABEL = /\b(?:my |the )?(callback number|phone number|street address|address|name|number|phone|city|problem)\s*(?:is|should be|was|to|:|=)\s*(.+)/i;
const PHONE_LABEL_SRC = "\\b(?:callback number|phone number|callback|phone|number)\\s*(?:is|should be|was|to|:|=)?\\s*";
const DIGIT_TOKEN = "(?:\\d+|\\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\\b)";
const PHONE_RUN_SRC = DIGIT_TOKEN + "(?:[\\s().,+-]*" + DIGIT_TOKEN + ")*";
const NON_VALUE_SRC = "(?:blah(?: blah)*|look|huh|what|um+|uh+|hey(?: hey)*|yes|no|okay|ok|" +
  "i(?:'m| am)?|my|you|you will|you can|you are|you know|it is|that's|that is|" +
  "i will|i can|i think|i guess|i mean|i said|i see|that's it|anything else|" +
  "not sure|no idea|unknown|unintelligible|inaudible)";
const SUSPECT_WORDS = {
  city: new Set(["great hope", "call me"]),
  caller_name: new Set(["one", "come read", "step more", "call me"]),
};
const SUSPECT_STREET_SRC = "(?:\\d{1,6}\\s+per\\s+\\d{1,6}|\\d{1,6}\\s+(?:call me|come read|step more))";
const BARE_STREET_SRC = "\\d{1,6}[ -]+" + SFX + "(?:\\s+(?:NE|NW|SE|SW|North|South|East|West))?";
const CITY_ALIASES = {"lake taps": "Lake Tapps", "bonnie lake": "Bonney Lake"};
const STATUS_QUESTION = /\b(?:on (?:the|their|his|her) way|(?:did|have|has|will) (?:you|anyone|someone) (?:tell|notify|contact|call|send|dispatch)|when (?:will|can) (?:someone|the plumber|they|you) (?:call|arrive|come|be there)|(?:is|will) (?:someone|anyone|a plumber) (?:coming|call(?:ing)?))\b/i;
const LEADING_YES = /^(?:yes|yeah|yep|yup)\b/i;
const YES_TAIL_SRC = "(?:my|i|(?:i'm|i am) (?:fine|good|okay|ok)|" +
  "(?:uh|um|oh|okay|ok|right|correct|sure|fine|good|thanks|thank you|please|" +
  "that works|that's right|that is right|sounds good|that's correct)(?: (?:thanks|thank you|please|uh|um))?)";
const NEG_URG = /\b(?:not|no|isn't|is not|wasn't|was not)\s+(?:an?\s+)?(?:emergency|urgent)\b|\b(?:non[- ]emergency|not urgent|no rush|can wait)\b/i;
const NEG_URG_G = new RegExp(NEG_URG.source, "gi");
const POS_URG = /\b(?:emergency|urgent|burst pipe|flooding|right now|someone today|can't wait|cannot wait|active leak|asap)\b/i;
const WATER_INCIDENT = /\b(?:burst (?:water )?pipes?|(?:water )?pipes? (?:has |have )?(?:just )?burst|flooding|water everywhere)\b/i;
const WATER_NEGATED_G = /\b(?:no|not) (?:an? )?(?:burst (?:water )?pipes?|flooding|water everywhere)\b/gi;
const DANGER = /\b(?:gas smell|smell gas|gas leak|electrical danger|burst gas (?:pipe|line)|gas (?:pipe|line) (?:has )?(?:just )?(?:burst|ruptured))\b/i;
const WATER_SAFETY = "If water is still leaking and you can safely reach it, turn off the main water shutoff valve.";
const WINDOW_REQUEST_SRC = "(?:(?:no|actually|yes(?: but)?|yeah(?: but)?) )?" +
  "(?:(?:can you do|could you do|how about|what about|i(?:'d| would) prefer|i need) )?" +
  "(?:(?:on )?(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week)" +
  "(?: (?:morning|afternoon|evening))?|(?:this |next )?(?:morning|afternoon|evening)|" +
  "(?:a |another |different )?(?:later|earlier) (?:time|window)|(?:a )?different (?:day|time|window)|change the time)" +
  "(?: (?:instead|please|would be better|works better|if possible))?";

// Python re.fullmatch equivalent.
function full(src, flags) { return new RegExp("^(?:" + src + ")$", flags || "i"); }
const YES = full(YES_SRC), NO = full(NO_SRC), GOODBYE = full(GOODBYE_SRC), CANCEL = full(CANCEL_SRC);
const WINDOW_REQUEST = full(WINDOW_REQUEST_SRC);
const NON_VALUE = full(NON_VALUE_SRC), SUSPECT_STREET = full(SUSPECT_STREET_SRC), BARE_STREET = full(BARE_STREET_SRC);
const ADDRESS_CANDIDATE_FULL = full(ADDRESS_CANDIDATE_SRC), YES_TAIL = full(YES_TAIL_SRC);

function intentText(text) {
  return text.toLowerCase().replace(/\u2019/g, "'").replace(/[^\p{L}\p{N}_' ]+/gu, " ").replace(/\s+/g, " ").trim();
}
function isYes(text) { return YES.test(intentText(text)); }
function affirmativeReply(text) {
  if (isYes(text)) return true;
  const t = intentText(text);
  const lead = LEADING_YES.exec(t);
  if (!lead || text.includes("?") || CORRECTION.test(text) || LABEL.test(text) || STATUS_QUESTION.test(text)) return false;
  return YES_TAIL.test(t.slice(lead[0].length).trim());
}
function isNo(text) { return NO.test(intentText(text)); }
function explicitCancel(text) {
  const t = intentText(text);
  return /^(?:actually )?cancel (?:that|it|the request|the callback)(?: (?:i|we) .+)?$/.test(t) ||
    /^(?:actually )?(?:never mind |nevermind )?(?:i'll|i will) call back(?: later)?(?: (?:bye|thanks|goodbye))?$/.test(t) ||
    /^(?:actually )?(?:never mind |nevermind )?(?:i|we) fixed it(?: myself| ourselves)?$/.test(t);
}
function isGoodbye(text) {
  const t = intentText(text);
  return GOODBYE.test(t) || CANCEL.test(t) || explicitCancel(text);
}
function fieldReference(text) {
  let t = intentText(text);
  t = t.replace(/^(?:no |actually |sorry |the |my |a |an )+/, "");
  t = t.replace(/ (?:is|was) (?:wrong|incorrect)$/, "");
  return Object.prototype.hasOwnProperty.call(LABELS, t) ? LABELS[t] : null;
}
function urgency(text) {
  const normalized = text.toLowerCase().replace(/\u2019/g, "'");
  const neg = NEG_URG.test(normalized);
  const positive = normalized.replace(NEG_URG_G, " ").replace(WATER_NEGATED_G, " ");
  if (POS_URG.test(positive) || WATER_INCIDENT.test(positive)) return true;
  return neg ? false : null;
}
function isDigits(s) { return /^\d+$/.test(s); }
function phoneNumber(text) {
  const tokens = text.toLowerCase().match(/[a-z]+|\d+/g) || [];
  const runs = []; let current = "";
  for (const token of tokens) {
    if (isDigits(token) || Object.prototype.hasOwnProperty.call(WORDS, token)) {
      current += Object.prototype.hasOwnProperty.call(WORDS, token) ? WORDS[token] : token;
    } else {
      if (current) runs.push(current);
      current = "";
    }
  }
  if (current) runs.push(current);
  if (runs.length !== 1) return null;
  let digits = runs[0];
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits.length === 10 ? digits : null;
}
function clean(text) { return text.replace(/^[ \t\n,.!?]+|[ \t\n,.!?]+$/g, ""); }
function normalizeAddress(text) {
  text = text.replace(/(?<=\d),(?=\d{3}\b)/g, "");
  return text.replace(/(?<![\w-])(\d{1,6}(?:st|nd|rd|th|[a-z])?),\s+(?=[a-z])/gi, "$1 ");
}
function splitOnce(value, re) {
  const m = re.exec(value);
  return m ? value.slice(0, m.index) : value;
}
function addressCandidate(value) {
  value = normalizeAddress(value);
  value = splitOnce(value, /,\s*|\s+in\s+/i);
  value = clean(value);
  if (phoneNumber(value) || BARE_STREET.test(value) || SUSPECT_STREET.test(value)) return null;
  const streetWords = value.replace(/^\d{1,6}(?:st|nd|rd|th|[a-z])?[ -]+/i, "");
  if (NON_VALUE.test(intentText(streetWords))) return null;
  return ADDRESS_CANDIDATE_FULL.test(value) ? value : null;
}
function pyIsLower(s) { return /[a-z]/.test(s) && !/[A-Z]/.test(s); }
function pyTitle(s) { return s.replace(/[A-Za-z]+/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase()); }
function validValue(field, value, opts) {
  const spelled = !!(opts && opts.spelled);
  value = clean(String(value));
  if (!value || isYes(value) || isNo(value) || isGoodbye(value) || REPEAT.test(value)) return null;
  if (field === "callback_number") return phoneNumber(value);
  if (field === "service_address") return addressCandidate(value);
  if (field === "caller_name" || field === "city") {
    if (NON_VALUE.test(intentText(value)) || (!spelled && SUSPECT_WORDS[field].has(intentText(value)))) return null;
    if (!/^[a-zA-Z][a-zA-Z' -]{0,60}$/.test(value) || urgency(value) !== null) return null;
    if (/\b(?:yes|no|works|thanks|plumbing|please|need|leak|address|number|city|name|wrong|correct|sorry|can't|cannot|don't|know)\b/i.test(value)) return null;
    if (field === "city" && Object.prototype.hasOwnProperty.call(CITY_ALIASES, value.toLowerCase())) return CITY_ALIASES[value.toLowerCase()];
    return pyIsLower(value) ? pyTitle(value) : value;
  }
  return value.length <= 500 ? value : null;
}
function labeledPhone(text) {
  const found = [];
  const re = new RegExp(PHONE_LABEL_SRC, "gi");
  let label;
  while ((label = re.exec(text)) !== null) {
    if (label[0].length === 0) re.lastIndex++;
    const rest = text.slice(label.index + label[0].length).replace(/^[ :+(,]+/, "");
    const m = new RegExp("^" + PHONE_RUN_SRC, "i").exec(rest);
    if (m) { const num = phoneNumber(m[0]); if (num) found.push(num); }
  }
  return found.length && new Set(found).size === 1 ? found[0] : null;
}
function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function extractFields(text, asked, have) {
  have = have || {};
  text = clean(text);
  if (!text || REPEAT.test(text) || isGoodbye(text) || isYes(text) || isNo(text)) return {};
  const out = {};
  const label = LABEL.exec(text);
  if (label) {
    const key = LABELS[label[1].toLowerCase()];
    if (key !== "callback_number") {
      const value = validValue(key, label[2]);
      if (value) out[key] = value;
    }
  }
  const phone = labeledPhone(text);
  if (phone) out.callback_number = phone;
  else if (asked === "callback_number") { const num = phoneNumber(text); if (num) out.callback_number = num; }
  let addrText = normalizeAddress(text);
  addrText = addrText.replace(new RegExp(PHONE_RUN_SRC, "gi"), m => (phoneNumber(m) ? " ".repeat(m.length) : m));
  const addr = ADDRESS.exec(addrText);
  let validAddr;
  if (addr && (validAddr = validValue("service_address", addr[0]))) {
    out.service_address = validAddr;
    let rest = clean(addrText.slice(addr.index + addr[0].length));
    rest = rest.replace(/^in\s+/i, "");
    rest = splitOnce(rest, /[,.!?]|\band\b/i);
    if (rest && !/\b(?:my|phone|name|number)\b/i.test(rest)) {
      const city = validValue("city", rest);
      if (city) out.city = city;
    }
  } else if (asked === "service_address") {
    const candidate = clean(addrText.replace(/^(?:(?:oh|well|um|uh)[, ]+)?(?:it's|it is|the address is|my address is)\s+/i, ""));
    const m = /^(.+?)(?:,\s*|\s+in\s+)([a-z][a-z' -]+)$/i.exec(candidate);
    let val, city;
    if (m && (val = validValue("service_address", m[1]))) {
      out.service_address = val;
      if ((city = validValue("city", m[2]))) out.city = city;
    } else if ((val = validValue("service_address", candidate))) {
      out.service_address = val;
    }
  }
  const name = NAME.exec(text);
  if (name) { const val = validValue("caller_name", name[1]); if (val) out.caller_name = val; }
  if (!have.problem && asked === "problem" && Object.keys(out).length) {
    const pm = /\b(?:i(?:'ve| have) got|i have|we have|there(?:'s| is)|my problem is|the problem is)\s+(.+?)(?=\s+at\s+\d|[.!?]|$)/i.exec(text);
    if (pm && /\b(?:leak\w*|clog\w*|drain|pipe|sink|toilet|water|sewer|faucet|install\w*|plumb\w*|repair\w*)\b/i.test(pm[1])) out.problem = clean(pm[1]);
  }
  if (asked && !hasOwn(out, asked) && !Object.keys(out).length) {
    if (asked !== "problem" && urgency(text) !== null) return out;
    let val = text.replace(/^(?:it's|it is|i'm|my name is|this is|in)\s+/i, "");
    val = validValue(asked, val);
    if (val) out[asked] = val;
  }
  if (!asked && !have.problem && !Object.keys(out).length) out.problem = text;
  return out;
}
function spelledName(text) {
  const t = text.replace(/^(?:it's|it is|spelled|i spell it)\s+/i, "");
  const tokens = t.match(/[a-zA-Z]+/g) || [];
  if (tokens.length >= 2 && tokens.length <= 40 && tokens.every(x => x.length === 1 || x.toLowerCase() === "space")) {
    const joined = tokens.map(x => (x.toLowerCase() === "space" ? " " : x)).join("");
    return joined.split(/\s+/).filter(Boolean).map(p => p[0].toUpperCase() + p.slice(1).toLowerCase()).join(" ");
  }
  return null;
}

// ---- time helpers (America/Los_Angeles) ----
const TZ = "America/Los_Angeles";
const DTF = new Intl.DateTimeFormat("en-US", {timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit",
  day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "long"});
function laParts(ms) {
  const p = {};
  for (const x of DTF.formatToParts(new Date(ms))) p[x.type] = x.value;
  return {y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second, weekday: p.weekday};
}
function laOffsetMin(ms) {
  const p = laParts(ms);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}
function laToMs(y, mo, d, h) {
  let guess = Date.UTC(y, mo - 1, d, h) - laOffsetMin(Date.UTC(y, mo - 1, d, h)) * 60000;
  guess = Date.UTC(y, mo - 1, d, h) - laOffsetMin(guess) * 60000;
  return guess;
}
function pad(n) { return String(n).padStart(2, "0"); }
function isoLA(ms) {
  const p = laParts(ms), off = laOffsetMin(ms), sign = off < 0 ? "-" : "+", a = Math.abs(off);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
function parseIso(s) {
  const ms = Date.parse(s);
  if (isNaN(ms)) throw new Error("bad iso " + s);
  if (!/(?:Z|[+-]\d\d:?\d\d)$/.test(s)) throw new Error("timezone-aware clock required");
  return ms;
}
function nextWindow(nowMs) {
  const p0 = laParts(nowMs);
  for (let offset = 0; offset < 8; offset++) {
    const dayUtc = new Date(Date.UTC(p0.y, p0.mo - 1, p0.d + offset));
    const dow = dayUtc.getUTCDay(); // 0 Sun .. 6 Sat
    if (dow === 0 || dow === 6) continue;
    for (const hour of [9, 11, 13, 15]) {
      const start = laToMs(dayUtc.getUTCFullYear(), dayUtc.getUTCMonth() + 1, dayUtc.getUTCDate(), hour);
      if (start >= nowMs + 3600000) return [isoLA(start), isoLA(start + 7200000)];
    }
  }
  throw new Error("no window");
}
function hourLabel(ms) {
  const h = laParts(ms).h, h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${h < 12 ? "AM" : "PM"}`;
}

const MAX_FIELD_REPAIRS = 3, MAX_CLARIFICATION_REPAIRS = 3, MAX_WINDOW_REPAIRS = 3, MAX_DECLINES = 3, MAX_URGENT_REPAIRS = 3;

function pyRepr(s) {
  s = String(s).replace(/\\/g, "\\\\");
  if (s.includes("'") && !s.includes('"')) return '"' + s + '"';
  return "'" + s.replace(/'/g, "\\'") + "'";
}

class Conversation {
  constructor(serviceCities) {
    this.serviceCities = (serviceCities == null) ? null :
      new Set(serviceCities.filter(c => c.trim()).map(c => {
        const k = c.trim().toLowerCase();
        return (hasOwn(CITY_ALIASES, k) ? CITY_ALIASES[k] : c.trim()).toLowerCase();
      }));
    this.spelledValues = {};
    this.intake = {};
    this.urgent = false; this.danger = false;
    this.asked = "problem"; this.phase = "collect";
    this.lastReply = ""; this.lastQuestion = "";
    this.correctionAttempts = {};
    this.deferred = new Set(); this.confirmed = new Set(); this.pending = new Set();
    this.spelling = false; this.extraNotes = [];
    this.fieldRepairs = {}; this.clarificationRepairs = 0; this.windowRepairs = 0;
    this.windowDeclines = 0; this.urgentRepairs = 0; this.unconfirmedCandidates = {};
    this.windowUnconfirmed = false; this.window = null; this.declinedUntil = null;
    this.escalationRequested = false; this.correctionField = null;
    this.callId = null; this.lastIndex = -1; this.lastOut = null;
    this.waterSafetyPending = false; this.waterSafetyGiven = false;
  }
  _candidate(field, value, spelled) {
    value = validValue(field, value, {spelled});
    if (!value) return null;
    if (field === "city" && this.serviceCities !== null && !this.serviceCities.has(value.toLowerCase()) && !spelled) return null;
    if (field === "caller_name" && !spelled) {
      if (/^(?:call|come|tell|give|help|let|ask|show) (?:me|you|him|her|them|us|here|there|back)$/.test(intentText(value))) return null;
      if (hasOwn(WORDS, intentText(value))) return null;
    }
    return value;
  }
  _missing() { return REQUIRED.filter(k => !this.intake[k]); }
  _rememberCandidate(field, raw) {
    const previous = this.intake[field];
    let candidate = previous;
    if (!candidate && raw && field === "callback_number") {
      const matches = raw.match(new RegExp(PHONE_RUN_SRC, "gi")) || [];
      if (matches.length === 1) {
        const digits = (matches[0].toLowerCase().match(/[a-z]+|\d+/g) || []).map(t => (hasOwn(WORDS, t) ? WORDS[t] : t)).join("");
        if (isDigits(digits) && digits.length >= 7 && digits.length <= 11) candidate = digits;
      }
    } else if (!candidate && raw && field === "service_address") {
      candidate = addressCandidate(normalizeAddress(clean(raw)));
    }
    if (candidate) this.unconfirmedCandidates[field] = String(candidate).slice(0, 120);
  }
  _markUnconfirmed(field, raw) {
    this._rememberCandidate(field, raw);
    delete this.intake[field];
    delete this.spelledValues[field];
    this.confirmed.delete(field); this.pending.delete(field); this.deferred.add(field);
  }
  _out(action, reply, o) {
    o = o || {};
    const end = !!o.end, status = o.status || "active", cancelled = !!o.cancelled;
    const alreadyEnded = this.phase === "ended";
    if (end) {
      if (this.phase === "correction") {
        if (this.correctionField) this._markUnconfirmed(this.correctionField);
        else {
          const fields = this.pending.size ? new Set(this.pending) : new Set(REQUIRED.filter(k => k !== "problem" && hasOwn(this.intake, k)));
          for (const k of fields) this._markUnconfirmed(k);
        }
      }
      for (const k of REQUIRED) {
        if (k !== "problem" && hasOwn(this.intake, k) && !this.confirmed.has(k)) this._markUnconfirmed(k);
      }
      if (this.urgent && !this.danger && !alreadyEnded) {
        if (cancelled) {
          delete this.intake.callback_needed; delete this.intake.time_window;
          this.extraNotes.push("caller cancelled urgent follow-up before close");
        } else if (!this.intake.callback_needed) {
          this.intake.callback_needed = true;
          this.intake.time_window = "ASAP - urgent follow-up needed";
          this.extraNotes.push("urgent call ended before follow-up confirmation");
        }
        if (reply) {
          if (!reply.toLowerCase().includes("can't confirm")) reply += " I can't confirm anyone has been notified or dispatched.";
          if (!reply.toLowerCase().includes("contact the office directly")) reply += " Please contact the office directly for urgent help.";
        }
      }
    }
    if (end && !alreadyEnded && !this.urgent && !this.danger && !cancelled && !this.intake.callback_number && reply) {
      if (!reply.toLowerCase().includes("contact the office directly")) reply += " I couldn't confirm a callback number. Please contact the office directly.";
    }
    if (this.waterSafetyPending && reply && !this.danger) {
      reply = WATER_SAFETY + " " + reply;
      this.waterSafetyPending = false;
      this.waterSafetyGiven = true;
    }
    this.lastReply = reply;
    if (action !== "repeat" && reply) this.lastQuestion = reply;
    if (this.deferred.size || this.extraNotes.length || this.windowUnconfirmed) {
      this.intake.notes = REQUIRED.filter(k => this.deferred.has(k)).map(k => FIELD_NAMES[k] + " unconfirmed" +
          (hasOwn(this.unconfirmedCandidates, k) ? ", heard " + pyRepr(this.unconfirmedCandidates[k]) : ""))
        .concat(this.windowUnconfirmed ? ["window not confirmed"] : [])
        .concat(this.extraNotes).join("; ");
    } else delete this.intake.notes;
    this.intake.urgency = this.urgent ? "urgent" : "routine";
    const asked = end ? null : (this.phase === "collect" ? this.asked : this.phase === "correction" ? this.correctionField : null);
    const missing = this._missing();
    if (asked && missing.includes(asked)) { missing.splice(missing.indexOf(asked), 1); missing.unshift(asked); }
    const out = {reply_text: reply, call_state: {status, action, urgent: this.urgent, danger: this.danger,
      missing, intake: JSON.parse(JSON.stringify(this.intake)), end_call: end, transfer: false, asked}};
    if (end) this.phase = "ended";
    this.lastOut = out;
    return out;
  }
  _collect(prefix) {
    prefix = prefix || "";
    const missing = this._missing().filter(k => !this.deferred.has(k));
    if (missing.length) { this.phase = "collect"; this.asked = missing[0]; return this._out("ask_field", prefix + PROMPTS[this.asked]); }
    return this._recap();
  }
  _intakeRepair(field, raw, o) {
    o = o || {};
    this.fieldRepairs[field] = (this.fieldRepairs[field] || 0) + 1;
    this._rememberCandidate(field, raw);
    if (this.fieldRepairs[field] >= MAX_FIELD_REPAIRS) {
      this._markUnconfirmed(field, raw);
      this.spelling = false;
      return this._collect(`I couldn't verify the ${FIELD_NAMES[field]}. `);
    }
    if (field === "callback_number") return this._out("ask_field", "Please repeat all ten digits slowly, in groups of three, three, and four. What's the best callback number?");
    if (hasOwn(SUSPECT_WORDS, field) && this.fieldRepairs[field] === 2) {
      this.spelling = true;
      const target = field === "caller_name" ? "your name" : "the city";
      return this._out("ask_field", `Could you spell ${target}, one letter at a time? Say space between words.`);
    }
    if (o.noisy || o.repeat) return this._out("repeat", (o.noisy ? "I didn't catch that. " : "") + (this.lastQuestion || PROMPTS[field]));
    return this._out("ask_field", PROMPTS[field]);
  }
  _windowUnresolved() {
    this.windowUnconfirmed = true;
    delete this.intake.time_window;
    this.window = null;
    let message = "I couldn't confirm a preferred time. No appointment is booked.";
    if (!this.intake.callback_number) message += " I couldn't verify a callback number. Please contact the office directly.";
    return this._out("close", message + " Thanks for calling.", {end: true, status: "ended"});
  }
  _windowRepair() {
    this.windowRepairs += 1;
    if (this.windowRepairs >= MAX_WINDOW_REPAIRS) return this._windowUnresolved();
    if (this.windowRepairs === 2) return this._out("offer_preference", "Just to clarify, does that time work for you? Please say yes or no.");
    return this._out("repeat", this.lastQuestion);
  }
  _unclearCorrection(now, repeatConfirmation) {
    this.clarificationRepairs += 1;
    if (this.clarificationRepairs < MAX_CLARIFICATION_REPAIRS) {
      if (repeatConfirmation) return this._out("repeat", this.lastQuestion);
      return this._askCorrection();
    }
    const fields = this.pending.size ? new Set(this.pending) : new Set(REQUIRED.filter(k => k !== "problem" && hasOwn(this.intake, k)));
    for (const k of fields) this._markUnconfirmed(k);
    this.correctionField = null; this.spelling = false; this.pending.clear();
    delete this.intake.time_window; delete this.intake.callback_needed;
    if (this.urgent) return this._urgentRequest();
    return this._windowUnresolved();
  }
  _recap(fields) {
    this.phase = "confirm"; this.asked = null;
    const base = (fields && fields.size) ? [...fields] : REQUIRED.filter(k => k !== "problem" && !this.confirmed.has(k));
    this.pending = new Set(base.filter(k => !this.deferred.has(k)));
    const parts = [];
    for (const k of ["caller_name", "service_address", "city", "callback_number", "problem"]) {
      if (!this.pending.has(k) || !this.intake[k]) continue;
      let value = this.intake[k];
      if (k === "callback_number") value = "callback " + [[0, 3], [3, 6], [6, 10]].map(([a, b]) => value.slice(a, b).split("").join(" ")).join(", ");
      if ((k === "city" || k === "caller_name") && (this.spelledValues[k] === value || (k === "caller_name" && !value.includes(" ")))) {
        const letters = value.split(/\s+/).filter(Boolean).map(w => w.toUpperCase().split("").join(" ")).join(" space ");
        value = `${value}, spelled ${letters}`;
      }
      parts.push(value);
    }
    let prefix = "";
    if (this.deferred.size) prefix = "I couldn't verify the " + REQUIRED.filter(k => this.deferred.has(k)).map(k => FIELD_NAMES[k]).join(" and ") + ". ";
    if (!parts.length) return this._out("confirm_intake", prefix + "I've recorded the details I could hear. Is the rest correct?");
    return this._out("confirm_intake", prefix + "I have " + parts.join(", ") + ". Is that correct?");
  }
  _declineWindow(now, requested) {
    this.windowDeclines += 1;
    if (requested) {
      const note = "unconfirmed caller time request: " + requested.slice(0, 120);
      if (!this.extraNotes.includes(note)) this.extraNotes.push(note);
    }
    if (this.windowDeclines >= MAX_DECLINES) return this._windowUnresolved();
    this.declinedUntil = parseIso(this.window[0]);
    const prefix = requested ? "The office would need to confirm exact availability for that time. Here's another possible window. " : "";
    return this._offer(now, prefix);
  }
  _offer(now, lead) {
    let base = now;
    if (this.declinedUntil !== null) base = Math.max(base, this.declinedUntil - 3600000 + 1000);
    this.window = nextWindow(base);
    this.windowRepairs = 0; this.windowUnconfirmed = false;
    const start = parseIso(this.window[0]), end = parseIso(this.window[1]);
    const day = laParts(start).weekday;
    this.phase = "window";
    return this._out("offer_preference", (lead || "") + `Would ${day}, ${hourLabel(start)} to ${hourLabel(end)}, work as your preferred window? This isn't a confirmed booking.`);
  }
  _urgentRequest() {
    this.windowUnconfirmed = false; this.urgentRepairs = 0;
    this.intake.time_window = "ASAP - urgent callback requested";
    this.intake.callback_needed = true;
    this.escalationRequested = true;
    this.phase = "urgent_recap";
    let reply = "I've recorded your urgent callback request here. I can't confirm anyone has been notified or dispatched. Is there anything else or any correction?";
    if (!this.intake.callback_number) reply = "I've recorded the urgent issue, but I couldn't confirm a callback number. I can't confirm anyone has been notified or dispatched. Please contact the office directly. Is there anything else?";
    return this._out("request_escalation", reply, {status: "escalation_requested"});
  }
  _askCorrection(field) {
    this.phase = "correction";
    this.correctionField = field || null;
    if (!field) return this._out("ask_correction", "Which detail should I correct: name, address, city, or callback number?");
    this._rememberCandidate(field);
    this.deferred.add(field);
    delete this.intake[field]; delete this.spelledValues[field];
    this.confirmed.delete(field);
    this.escalationRequested = false;
    delete this.intake.time_window; delete this.intake.callback_needed;
    if (hasOwn(SUSPECT_WORDS, field) && (this.correctionAttempts[field] || 0) >= 2) {
      this.spelling = true;
      const target = field === "caller_name" ? "your name" : "the city";
      return this._out("ask_correction", `Could you spell ${target}, one letter at a time? Say space between words.`);
    }
    if (field === "callback_number" && this.correctionAttempts[field]) return this._out("ask_correction", "Please repeat all ten digits slowly, in groups of three, three, and four. What's the best callback number?");
    return this._out("ask_correction", PROMPTS[field]);
  }
  _defer(field) {
    this._markUnconfirmed(field);
    this.correctionField = null; this.spelling = false;
    this.phase = "confirm";
    return this._recap();
  }
  _correction(text, now) {
    const label = LABEL.exec(text);
    let asked = this.correctionField || (label ? LABELS[label[1].toLowerCase()] : null);
    const ref = fieldReference(text);
    if (ref && !this.correctionField) {
      this.clarificationRepairs = 0;
      if ((this.correctionAttempts[ref] || 0) >= 3) return this._defer(ref);
      return this._askCorrection(ref);
    }
    if (asked && this.spelling && /\b(?:skip|can't|cannot|won't|don't know|rather not)\b/i.test(text)) return this._defer(asked);
    let updated = extractFields(text, asked, this.intake);
    if (!asked && !Object.keys(updated).length) {
      const num = phoneNumber(text);
      if (num) { asked = "callback_number"; updated[asked] = num; }
      else if (CORRECTION.test(text) && (text.match(new RegExp(PHONE_RUN_SRC, "gi")) || []).some(m => { const n = m.replace(/\D/g, "").length; return n >= 7 && n <= 11; })) asked = "callback_number";
    }
    let spelledField = null;
    let nm;
    if (asked && hasOwn(SUSPECT_WORDS, asked) && this.spelling && (nm = spelledName(text))) { updated[asked] = nm; spelledField = asked; }
    if (!Object.keys(updated).length && asked) {
      const stripped = text.replace(/^(?:no[,. ]+|actually[,. ]+|i meant\s+|it's\s+|it is\s+)+/i, "");
      const v = validValue(asked, stripped);
      if (v) updated[asked] = v;
    }
    const filtered = {};
    for (const [k, v] of Object.entries(updated)) {
      if (!REQUIRED.includes(k)) continue;
      const valid = this._candidate(k, v, k === spelledField);
      if (valid) filtered[k] = valid;
    }
    updated = filtered;
    if (!Object.keys(updated).length) {
      if (asked) {
        this._rememberCandidate(asked, text);
        this.correctionAttempts[asked] = (this.correctionAttempts[asked] || 0) + 1;
        if (this.correctionAttempts[asked] >= MAX_FIELD_REPAIRS) return this._defer(asked);
        return this._askCorrection(asked);
      }
      return this._unclearCorrection(now);
    }
    this.clarificationRepairs = 0;
    for (const [k, v] of Object.entries(updated)) {
      this.correctionAttempts[k] = (this.correctionAttempts[k] || 0) + 1;
      if (this.correctionAttempts[k] > MAX_FIELD_REPAIRS) { this.intake[k] = v; this._markUnconfirmed(k); continue; }
      this.intake[k] = v;
      delete this.spelledValues[k];
      if (k === spelledField) this.spelledValues[k] = v;
      this.deferred.delete(k);
      delete this.unconfirmedCandidates[k];
      this.confirmed.delete(k);
    }
    this.correctionField = null; this.spelling = false; this.escalationRequested = false;
    delete this.intake.time_window; delete this.intake.callback_needed;
    const missing = this._missing().filter(k => !this.deferred.has(k));
    if (missing.length) return this._collect();
    const recapFields = new Set(Object.keys(updated));
    for (const k of this.pending) if (!this.confirmed.has(k)) recapFields.add(k);
    return this._recap(recapFields);
  }
  turn(t) {
    if (this.callId === null) this.callId = t.call_id;
    if (t.call_id !== this.callId) throw new Error("Conversation must be scoped to one call");
    if (t.turn_index <= this.lastIndex) {
      if (t.turn_index === this.lastIndex && this.lastOut !== null) return this.lastOut;
      throw new Error("stale turn");
    }
    this.lastIndex = t.turn_index;
    if (this.phase === "ended") return this._out("close", "", {end: true, status: "ended"});
    const now = t.now_iso ? parseIso(t.now_iso) : Date.now();
    const text = clean(t.transcript).replace(/\u2019/g, "'");
    if (DANGER.test(text)) {
      this.danger = this.urgent = true;
      return this._out("safety_first", "Get to a safe location and call emergency services or the gas utility as appropriate. Do not delay for intake.", {end: true, status: "ended"});
    }
    const conf = t.stt_confidence;
    const noisy = !text || /^(?:hey[, ]*){3,}$/i.test(text) || (conf !== null && conf !== undefined && conf < 0.35);
    if (noisy || REPEAT.test(text)) {
      if (this.phase === "collect") return this._intakeRepair(this.asked, null, {noisy: !!noisy, repeat: !noisy});
      if (this.phase === "window") return this._windowRepair();
      if (this.phase === "correction") return this._correction("", now);
      if (this.phase === "confirm") return this._unclearCorrection(now, true);
      if (this.phase === "urgent_recap") {
        this.urgentRepairs += 1;
        if (this.urgentRepairs >= MAX_URGENT_REPAIRS) return this._out("close", "I couldn't hear you clearly. I can't confirm dispatch. Thanks for calling.", {end: true, status: "ended"});
      }
      return this._out("repeat", (noisy ? "I didn't catch that. " : "") + (this.lastQuestion || PROMPTS[this.asked || "problem"]));
    }
    const u = urgency(text);
    if (!this.waterSafetyGiven && WATER_INCIDENT.test(text.replace(WATER_NEGATED_G, " "))) this.waterSafetyPending = true;
    if (u !== null) {
      this.urgent = u;
      if (!u) { delete this.intake.time_window; delete this.intake.callback_needed; }
    }
    if (isGoodbye(text)) {
      return this._out("close", "Thanks for calling. Take care.", {end: true, status: "ended",
        cancelled: explicitCancel(text) || (!this.urgent && CANCEL.test(intentText(text)))});
    }
    if (this.phase === "urgent_recap" && STATUS_QUESTION.test(text) && !(CORRECTION.test(text) || LABEL.test(text))) {
      return this._out("urgent_status", "I've recorded the urgent request, but I can't confirm anyone was notified or when a plumber will call or arrive. Anything else?", {status: "escalation_requested"});
    }
    const inYesPhase = ["confirm", "window", "urgent_recap"].includes(this.phase);
    const yes = inYesPhase ? affirmativeReply(text) : isYes(text);
    let correction = CORRECTION.test(text) || LABEL.test(text);
    if (inYesPhase && LEADING_YES.test(intentText(text))) correction = correction || !!phoneNumber(text) || ADDRESS.test(text);
    if (this.phase === "correction") return this._correction(text, now);
    if (this.phase === "window" && !this.urgent && WINDOW_REQUEST.test(intentText(text)) &&
        !(LABEL.test(text) || phoneNumber(text) || ADDRESS.test(text))) return this._declineWindow(now, text);
    if (inYesPhase && correction && !isNo(text) && !yes) return this._correction(text, now);
    if (this.phase === "confirm") {
      if (yes) {
        for (const k of this.pending) this.confirmed.add(k);
        this.pending.clear();
        this.clarificationRepairs = 0;
        return this.urgent ? this._urgentRequest() : this._offer(now);
      }
      if (isNo(text) && this.pending.size === 1) {
        const field = [...this.pending][0];
        if ((this.correctionAttempts[field] || 0) >= 3) return this._defer(field);
        return this._askCorrection(field);
      }
      return this._correction(text, now);
    }
    if (this.phase === "window") {
      if (this.urgent) return this._urgentRequest();
      if (yes) {
        if (parseIso(this.window[0]) <= now) return this._offer(now);
        this.intake.time_window = this.window.slice();
        let message = "I've recorded that preferred window. I can't confirm a booking.";
        if (!this.intake.callback_number) message += " I couldn't confirm a callback number, so please contact the office directly.";
        return this._out("close", message + " Thanks for calling.", {end: true, status: "ended"});
      }
      if (isNo(text)) return this._declineWindow(now);
      return this._windowRepair();
    }
    if (this.phase === "urgent_recap") {
      if (isNo(text)) return this._out("close", "Thank you for calling. I can't confirm dispatch.", {end: true, status: "ended"});
      if (yes) return this._out("ask_correction", "What else should I note?");
      if (!this.urgent) return this._recap();
      if (correction || fieldReference(text) || phoneNumber(text)) return this._correction(text, now);
      if (["look", "huh", "what", "um", "uh"].includes(intentText(text))) {
        this.urgentRepairs += 1;
        if (this.urgentRepairs >= MAX_URGENT_REPAIRS) return this._out("close", "I couldn't hear you clearly. I can't confirm dispatch. Thanks for calling.", {end: true, status: "ended"});
        return this._out("repeat", "Could you repeat that? Is there anything else?");
      }
      this.urgentRepairs = 0;
      this.extraNotes.push(text.slice(0, 500));
      return this._out("urgent_note", "I've added that note here. Anything else?", {status: "escalation_requested"});
    }
    const priorAsked = this.asked;
    const fields = extractFields(text, this.asked, this.intake);
    let spelledField = null;
    if (this.asked && hasOwn(SUSPECT_WORDS, this.asked) && this.spelling) {
      const nm2 = spelledName(text);
      if (nm2) { fields[this.asked] = nm2; spelledField = this.asked; }
    }
    for (const [k, v0] of Object.entries(fields)) {
      let v;
      if (REQUIRED.includes(k) && (v = this._candidate(k, v0, k === spelledField))) {
        if (!this.confirmed.has(k)) {
          this.intake[k] = v;
          delete this.spelledValues[k];
          if (k === spelledField) this.spelledValues[k] = v;
          this.deferred.delete(k);
          delete this.unconfirmedCandidates[k];
          delete this.fieldRepairs[k];
        }
      }
    }
    if (!this.intake[priorAsked]) return this._intakeRepair(priorAsked, text);
    this.spelling = false;
    return this._collect();
  }
}

const api = {Conversation, phoneNumber, urgency, isYes, isNo, affirmativeReply, isGoodbye, extractFields,
  validValue, addressCandidate, spelledName, nextWindow, intentText, REQUIRED, PROMPTS};
if (typeof module !== "undefined" && module.exports) module.exports = api;
else root.ValCore = api;
})(typeof self !== "undefined" ? self : this);
