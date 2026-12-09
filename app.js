/* =====================================================================
   ADMX Guide - policy browser
   Reads Data/<APP_ID>/policies.json (produced by build_site.py).
   All DOM is built with textContent / createElement: policy text is never
   interpreted as HTML, and user search input is never used as a RegExp.
   ===================================================================== */
"use strict";

if (typeof APP_ID === "undefined") {
  throw new Error("APP_ID variable missing in application page.");
}

const DATA_URL = `../Data/${encodeURIComponent(APP_ID)}/policies.json`;
const PAGE_SIZE = 300;
const SEP = "\u0001";

const HIVE_LONG = { HKLM: "HKEY_LOCAL_MACHINE", HKCU: "HKEY_CURRENT_USER" };

let policies = [];
let showRemoved = false;                       // policies that newer template versions dropped are hidden unless asked for
let byId = new Map();
let searchIndex = [];
let treeNodes = new Map();          // pathKey -> {row, toggle, children}
let selectedPath = null;            // array of category names
let currentPolicy = null;
let shown = PAGE_SIZE;
let debounce = null;


/* ---------------- DOM helper ---------------- */

function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n[k] = v;
      else n.setAttribute(k, v);
    }
  }
  for (const kid of kids) {
    if (kid == null) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

const $ = id => document.getElementById(id);


/* ---------------- Boot ---------------- */

document.addEventListener("DOMContentLoaded", () => {
  const input = $("searchInput");
  if (input) {
    input.addEventListener("input", () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => { shown = PAGE_SIZE; renderList(); }, 120);
    });
  }
  const scope = $("scopeFilter");
  if (scope) scope.addEventListener("change", () => { shown = PAGE_SIZE; renderList(); });

  fetch(DATA_URL)
    .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then(data => {
      policies = data.policies || [];
      if (!policies.length) return showError("No policies found in dataset.");
      byId = new Map(policies.map(p => [p.id, p]));
      initRemovedToggle();
      buildSearchIndex();
      buildTree();
      initTreeControls();
      renderList();
      handleRoute();
    })
    .catch(err => { console.error(err); showError("Failed to load policy database."); });
});

window.addEventListener("hashchange", handleRoute);
window.addEventListener("popstate", handleRoute);


function showError(msg) {
  const list = $("policyList");
  if (list) list.replaceChildren(el("p", { class: "error", style: "color:#b91c1c;padding:12px", text: msg }));
}


/* ---------------- Search ---------------- */

function buildSearchIndex() {
  searchIndex = policies.map(p => {
    const reg = p.registry || {};
    const vals = (p.elements || []).flatMap(e => [e.valueName, e.label, ...(e.options || []).map(o => o.label)]);
    return {
      policy: p,
      name: (p.displayName + " " + p.name).toLowerCase(),
      cat: p.categoryPath.join(" ").toLowerCase(),
      reg: [...(reg.hives || []).map(h => `${h}\\${reg.key}`), reg.valueName, ...vals].filter(Boolean).join(" ").toLowerCase(),
      desc: (p.description || "").toLowerCase(),
    };
  });
}

/* Only applications with several template versions have removed policies; for them a checkbox appears. */
function initRemovedToggle() {
  const tools = document.querySelector(".header-tools");
  if (!tools || !policies.some(p => p.removed)) return;
  const box = el("input", { type: "checkbox", id: "showRemoved" });
  box.onchange = () => {
    showRemoved = box.checked;
    selectedPath = null;
    buildTree();
    shown = PAGE_SIZE;
    renderList();
  };
  tools.append(el("label", { class: "show-removed", title: "Policies that newer versions no longer have" }, box, "Show removed policies"));
}

function visible(p) { return showRemoved || !p.removed; }

function scopeOk(p) {
  if (!visible(p)) return false;
  const f = $("scopeFilter") ? $("scopeFilter").value : "";
  return !f || p.scope === "Both" || p.scope === f;
}

function runSearch(query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = [];
  for (const it of searchIndex) {
    if (!scopeOk(it.policy)) continue;
    let score = 0, ok = true;
    for (const t of terms) {
      let s = 0;
      if (it.name.includes(t)) s += 10;
      if (it.reg.includes(t)) s += 5;
      if (it.cat.includes(t)) s += 3;
      if (it.desc.includes(t)) s += 1;
      if (!s) { ok = false; break; }
      score += s;
    }
    if (ok) hits.push({ policy: it.policy, score });
  }
  hits.sort((a, b) => b.score - a.score || a.policy.displayName.localeCompare(b.policy.displayName));
  return hits.map(h => h.policy);
}

/* Highlight search terms in text without regexes or innerHTML. */
function highlight(text, query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [text];
  const lower = text.toLowerCase();
  const marks = [];
  for (const t of terms) {
    for (let i = lower.indexOf(t); i !== -1; i = lower.indexOf(t, i + t.length)) marks.push([i, i + t.length]);
  }
  marks.sort((a, b) => a[0] - b[0]);
  const out = [];
  let pos = 0;
  for (const [s, e] of marks) {
    if (s < pos) continue;
    if (s > pos) out.push(text.slice(pos, s));
    out.push(el("span", { class: "search-highlight", text: text.slice(s, e) }));
    pos = e;
  }
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}


/* ---------------- Category tree ---------------- */

function buildTree() {
  const root = {};
  for (const p of policies) {
    if (!visible(p)) continue;
    let node = root;
    for (const c of p.categoryPath) node = node[c] || (node[c] = {});
  }
  const container = $("categoryTree");
  if (!container) return;
  container.replaceChildren();
  treeNodes = new Map();
  renderTree(root, container, []);
}

function renderTree(node, parent, path) {
  for (const key of Object.keys(node).sort((a, b) => a.localeCompare(b))) {
    const full = [...path, key];
    const hasKids = Object.keys(node[key]).length > 0;
    const toggle = el("span", { class: "tree-toggle", text: hasKids ? "+" : "" });
    const label = el("span", { text: " " + key });
    const row = el("div", { class: "tree-node", role: "treeitem" }, toggle, label);
    const kids = el("div", { class: "tree-children" });
    treeNodes.set(full.join(SEP), { row, toggle, hasKids });

    toggle.onclick = e => {
      e.stopPropagation();
      if (hasKids) setExpanded(full.join(SEP), !row.classList.contains("expanded"));
    };
    label.onclick = e => {
      e.stopPropagation();
      selectCategory(full);
    };
    parent.append(row, kids);
    renderTree(node[key], kids, full);
  }
}

function setExpanded(pathKey, on) {
  const n = treeNodes.get(pathKey);
  if (!n || !n.hasKids) return;
  n.row.classList.toggle("expanded", on);
  n.toggle.textContent = on ? "−" : "+";
}

function expandPath(path) {
  for (let i = 1; i <= path.length; i++) setExpanded(path.slice(0, i).join(SEP), true);
}

function selectCategory(path) {
  for (const n of treeNodes.values()) n.row.classList.remove("selected");
  const n = treeNodes.get(path.join(SEP));
  if (n) n.row.classList.add("selected");
  selectedPath = path;
  const input = $("searchInput");
  if (input) input.value = "";
  expandPath(path);
  shown = PAGE_SIZE;
  renderList();
}

function initTreeControls() {
  const all = on => { for (const k of treeNodes.keys()) setExpanded(k, on); };
  if ($("expandAll")) $("expandAll").onclick = () => all(true);
  if ($("collapseAll")) $("collapseAll").onclick = () => all(false);
}


/* ---------------- Policy list ---------------- */

function renderList() {
  const list = $("policyList");
  if (!list) return;
  const query = (($("searchInput") || {}).value || "").trim();
  let items;

  if (query) {
    items = runSearch(query);
  } else if (selectedPath) {
    const pre = selectedPath;
    items = policies.filter(p => scopeOk(p) && pre.every((c, i) => p.categoryPath[i] === c));
    items.sort((a, b) => a.displayName.localeCompare(b.displayName));
  } else {
    // first render: keep the introduction that the page ships with (it is real content for visitors and crawlers)
    if (list.querySelector(".intro") && !list.dataset.introShown) { list.dataset.introShown = "1"; return; }
    list.replaceChildren(el("p", { text: "Select a category or search." }));
    return;
  }

  if (!items.length) {
    list.replaceChildren(el("p", { text: "No matching policies found." }));
    return;
  }

  const frag = document.createDocumentFragment();
  frag.append(el("div", { class: "sub", text: `${items.length} polic${items.length === 1 ? "y" : "ies"}` }));
  for (const p of items.slice(0, shown)) {
    const title = el("strong", null, ...highlight(p.displayName, query));
    const row = el("div", { class: "policy", tabindex: "0" }, title,
      el("span", { class: "pol-sub", text: p.categoryPath.slice(-1)[0] + " · " + p.scope
        + (p.removed ? ` · removed after ${p.until}` : p.since ? ` · new in ${p.since}` : "") }));
    row.onclick = () => { location.hash = encodeURIComponent(p.id); };
    row.onkeydown = e => { if (e.key === "Enter") row.onclick(); };
    frag.append(row);
  }
  if (items.length > shown) {
    frag.append(el("button", {
      class: "show-more", text: `Show more (${items.length - shown} remaining)`,
      onclick: () => { shown += PAGE_SIZE; renderList(); },
    }));
  }
  list.replaceChildren(frag);
}


/* ---------------- Formatting helpers (mirror build_site.py) ---------------- */

function fmtValue(v) {
  if (!v) return "—";
  if (v.type === "dword" || v.type === "qword") return String(v.value);
  if (v.type === "string") return `"${v.value}"`;
  if (v.type === "delete") return "(value deleted)";
  return "—";
}

function regLine(name, v) {
  const n = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  if (v.type === "dword") return `"${n}"=dword:${(Number(v.value) >>> 0).toString(16).padStart(8, "0")}`;
  if (v.type === "qword") {
    let big = BigInt.asUintN(64, BigInt(v.value));
    const bytes = [];
    for (let i = 0; i < 8; i++) { bytes.push((big & 255n).toString(16).padStart(2, "0")); big >>= 8n; }
    return `"${n}"=hex(b):${bytes.join(",")}`;
  }
  if (v.type === "string") return `"${n}"="${v.value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  if (v.type === "delete") return `"${n}"=-`;
  return "";
}

function regExample(p, state) {
  const r = p.registry;
  if (!r || !r.valueName || !r[state]) return "";
  const line = regLine(r.valueName, r[state]);
  if (!line) return "";
  return "Windows Registry Editor Version 5.00\n\n" +
    r.hives.map(h => `[${HIVE_LONG[h]}\\${r.key}]\n${line}`).join("\n\n") + "\n";
}

function elementDetails(e) {
  const t = e.type;
  if (t === "boolean") {
    return `Checked → ${fmtValue(e.trueValue || { type: "dword", value: 1 })}, unchecked → ${fmtValue(e.falseValue || { type: "dword", value: 0 })}`;
  }
  if (t === "decimal" || t === "longDecimal") {
    const bits = [];
    if (e.minValue !== undefined || e.maxValue !== undefined) bits.push(`Range ${e.minValue ?? "…"} – ${e.maxValue ?? "…"}`);
    if (e.default !== undefined) bits.push(`default ${e.default}`);
    if (e.storeAsText) bits.push("stored as text");
    return bits.join("; ") || "Number";
  }
  if (t === "text") return e.maxLength ? `Text, max length ${e.maxLength}` : "Text";
  if (t === "multiText") return "Multi-line text" + (e.maxStrings ? `, max strings ${e.maxStrings}` : "");
  if (t === "enum") {
    return el("ul", { class: "opts" }, ...(e.options || []).map(o =>
      el("li", null, el("code", { text: fmtValue(o.value) }), " — " + o.label)));
  }
  if (t === "list") {
    let s = e.explicitValue ? "List of name/value pairs"
      : `List; entries are numbered values (${e.valuePrefix || ""}1, ${e.valuePrefix || ""}2, …)`;
    return s + (e.additive ? " (additive)" : "");
  }
  return "";
}


/* ---------------- Policy details ---------------- */

function kvRow(k, v) {
  return el("tr", null, el("th", { text: k }), el("td", null, v));
}

/* Where the setting sits in the Group Policy Management Editor (same rule as gp_paths() in build_site.py) */
function gpPaths(p) {
  const roots = { Computer: ["Computer Configuration"], User: ["User Configuration"],
                  Both: ["Computer Configuration", "User Configuration"] }[p.scope] || [];
  return roots.map(r => [r, "Policies", "Administrative Templates", ...p.categoryPath].join(" › "));
}

function showPolicy(p) {
  currentPolicy = p;
  document.title = `${p.displayName} | ADMX Guide`;
  const pane = el("div", { class: "policy-pane" });
  pane.append(
    el("div", { class: "breadcrumb", text: p.categoryPath.join(" › ") }),
    el("h2", { text: p.displayName }),
  );

  const scopeText = { Computer: "Computer Configuration", User: "User Configuration", Both: "Computer and User Configuration" }[p.scope];
  const meta = el("tbody");
  meta.append(
    kvRow("Policy name", el("code", { text: p.name })),
    kvRow("Scope", scopeText),
    kvRow("Group Policy path", el("span", null, ...gpPaths(p).flatMap((t, i) => [i ? el("br") : null, el("code", { text: t })]))),
  );
  if (p.alsoIn && p.alsoIn.length) {                // the same policy in another application (set by the builder)
    meta.append(kvRow("Same policy in", el("span", null, ...p.alsoIn.flatMap((o, i) => [i ? ", " : null, el("a", {
      href: `../policies/${encodeURIComponent(o.app)}/${encodeURIComponent(o.id)}.html`, text: o.appName,
      title: "Open the page that compares both" })]))));
  }
  if (p.supportedOn) meta.append(kvRow("Supported on", p.supportedOn));
  const vbits = [];
  if (p.since) vbits.push(`Added in version ${p.since}.`);
  if (p.removed) vbits.push(`Removed: last present in version ${p.until}.`);
  if (p.changedIn && p.changedIn.length) vbits.push(`Settings changed in version${p.changedIn.length > 1 ? "s" : ""} ${p.changedIn.join(", ")}.`);
  if (vbits.length) meta.append(kvRow("Versions", vbits.join(" ")));
  meta.append(kvRow("Source", el("code", { text: p.admxFile })));
  pane.append(el("table", { class: "kv-table" }, meta));

  // Registry
  pane.append(el("h3", { text: "Registry" }));
  const r = p.registry;
  if (!r) {
    pane.append(el("p", { text: "This policy does not write a registry value." }));
  } else {
    const body = el("tbody");
    for (const h of r.hives) body.append(kvRow(`Registry path (${h})`, el("code", { text: `${h}\\${r.key}` })));
    if (r.valueName) {
      body.append(
        kvRow("Value name", el("code", { text: r.valueName })),
        kvRow("Value type", r.valueType || ""),
        kvRow("Enabled value", el("code", { text: fmtValue(r.enabled) })),
        kvRow("Disabled value", el("code", { text: fmtValue(r.disabled) })),
      );
    } else if ((p.elements || []).length) {
      body.append(kvRow("Value", "Set through the settings listed below."));
    }
    for (const [tag, title] of [["enabledList", "When enabled, also writes"], ["disabledList", "When disabled, also writes"]]) {
      for (const it of r[tag] || []) {
        body.append(kvRow(title, el("span", null,
          el("code", { text: it.key || r.key }), " → ", el("code", { text: it.valueName }),
          " = ", el("code", { text: fmtValue(it.value) }))));
      }
    }
    pane.append(el("table", { class: "kv-table" }, body));
  }

  // Elements
  if ((p.elements || []).length) {
    pane.append(el("h3", { text: "Settings" }));
    const polKey = r ? r.key : "";
    const body = el("tbody");
    for (const e of p.elements) {
      const loc = el("td", null, e.valueName ? el("code", { text: e.valueName }) : "—");
      if (e.key && e.key !== polKey) loc.append(el("div", { class: "sub" }, "Key: ", el("code", { text: e.key })));
      const det = elementDetails(e);
      body.append(el("tr", null,
        el("td", { text: e.label || e.id }), loc,
        el("td", null, el("span", { class: "vtype", text: e.valueType || "" })),
        el("td", null, det)));
    }
    pane.append(el("table", { class: "data-table" },
      el("thead", null, el("tr", null, ...["Setting", "Value name", "Type", "Allowed values"].map(h => el("th", { text: h })))),
      body));
  }

  // Description (paragraphs)
  pane.append(el("h3", { text: "Description" }));
  const desc = el("div", { class: "policy-description" });
  for (const block of (p.description || "No description provided.").split(/\n\s*\n/)) {
    if (!block.trim()) continue;
    const para = el("p");
    block.split("\n").forEach((line, i) => { if (i) para.append(el("br")); para.append(line); });
    desc.append(para);
  }
  pane.append(desc);

  pane.append(el("div", { class: "perma" }, el("a", {
    href: `../policies/${encodeURIComponent(APP_ID)}/${encodeURIComponent(p.id)}.html`, text: "Permanent page for this policy",
  })));

  // Copy menu
  pane.append(el("div", { id: "copyStatus", class: "copy-status", role: "status" }));
  const menu = el("div", { id: "copyMenu", class: "copy-menu", style: "display:none" });
  const options = [
    ["url", "Copy URL"], ["name", "Copy policy name"], ["category", "Copy category path"],
    ["registry", "Copy registry path"], ["regEnabled", "Copy .reg (enabled)"],
    ["regDisabled", "Copy .reg (disabled)"], ["summary", "Copy summary"],
  ];
  for (const [k, text] of options) {
    if ((k === "regEnabled" && !regExample(p, "enabled")) || (k === "regDisabled" && !regExample(p, "disabled"))) continue;
    menu.append(el("div", { text, onclick: ev => { ev.stopPropagation(); menu.style.display = "none"; copyOption(k); } }));
  }
  const btn = el("button", { id: "copyToggle", class: "copy-btn", text: "Copy ▾" });
  btn.onclick = ev => { ev.stopPropagation(); menu.style.display = menu.style.display === "block" ? "none" : "block"; };
  pane.append(el("div", { class: "copy-container" }, btn, menu));

  $("policyDetails").replaceChildren(pane);
}

document.addEventListener("click", () => {
  const m = $("copyMenu");
  if (m) m.style.display = "none";
});

async function copyOption(type) {
  const p = currentPolicy;
  if (!p) return;
  const r = p.registry;
  const regPath = r ? r.hives.map(h => `${h}\\${r.key}`).join("\n") : "";
  const texts = {
    url: location.href,
    name: p.displayName,
    category: p.categoryPath.join(" › "),
    registry: regPath + (r && r.valueName ? `\n${r.valueName}` : ""),
    regEnabled: regExample(p, "enabled"),
    regDisabled: regExample(p, "disabled"),
    summary: `Policy: ${p.displayName}\nName: ${p.name}\nScope: ${p.scope}\nCategory: ${p.categoryPath.join(" › ")}\n` +
      `Registry: ${regPath.replace(/\n/g, " | ")}${r && r.valueName ? " | " + r.valueName : ""}\n\nDescription:\n${p.description || ""}`,
  };
  const status = $("copyStatus");
  try {
    await navigator.clipboard.writeText(texts[type] || "");
    if (status) status.textContent = "Copied to clipboard";
  } catch (e) {
    if (status) status.textContent = "Copy failed - your browser blocked clipboard access";
  }
  setTimeout(() => { if (status) status.textContent = ""; }, 2500);
}


/* ---------------- Routing ---------------- */

function handleRoute() {
  const id = decodeURIComponent(location.hash.replace(/^#/, ""));
  if (!id) return;
  const p = byId.get(id);
  if (!p) return;
  const input = $("searchInput");
  const searching = input && input.value.trim() !== "";
  if (!searching) {                       // keep search results visible while searching
    selectedPath = p.categoryPath;
    for (const n of treeNodes.values()) n.row.classList.remove("selected");
    const n = treeNodes.get(p.categoryPath.join(SEP));
    if (n) n.row.classList.add("selected");
    expandPath(p.categoryPath);
    renderList();
  }
  showPolicy(p);
}
