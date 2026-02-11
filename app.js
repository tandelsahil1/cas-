// ====== CONFIG ======
const DATA = {
  perimeter: "perimeter.csv",
  details: "details.csv",
  alldata: "alldata.csv",
};

const PERIMETERS = ["a", "b", "c", "d"];
const RM_OPTIONS = [400, 600, 800, 1000, 1200];

const ELEMENTS = {
  WE: "WE",
  GE: "GE",
  TE_ALU: "TE Aluminium",
  TE_WOOD: "TE Wood",
};

// ====== STATE ======
const state = {
  width: null,
  length: null,
  height: 2270,
  modules: [
    // module 1 initial rows created after CSV load
  ],
  // loaded data/indexes
  loaded: false,
  perimeterElements: new Map(),     // perimeter -> Set(elements)
  elementRunningMeters: new Map(),  // element -> Set(rm)
  alldataIndex: new Map(),          // key -> array of {materiality, weight}
};

const el = (id) => document.getElementById(id);

function setStatus(msg) { el("status").textContent = msg; }

// ====== CSV PARSER (handles quoted CSV reasonably) ======
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];

    if (c === '"' && inQuotes && next === '"') {
      cur += '"'; i++;
      continue;
    }
    if (c === '"') { inQuotes = !inQuotes; continue; }

    if (!inQuotes && (c === "," || c === "\n" || c === "\r")) {
      if (c === "\r" && next === "\n") continue; // windows newline
      row.push(cur);
      cur = "";
      if (c === "\n") { rows.push(row); row = []; }
      continue;
    }

    cur += c;
  }
  // last cell
  row.push(cur);
  rows.push(row);

  // trim empty trailing lines
  while (rows.length && rows[rows.length - 1].every(v => v.trim() === "")) rows.pop();

  const headers = rows.shift().map(h => h.trim());
  return rows
    .filter(r => r.some(v => v.trim() !== ""))
    .map(r => {
      const obj = {};
      headers.forEach((h, idx) => obj[h] = (r[idx] ?? "").trim());
      return obj;
    });
}

async function loadCSV(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
  return parseCSV(await res.text());
}

// ====== DATA LOADING & INDEXES ======
async function initData() {
  setStatus("Loading perimeter.csv…");
  const perimeterRows = await loadCSV(DATA.perimeter);

  setStatus("Loading details.csv…");
  const detailsRows = await loadCSV(DATA.details);

  setStatus("Loading alldata.csv… (this can be large)");
  const alldataRows = await loadCSV(DATA.alldata);

  // perimeterElements
  for (const r of perimeterRows) {
    const p = (r.perimeter || "").toLowerCase();
    const e = normalizeElement(r.element);
    if (!p || !e) continue;
    if (!state.perimeterElements.has(p)) state.perimeterElements.set(p, new Set());
    state.perimeterElements.get(p).add(e);
  }

  // elementRunningMeters
  for (const r of detailsRows) {
    const e = normalizeElement(r.element);
    const rm = parseInt(r.runningmeter, 10);
    if (!e || !Number.isFinite(rm)) continue;
    if (!state.elementRunningMeters.has(e)) state.elementRunningMeters.set(e, new Set());
    state.elementRunningMeters.get(e).add(rm);
  }

  // alldataIndex: (perimeter|element|rm|height) -> [{materiality, weight}, ...]
  for (const r of alldataRows) {
    const p = (r.perimeter || "").toLowerCase();
    const e = normalizeElement(r.element);
    const rm = parseInt(r.runningmeter, 10);
    const h = parseInt(r.height, 10);
    const mat = (r.materiality || "").trim();
    const w = parseFloat((r.weight || "").replace(",", "."));
    if (!p || !e || !Number.isFinite(rm) || !Number.isFinite(h) || !mat || !Number.isFinite(w)) continue;

    const key = alldataKey(p, e, rm, h);
    if (!state.alldataIndex.has(key)) state.alldataIndex.set(key, []);
    state.alldataIndex.get(key).push({ materiality: mat, weight: w });
  }

  state.loaded = true;

  // Initialize Module 1 & 2 rows
  state.modules = [];
  addModule(); // module 1
  addModule(); // module 2

  setStatus("Loaded ✓");
  renderAll();
}

function normalizeElement(raw) {
  const s = (raw || "").trim();
  // Some CSV values look like "GE " — trimming handles that.
  return s;
}

function alldataKey(perimeter, element, rm, height) {
  return `${perimeter}|${element}|${rm}|${height}`;
}

// ====== MODULE MODEL ======
function addModule() {
  const idx = state.modules.length + 1; // 1-based module number
  const module = {
    moduleNo: idx,
    // per side selection
    sides: PERIMETERS.reduce((acc, p) => {
      acc[p] = {
        element: "",     // selected element
        runningmeter: 0, // selected rm
      };
      return acc;
    }, {}),
  };
  state.modules.push(module);
  return module;
}

function resetAll() {
  state.width = null;
  state.length = null;
  state.height = 2270;
  el("widthInput").value = "";
  el("lengthInput").value = "";
  el("heightSelect").value = "2270";

  state.modules = [];
  addModule();
  addModule();
  renderAll();
}

// ====== ROOM GEOMETRY ======
function sideTotal(perimeter) {
  if (!Number.isFinite(state.width) || !Number.isFinite(state.length)) return 0;
  return (perimeter === "a" || perimeter === "c") ? state.width : state.length;
}

function usedSoFar(perimeter, uptoModuleIndexExclusive) {
  let sum = 0;
  for (let mi = 0; mi < uptoModuleIndexExclusive; mi++) {
    const rm = state.modules[mi].sides[perimeter].runningmeter || 0;
    sum += rm;
  }
  return sum;
}

function remainingForModule(perimeter, moduleIndex) {
  const total = sideTotal(perimeter);
  const used = usedSoFar(perimeter, moduleIndex);
  return Math.max(0, total - used);
}

function allowedRunningMetersFor(perimeter, moduleIndex) {
  const remaining = remainingForModule(perimeter, moduleIndex);
  return RM_OPTIONS.filter(v => v <= remaining);
}

// ====== ELEMENT RULES ======
function doorSelectedInModule1() {
  const m1 = state.modules[0];
  if (!m1) return null;
  for (const p of PERIMETERS) {
    const e = m1.sides[p].element;
    if (e === ELEMENTS.TE_ALU || e === ELEMENTS.TE_WOOD) return p; // which perimeter has door
  }
  return null;
}

function allowedElements(perimeter, moduleIndex) {
  const p = perimeter;

  // Base from perimeter.csv (if present), otherwise default to WE/GE/TE for m1
  const base = state.perimeterElements.get(p) ? Array.from(state.perimeterElements.get(p)) : [];

  if (moduleIndex === 0) {
    // Module 1: allow WE/GE/TE, BUT if any TE selected on one side -> other sides only WE/GE
    const doorP = doorSelectedInModule1();
    if (doorP && doorP !== p) return [ELEMENTS.WE, ELEMENTS.GE];
    // If no door chosen or it's this same perimeter, allow the full module-1 list (intersection with base if base exists)
    const full = [ELEMENTS.WE, ELEMENTS.GE, ELEMENTS.TE_ALU, ELEMENTS.TE_WOOD];
    return base.length ? full.filter(e => base.includes(e)) : full;
  }

  // Module 2+ : only WE & GE
  const wege = [ELEMENTS.WE, ELEMENTS.GE];
  return base.length ? wege.filter(e => base.includes(e)) : wege;
}

// If door chosen on one side in Module 1, force other sides off TE
function enforceDoorRule() {
  const m1 = state.modules[0];
  if (!m1) return;

  const doorP = doorSelectedInModule1();
  if (!doorP) return;

  for (const p of PERIMETERS) {
    if (p === doorP) continue;
    const e = m1.sides[p].element;
    if (e === ELEMENTS.TE_ALU || e === ELEMENTS.TE_WOOD) {
      m1.sides[p].element = ELEMENTS.WE;
    }
  }
}

// ====== RENDERING ======
function renderAll() {
  renderRoomSVG();
  renderModulesUI();
  renderResults();
}

function renderRoomSVG() {
  const wrap = el("roomWrap");
  const w = state.width, l = state.length;

  if (!Number.isFinite(w) || !Number.isFinite(l) || w <= 0 || l <= 0) {
    wrap.innerHTML = `<div class="smallMuted">Enter Width and Length to preview the room.</div>`;
    return;
  }

  const pad = 30;
  const viewW = 500;
  const viewH = 320;

  // Scale to fit within a rectangle
  const maxW = viewW - pad * 2;
  const maxH = viewH - pad * 2;
  const scale = Math.min(maxW / w, maxH / l);

  const rectW = w * scale;
  const rectH = l * scale;

  const x = (viewW - rectW) / 2;
  const y = (viewH - rectH) / 2;

  const aMidX = x + rectW / 2;
  const bMidY = y + rectH / 2;

  wrap.innerHTML = `
  <svg width="100%" height="100%" viewBox="0 0 ${viewW} ${viewH}" aria-label="Room preview">
    <rect x="${x}" y="${y}" width="${rectW}" height="${rectH}"
          fill="rgba(96,165,250,0.08)" stroke="rgba(96,165,250,0.65)" stroke-width="2" rx="10"/>
    <!-- Labels -->
    <text x="${aMidX}" y="${y - 10}" fill="#e5e7eb" font-size="14" text-anchor="middle">a (width: ${w} mm)</text>
    <text x="${x + rectW + 12}" y="${bMidY}" fill="#e5e7eb" font-size="14" dominant-baseline="middle">b (length: ${l} mm)</text>
    <text x="${aMidX}" y="${y + rectH + 22}" fill="#e5e7eb" font-size="14" text-anchor="middle">c (width: ${w} mm)</text>
    <text x="${x - 60}" y="${bMidY}" fill="#e5e7eb" font-size="14" dominant-baseline="middle">d (length: ${l} mm)</text>
  </svg>`;
}

function renderModulesUI() {
  const root = el("modulesRoot");

  const hasDims = Number.isFinite(state.width) && Number.isFinite(state.length) && state.width > 0 && state.length > 0;
  const warn = !hasDims ? `<div class="warn">Enter Width and Length to enable module selections.</div>` : "";

  let html = warn;

  for (let mi = 0; mi < state.modules.length; mi++) {
    const mod = state.modules[mi];

    html += `
      <div class="sectionTitle">
        <h3>Module ${mod.moduleNo}</h3>
        <span class="badge">Remaining is computed per side</span>
      </div>

      <table class="table">
        <thead>
          <tr>
            <th style="width:80px;">Perimeter</th>
            <th>Element</th>
            <th style="width:160px;">Running meter (mm)</th>
            <th style="width:140px;">Remaining (mm)</th>
          </tr>
        </thead>
        <tbody>
          ${PERIMETERS.map(p => renderModuleRow(mi, p, hasDims)).join("")}
        </tbody>
      </table>
    `;
  }

  root.innerHTML = html;

  // attach listeners for all selects
  for (let mi = 0; mi < state.modules.length; mi++) {
    for (const p of PERIMETERS) {
      const elemSel = el(`m${mi}-p${p}-elem`);
      const rmSel = el(`m${mi}-p${p}-rm`);

      if (elemSel) {
        elemSel.addEventListener("change", (e) => {
          state.modules[mi].sides[p].element = e.target.value;

          if (mi === 0) enforceDoorRule();

          // If element changed, reset runningmeter if it exceeds remaining
          const allowedRM = allowedRunningMetersFor(p, mi);
          if (!allowedRM.includes(state.modules[mi].sides[p].runningmeter)) {
            state.modules[mi].sides[p].runningmeter = allowedRM[0] ?? 0;
          }

          // downstream modules might become invalid
          sanitizeDownstream();
          renderAll();
        });
      }

      if (rmSel) {
        rmSel.addEventListener("change", (e) => {
          state.modules[mi].sides[p].runningmeter = parseInt(e.target.value, 10) || 0;
          sanitizeDownstream();
          renderAll();
        });
      }
    }
  }
}

function renderModuleRow(moduleIndex, perimeter, enabled) {
  const mod = state.modules[moduleIndex];
  const side = mod.sides[perimeter];

  const rem = remainingForModule(perimeter, moduleIndex);
  const allowedE = allowedElements(perimeter, moduleIndex);
  const allowedRM = allowedRunningMetersFor(perimeter, moduleIndex);

  const elemDisabled = !enabled || rem === 0;
  const rmDisabled = !enabled || rem === 0;

  const currentElem = allowedE.includes(side.element) ? side.element : (allowedE[0] ?? "");
  side.element = currentElem;

  const currentRM = allowedRM.includes(side.runningmeter) ? side.runningmeter : (allowedRM[0] ?? 0);
  side.runningmeter = currentRM;

  return `
    <tr>
      <td><b>${perimeter}</b></td>
      <td>
        <select id="m${moduleIndex}-p${perimeter}-elem" ${elemDisabled ? "disabled" : ""}>
          ${allowedE.map(e => `<option value="${escapeHtml(e)}" ${e === currentElem ? "selected" : ""}>${escapeHtml(e)}</option>`).join("")}
        </select>
      </td>
      <td>
        <select id="m${moduleIndex}-p${perimeter}-rm" ${rmDisabled ? "disabled" : ""}>
          ${allowedRM.length
            ? allowedRM.map(v => `<option value="${v}" ${v === currentRM ? "selected" : ""}>${v}</option>`).join("")
            : `<option value="0" selected>—</option>`
          }
        </select>
      </td>
      <td>${rem}</td>
    </tr>
  `;
}

function sanitizeDownstream() {
  // For each module, ensure runningmeter does not exceed remaining, and if remaining=0 -> set rm=0
  for (let mi = 0; mi < state.modules.length; mi++) {
    for (const p of PERIMETERS) {
      const rem = remainingForModule(p, mi);
      const allowedRM = allowedRunningMetersFor(p, mi);

      if (rem === 0) {
        state.modules[mi].sides[p].runningmeter = 0;
      } else if (!allowedRM.includes(state.modules[mi].sides[p].runningmeter)) {
        state.modules[mi].sides[p].runningmeter = allowedRM[0] ?? 0;
      }

      // Element validity
      const allowedE = allowedElements(p, mi);
      if (!allowedE.includes(state.modules[mi].sides[p].element)) {
        state.modules[mi].sides[p].element = allowedE[0] ?? "";
      }
    }
  }
}

// ====== RESULTS RENDERING ======
function renderResults() {
  const root = el("resultsRoot");

  const hasDims = Number.isFinite(state.width) && Number.isFinite(state.length) && state.width > 0 && state.length > 0;
  if (!hasDims) {
    root.innerHTML = `<div class="smallMuted">Enter Width and Length to see results.</div>`;
    return;
  }

  const height = state.height;

  // Build results: per side, for each module where rm>0, fetch rows from alldata
  let html = "";

  for (const p of PERIMETERS) {
    html += `<div class="sectionTitle"><h3>Perimeter ${p}</h3><span class="badge">Height ${height}</span></div>`;

    let sideTotalWeight = 0;
    let any = false;

    for (let mi = 0; mi < state.modules.length; mi++) {
      const { element, runningmeter } = state.modules[mi].sides[p];
      if (!element || !runningmeter) continue;

      any = true;
      const key = alldataKey(p, element, runningmeter, height);
      const rows = state.alldataIndex.get(key) || [];

      const moduleWeight = rows.reduce((s, r) => s + r.weight, 0);
      sideTotalWeight += moduleWeight;

      html += `
        <div class="smallMuted" style="margin-top:8px;">
          <b>Module ${mi + 1}</b> — element: <b>${escapeHtml(element)}</b>, running meter: <b>${runningmeter}</b>
        </div>

        ${rows.length ? `
          <table class="table">
            <thead>
              <tr>
                <th>Materiality</th>
                <th style="width:140px;">Weight</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(r => `
                <tr>
                  <td>${escapeHtml(r.materiality)}</td>
                  <td>${formatNum(r.weight)}</td>
                </tr>
              `).join("")}
              <tr>
                <td><b>Module ${mi + 1} total</b></td>
                <td><b>${formatNum(moduleWeight)}</b></td>
              </tr>
            </tbody>
          </table>
        ` : `<div class="warn">No match found in alldata.csv for (${p}, ${escapeHtml(element)}, ${runningmeter}, ${height})</div>`}
      `;
    }

    if (!any) {
      html += `<div class="smallMuted">No modules selected on this side yet.</div>`;
    } else {
      html += `<div class="smallMuted" style="margin-top:8px;"><b>Perimeter ${p} total weight:</b> ${formatNum(sideTotalWeight)}</div>`;
    }
  }

  root.innerHTML = html;
}

function formatNum(n) {
  return Number(n).toFixed(3).replace(/\.?0+$/, ""); // trims trailing zeros
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// ====== EVENTS ======
function hookInputs() {
  el("widthInput").addEventListener("input", (e) => {
    const v = parseInt(e.target.value, 10);
    state.width = Number.isFinite(v) && v > 0 ? v : null;
    sanitizeDownstream();
    renderAll();
  });

  el("lengthInput").addEventListener("input", (e) => {
    const v = parseInt(e.target.value, 10);
    state.length = Number.isFinite(v) && v > 0 ? v : null;
    sanitizeDownstream();
    renderAll();
  });

  el("heightSelect").addEventListener("change", (e) => {
    state.height = parseInt(e.target.value, 10) || 2270;
    renderResults();
  });

  el("addModuleBtn").addEventListener("click", () => {
    addModule();
    sanitizeDownstream();
    renderAll();
  });

  el("resetBtn").addEventListener("click", () => resetAll());
}

// ====== BOOT ======
(async function boot() {
  hookInputs();
  try {
    await initData();
  } catch (err) {
    console.error(err);
    setStatus("CSV load failed ✗");
    el("modulesRoot").innerHTML = `<div class="warn">${escapeHtml(err.message)}</div>
      <div class="smallMuted">Tip: use VS Code Live Server so fetch() can load CSV files.</div>`;
  }
})(); 
