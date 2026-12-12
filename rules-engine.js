// OBD rule logic for the VacCtrl phone page.
// This is a copy of rulesService() / controlService() in firmware src/main.cpp (revD-0.4).
// Keep both in step: the page uses it for the live preview, the demo controller and checks.
(function (root) {
  "use strict";

  // id = firmware Signal enum. Ranges are for the editor; the firmware accepts -40..16383.
  const SIGNALS = [
    null,
    { id: 1, key: "rpm",  name: "Engine RPM",        unit: "rpm",  min: 0,   max: 8000, step: 100, pid: "0C" },
    { id: 2, key: "kmh",  name: "Speed",             unit: "km/h", min: 0,   max: 250,  step: 5,   pid: "0D" },
    { id: 3, key: "thr",  name: "Throttle",          unit: "%",    min: 0,   max: 100,  step: 5,   pid: "11" },
    { id: 4, key: "cool", name: "Coolant temp",      unit: "°C",   min: -40, max: 130,  step: 5,   pid: "05" },
    { id: 5, key: "load", name: "Engine load",       unit: "%",    min: 0,   max: 100,  step: 5,   pid: "04" },
    { id: 6, key: "ped",  name: "Accelerator pedal", unit: "%",    min: 0,   max: 100,  step: 5,   pid: "49" },
  ];
  const ACT_OPEN = 1;
  const ACT_CLOSE = 2;
  const OP_GE = 0;
  const OP_LE = 1;
  const MAX_RULES = 8;
  const MIN_HOLD_MS = 200;
  const NAME_MAX = 12;

  function condTrue(sig, op, value, values, fresh) {
    if (!sig || !SIGNALS[sig]) return false;
    if (!fresh[sig]) return false;                  // no data = condition false
    return op === OP_GE ? values[sig] >= value : values[sig] <= value;
  }

  function ruleTrue(rule, values, fresh) {
    const a = condTrue(rule.a[0], rule.a[1], rule.a[2], values, fresh);
    if (!rule.b[0]) return a;
    const b = condTrue(rule.b[0], rule.b[1], rule.b[2], values, fresh);
    return rule.j ? a || b : a && b;
  }

  // One engine per controller (or per preview). step() is called every loop with the time in ms.
  class RuleEngine {
    constructor() {
      this.since = new Array(MAX_RULES).fill(0);
      this.mask = 0;          // bit i = rule i true now
      this.latched = false;   // user overrode a rule: wait until nothing is true
      this.force = 0;         // +1 forced ACTIVE, -1 forced INACTIVE, 0 none
      this.until = 0;
      this.firing = -1;
    }

    step(rules, values, fresh, now, opts) {
      const enabled = opts.enabled;
      const openIsActive = opts.openIsActive;
      if (this.force && now >= this.until) this.force = 0;      // controlService(): hold ran out
      if (!enabled || rules.length === 0) {
        this.mask = 0;
        this.latched = false;
        this.since.fill(0);
        return;
      }
      let winner = -1;
      let mask = 0;
      rules.forEach((rule, i) => {
        if (!(rule.on && ruleTrue(rule, values, fresh))) {
          this.since[i] = 0;
          return;
        }
        mask |= 1 << i;
        if (!this.since[i]) this.since[i] = now || 1;
        if (winner < 0 && now - this.since[i] >= rule.ms) winner = i;
      });
      this.mask = mask;
      if (this.latched) {
        if (!mask) this.latched = false;
        return;
      }
      if (winner >= 0) {
        const open = rules[winner].act === ACT_OPEN;
        this.force = open === !!openIsActive ? 1 : -1;
        this.until = now + Math.max(rules[winner].hold, MIN_HOLD_MS);
        this.firing = winner;
      }
    }

    // The switch or the phone was used while a rule was forcing the flap.
    userOverride() {
      if (this.force) {
        this.force = 0;
        this.latched = true;
      }
    }

    activeRule() {
      return this.force ? this.firing : -1;
    }
  }

  function sanitizeName(text) {
    return String(text || "").replace(/[^A-Za-z0-9 \-_.+/%<>]/g, "").slice(0, NAME_MAX);
  }

  function blankRule() {
    return { n: "New rule", on: 1, act: ACT_OPEN, a: [1, OP_GE, 3500], j: 0, b: [0, OP_GE, 0], ms: 0, hold: 3000 };
  }

  function cloneRule(rule) {
    return JSON.parse(JSON.stringify(rule));
  }

  // Returns "" when the rule can be sent, else the reason.
  function validateRule(rule) {
    const inRange = v => Number.isInteger(v) && v >= -40 && v <= 16383;
    if (!SIGNALS[rule.a[0]]) return "pick a signal";
    if (!inRange(rule.a[2])) return "first value out of range";
    if (rule.b[0] && !SIGNALS[rule.b[0]]) return "second signal unknown";
    if (rule.b[0] && !inRange(rule.b[2])) return "second value out of range";
    if (rule.act !== ACT_OPEN && rule.act !== ACT_CLOSE) return "pick OPEN or CLOSE";
    if (!Number.isInteger(rule.ms) || rule.ms < 0 || rule.ms > 60000) return "'for at least' must be 0-60 s";
    if (!Number.isInteger(rule.hold) || rule.hold < MIN_HOLD_MS || rule.hold > 60000) return "'keep' must be 0.2-60 s";
    return "";
  }

  // RULE i on,act,sigA,opA,valA,join,sigB,opB,valB,onMs,holdMs,name
  function ruleToCommand(index, rule) {
    const b = rule.b[0] ? rule.b : [0, 0, 0];
    const fields = [rule.on ? 1 : 0, rule.act, rule.a[0], rule.a[1], rule.a[2], rule.j ? 1 : 0,
                    b[0], b[1], b[2], rule.ms, rule.hold];
    return `RULE ${index} ${fields.join(",")},${sanitizeName(rule.n)}`;
  }

  function condText(cond) {
    const s = SIGNALS[cond[0]];
    if (!s) return "?";
    return `${s.name} ${cond[1] === OP_GE ? "≥" : "≤"} ${cond[2]} ${s.unit}`;
  }

  function seconds(ms) {
    return (ms / 1000).toFixed(ms % 1000 ? 1 : 0) + " s";
  }

  function describeRule(rule) {
    let text = "When " + condText(rule.a);
    if (rule.b[0]) text += (rule.j ? " OR " : " AND ") + condText(rule.b);
    if (rule.ms) text += ` for ${seconds(rule.ms)}`;
    text += ` → flap ${rule.act === ACT_OPEN ? "OPEN" : "CLOSED"}`;
    text += `, kept ${seconds(rule.hold)} after.`;
    return text;
  }

  // Starting points; every value can be edited after adding.
  const PRESETS = [
    { title: "Sport: open above 3500 rpm",
      rule: { n: "Sport RPM", on: 1, act: ACT_OPEN, a: [1, OP_GE, 3500], j: 0, b: [0, 0, 0], ms: 0, hold: 3000 } },
    { title: "Open on hard throttle (70 %)",
      rule: { n: "Hard throttle", on: 1, act: ACT_OPEN, a: [3, OP_GE, 70], j: 1, b: [6, OP_GE, 70], ms: 300, hold: 4000 } },
    { title: "Launch: open when slow + throttle",
      rule: { n: "Launch", on: 1, act: ACT_OPEN, a: [2, OP_LE, 20], j: 0, b: [3, OP_GE, 60], ms: 0, hold: 3000 } },
    { title: "Highway quiet: close cruising ≥ 100 km/h",
      rule: { n: "Highway", on: 1, act: ACT_CLOSE, a: [2, OP_GE, 100], j: 0, b: [3, OP_LE, 30], ms: 2000, hold: 2000 } },
    { title: "Cold start quiet: close below 40 °C",
      rule: { n: "Cold start", on: 1, act: ACT_CLOSE, a: [4, OP_LE, 40], j: 0, b: [0, 0, 0], ms: 0, hold: 1000 } },
    { title: "Idle quiet: close standing at idle",
      rule: { n: "Idle quiet", on: 1, act: ACT_CLOSE, a: [1, OP_LE, 1000], j: 0, b: [2, OP_LE, 3], ms: 5000, hold: 1000 } },
  ];

  const api = {
    SIGNALS, ACT_OPEN, ACT_CLOSE, OP_GE, OP_LE, MAX_RULES, MIN_HOLD_MS, NAME_MAX, PRESETS,
    RuleEngine, ruleTrue, sanitizeName, blankRule, cloneRule, validateRule, ruleToCommand, describeRule,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.VacRules = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
