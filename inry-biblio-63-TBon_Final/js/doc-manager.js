/* ============================================================
   ADMIN DOCUMENT MANAGER — add / edit / delete documents
   Strategy: db.json is static (read-only on disk from the browser).
   Local additions/edits/deletions are stored in localStorage and
   MERGED with db.json at runtime everywhere documents are shown.
   The admin can export an updated db.json to make changes permanent
   for all visitors (replace the file in data/).
   ============================================================ */

const LOCAL_DOCS_KEY = 'inry_local_docs';       // array of added/edited docs (full objects)
const DELETED_DOCS_KEY = 'inry_deleted_doc_ids'; // array of ids to hide from original db.json
const PENDING_DOCS_KEY = 'inry_pending_docs';    // array of imported docs awaiting validation

let sortState = { key: 'id', dir: 'desc' };

function getLocalDocs() {
  try { return JSON.parse(localStorage.getItem(LOCAL_DOCS_KEY) || '[]'); }
  catch { return []; }
}
function saveLocalDocs(docs) {
  localStorage.setItem(LOCAL_DOCS_KEY, JSON.stringify(docs));
}
function getDeletedIds() {
  try { return JSON.parse(localStorage.getItem(DELETED_DOCS_KEY) || '[]'); }
  catch { return []; }
}
function saveDeletedIds(ids) {
  localStorage.setItem(DELETED_DOCS_KEY, JSON.stringify(ids));
}
function getPendingDocs() {
  try { return JSON.parse(localStorage.getItem(PENDING_DOCS_KEY) || '[]'); }
  catch { return []; }
}
function savePendingDocs(docs) {
  localStorage.setItem(PENDING_DOCS_KEY, JSON.stringify(docs));
}
function approvePendingDoc(docId) {
  const pending = getPendingDocs();
  const idx = pending.findIndex(d => d.id === docId);
  if (idx === -1) return;
  const [doc] = pending.splice(idx, 1);
  savePendingDocs(pending);
  upsertLocalDoc(doc);
  applyLocalDocOverrides();
  renderAdminDocTable();
}
function rejectPendingDoc(docId) {
  const pending = getPendingDocs();
  const filtered = pending.filter(d => d.id !== docId);
  savePendingDocs(filtered);
  renderAdminDocTable();
}
function approveAllPending() {
  const pending = getPendingDocs();
  if (!pending.length) return;
  pending.forEach(d => upsertLocalDoc(d));
  savePendingDocs([]);
  applyLocalDocOverrides();
  renderAdminDocTable();
  showToast(pending.length + ' document(s) validé(s)');
}

/**
 * Returns the effective document list = original db.json documents
 * (minus deleted ones) + local docs (added or edited), local edits
 * taking priority over originals with the same id.
 * Call this once after loadData() and it patches APP.db.documents in place
 * so the rest of the app (home, library, modal) needs no changes.
 */
function applyLocalDocOverrides() {
  if (!APP.db || !APP.db.documents) return;
  const deleted = new Set(getDeletedIds());
  const localDocs = getLocalDocs();
  const localIds = new Set(localDocs.map(d => d.id));

  const base = APP.db.documents.filter(d => !deleted.has(d.id) && !localIds.has(d.id));
  APP.db.documents = [...base, ...localDocs.filter(d => !deleted.has(d.id))];
}

function upsertLocalDoc(doc) {
  const docs = getLocalDocs();
  const idx = docs.findIndex(d => d.id === doc.id);
  if (idx >= 0) docs[idx] = doc;
  else docs.push(doc);
  saveLocalDocs(docs);

  // if this id was previously marked deleted, un-delete it
  const deleted = getDeletedIds().filter(id => id !== doc.id);
  saveDeletedIds(deleted);
  scheduleAutoPush();
}

function deleteDocEverywhere(id) {
  // remove from local docs if present
  saveLocalDocs(getLocalDocs().filter(d => d.id !== id));
  // mark as deleted so it's hidden even if it exists in original db.json
  const deleted = getDeletedIds();
  if (!deleted.includes(id)) {
    deleted.push(id);
    saveDeletedIds(deleted);
  }
  scheduleAutoPush();
}

function nextDocId(allDocs) {
  const nums = allDocs
    .map(d => parseInt((d.id || '').replace('doc-', ''), 10))
    .filter(n => !isNaN(n));
  const max = nums.length ? Math.max(...nums) : 0;
  return 'doc-' + String(max + 1).padStart(4, '0');
}

/* ---------------- Admin "Documents" tab UI ---------------- */

let editingDocId = null; // null = creating new doc
let editingIsPending = false; // true when editing a pending (unvalidated) doc
let titleAutoFill = true;
let descAutoFill = true;
let titleTimer = null;
let descTimer = null;

function initDocManager() {
  if (!APP.db) {
    console.error('[INRY-Biblio] APP.db est vide — les listes Niveau/Filière/Matière/Type/Wilaya resteront vides. loadData() n\'a probablement pas terminé avant initDocManager().');
    return;
  }
  populateDocFormSelects();
  renderAdminDocTable();
  wireDocManagerEvents();
  wireImportBackupUI();
  wireExportManifest();
  wireAutoBackupUI();
  startAutoBackup();

  // Tab-to-fill: pressing Tab on an empty field with placeholder fills it
  document.addEventListener('keydown', function(e) {
    if (e.key !== 'Tab') return;
    var el = document.activeElement;
    if (!el || el.tagName === 'SELECT' || el.tagName === 'BUTTON') return;
    if (!el.closest('#doc-form')) return;
    if (el.value || !el.placeholder) return;
    e.preventDefault();
    el.value = el.placeholder;
    var form = el.closest('form');
    if (!form) return;
    var inputs = Array.from(form.querySelectorAll('input, textarea, select'));
    var idx = inputs.indexOf(el);
    if (idx >= 0 && idx < inputs.length - 1) {
      inputs[idx + 1].focus();
    }
  });
}

function populateDocFormSelects() {
  const levelSel = document.getElementById('doc-form-level');
  const streamSel = document.getElementById('doc-form-stream');
  const subjectSel = document.getElementById('doc-form-subject');
  const typeSel = document.getElementById('doc-form-type');
  const hostSel = document.getElementById('doc-form-host');
  const wilayaSel = document.getElementById('doc-form-wilaya');
  const trimestreSel = document.getElementById('doc-form-trimestre');

  if (!levelSel || !streamSel || !subjectSel || !typeSel || !hostSel) {
    console.error('[INRY-Biblio] Un ou plusieurs champs du formulaire document sont introuvables dans le DOM. Vérifie que admin.html contient bien la section #doc-form-section à jour, et vide le cache du navigateur (Ctrl+Maj+R).');
    return;
  }
  levelSel.innerHTML = APP.db.levels.map(grp => `
    <optgroup label="${escapeAttr(localized(grp.name))}">
      ${grp.years.map(y => `<option value="${escapeAttr(y.id)}">${escapeHTML(localized(y.name))}</option>`).join('')}
    </optgroup>
  `).join('');

  streamSel.innerHTML = `<option value="">—</option>` +
    APP.db.streams.map(s => `<option value="${escapeAttr(s.id)}">${escapeHTML(localized(s.name))}</option>`).join('');

  subjectSel.innerHTML = APP.db.subjects.map(s => `<option value="${escapeAttr(s.id)}">${escapeHTML(localized(s.name))}</option>`).join('');

  typeSel.innerHTML = APP.db.documentTypes.map(ty => `<option value="${escapeAttr(ty.id)}">${escapeHTML(localized(ty.name))}</option>`).join('');

  hostSel.innerHTML = `<option value="drive">Google Drive</option><option value="mega">Mega</option><option value="other">Autre</option>`;

  if (wilayaSel) {
    const wilayasList = APP.db.wilayas || [];
    wilayaSel.innerHTML = `<option value="">— ${t('admin.noWilaya')}</option>` +
      `<option value="National">${t('admin.nationalWilaya')}</option>` +
      wilayasList.map(w => `<option value="${escapeAttr(localized(w.name))}">${escapeHTML(w.code)} — ${escapeHTML(localized(w.name))}</option>`).join('');
  }

  if (trimestreSel) {
    const trimestresList = APP.db.trimestres || [];
    trimestreSel.innerHTML = `<option value="">— ${t('admin.noTrimestre')}</option>` +
      trimestresList.map(tr => `<option value="${escapeAttr(tr.id)}">${escapeHTML(localized(tr.name))}</option>`).join('');
  }
}

function renderAdminDocTable() {
  const tbody = document.getElementById('admin-doc-table-body');
  const searchVal = (document.getElementById('admin-doc-search')?.value || '').toLowerCase().trim();

  const pendingDocs = getPendingDocs();
  const hiddenIds = getHiddenIds();
  let docs = [...APP.db.documents];
  // Sort by current sort state (default: most recently added first)
  const sk = sortState.key, sd = sortState.dir;
  docs.sort((a, b) => {
    let va, vb;
    if (sk === 'id') {
      va = parseInt(a.id.replace('doc-',''), 10) || 0;
      vb = parseInt(b.id.replace('doc-',''), 10) || 0;
    } else if (sk === 'title') {
      va = (localized(a.title) || '').toLowerCase();
      vb = (localized(b.title) || '').toLowerCase();
    } else {
      va = (a[sk] != null ? String(a[sk]) : '').toLowerCase();
      vb = (b[sk] != null ? String(b[sk]) : '').toLowerCase();
    }
    if (va < vb) return sd === 'asc' ? -1 : 1;
    if (va > vb) return sd === 'asc' ? 1 : -1;
    return 0;
  });
  if (searchVal) {
    docs = docs.filter(d => {
      const hay = [localized(d.title), d.id, d.subject, d.level].join(' ').toLowerCase();
      return hay.includes(searchVal);
    });
  }

  const selAllChecked = localStorage.getItem('_inry_select_all') === 'true' ? 'checked' : '';

  let html = '';

  // Toolbar row
  html += `<tr class="selection-toolbar"><td colspan="10" style="padding:0.5rem 1rem;background:var(--surface);border-bottom:1px solid var(--kraft-line);">
    <div style="display:flex;gap:var(--space-2);align-items:center;justify-content:center;flex-wrap:wrap;">
      <button class="btn btn-ghost btn-xs" id="select-all-btn">☐ Tout</button>
      <button class="btn btn-ghost btn-xs" id="deselect-all-btn">☐ Aucun</button>
      <span style="color:var(--ink-soft);font-size:var(--fs-xs);" id="sel-count"></span>
      <button class="btn btn-secondary btn-xs" id="bulk-edit-btn" style="display:none;">✏️ Modifier</button>
      <button class="btn btn-danger btn-xs" id="delete-selected-btn" style="display:none;">🗑 Supprimer</button>
      <button class="btn btn-secondary btn-xs" id="hide-selected-btn" style="display:none;">👁 Masquer</button>
      <button class="btn btn-secondary btn-xs" id="unhide-selected-btn" style="display:none;">👁 Afficher</button>
    </div>
  </td></tr>`;
  // Bulk edit panel (hidden by default)
  html += `<tr class="bulk-edit-row" style="display:none;"><td colspan="10" style="padding:0.75rem 1rem;background:var(--surface);border-bottom:1px solid var(--kraft-line);">
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:0.6rem 1rem;align-items:end;">
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-level-cb" onchange="document.getElementById('be-level').disabled=!this.checked"> Niveau
        </label>
        <select id="be-level" disabled style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);"></select>
      </div>
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-subject-cb" onchange="document.getElementById('be-subject').disabled=!this.checked"> Matière
        </label>
        <select id="be-subject" disabled style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);"></select>
      </div>
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-type-cb" onchange="document.getElementById('be-type').disabled=!this.checked"> Type
        </label>
        <select id="be-type" disabled style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);"></select>
      </div>
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-host-cb" onchange="document.getElementById('be-host').disabled=!this.checked"> Hébergeur
        </label>
        <input type="text" id="be-host" disabled placeholder="drive / mega / other" list="be-host-datalist" style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);">
        <datalist id="be-host-datalist">
          <option value="drive">Google Drive</option><option value="mega">Mega</option><option value="other">Autre</option>
        </datalist>
      </div>
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-trimestre-cb" onchange="document.getElementById('be-trimestre').disabled=!this.checked"> Trimestre
        </label>
        <select id="be-trimestre" disabled style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);"></select>
      </div>
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-year-cb" onchange="document.getElementById('be-year').disabled=!this.checked"> Année
        </label>
        <input type="number" id="be-year" disabled min="2000" max="2100" style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);">
      </div>
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-source-cb" onchange="document.getElementById('be-source').disabled=!this.checked"> Source
        </label>
        <input type="text" id="be-source" disabled placeholder="…" style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);">
      </div>
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-url-source-cb" onchange="document.getElementById('be-url-source').disabled=!this.checked"> URL Source
        </label>
        <input type="url" id="be-url-source" disabled placeholder="https://…" list="be-url-datalist" style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);">
      </div>
      <div style="display:flex;flex-direction:column;gap:2px;">
        <label style="display:flex;align-items:center;gap:var(--space-1);font-size:var(--fs-xs);font-weight:600;cursor:pointer;">
          <input type="checkbox" id="be-url-pdf-cb" onchange="document.getElementById('be-url-pdf').disabled=!this.checked"> URL PDF
        </label>
        <input type="url" id="be-url-pdf" disabled placeholder="https://…" list="be-url-datalist" style="width:100%;padding:6px 8px;border:1px solid var(--kraft);border-radius:var(--radius-sm);background:var(--surface);font-size:var(--fs-sm);">
      </div>
    </div>
    <datalist id="be-url-datalist"></datalist>
    <div style="margin-top:0.6rem;text-align:right;">
      <button class="btn btn-primary btn-sm" id="apply-bulk-edit-btn">✏️ Appliquer la modification</button>
    </div>
  </td></tr>`;

  // Pending section
  if (pendingDocs.length) {
    html += `<tr class="pending-section-header"><td colspan="10" style="padding:0.75rem 1rem;background:var(--gold);color:var(--ink);font-weight:700;">⏳ ${pendingDocs.length} document(s) en attente de validation</td></tr>`;
    pendingDocs.forEach(doc => {
      const subject = APP.db.subjects.find(s => s.id === doc.subject);
      const typeName = APP.db.documentTypes.find(ty => ty.id === doc.type);
      const isHidden = hiddenIds.includes(doc.id);
      html += `
        <tr data-doc-id="${escapeAttr(doc.id)}" style="background:var(--cream);${isHidden ? 'opacity:0.5;' : ''}">
          <td><input type="checkbox" class="doc-select-cb" data-doc-id="${escapeAttr(doc.id)}" ${selAllChecked}></td>
          <td class="doc-table-title">${escapeHTML(localized(doc.title))} <span class="local-tag" style="background:var(--gold);color:var(--ink);">en attente</span>${isHidden ? ' <span class="local-tag" style="background:var(--ink-soft);">masqué</span>' : ''}</td>
          <td>${escapeHTML(subject ? localized(subject.name) : doc.subject)}</td>
          <td>${escapeHTML(typeName ? localized(typeName.name) : doc.type)}</td>
          <td>—</td>
          <td class="ltr-only">${escapeHTML(String(doc.year || '—'))}</td>
          <td style="text-transform:capitalize;">${escapeHTML(doc.host)}</td>
          <td style="text-transform:capitalize;">${escapeHTML(doc.source || '—')}</td>
          <td style="white-space:nowrap;">${doc.urlSource ? `<button class="btn-source-eye" data-url="${escapeAttr(doc.urlSource)}" title="Voir la source">📄</button>` : ''}${doc.previewUrl || doc.downloadUrl || doc.urlPdf ? `<button class="btn-preview-pdf" data-url="${escapeAttr(doc.previewUrl || doc.downloadUrl || doc.urlPdf)}" title="Aperçu PDF">👁</button>` : ''}${!doc.urlSource && !doc.previewUrl && !doc.urlPdf && !doc.downloadUrl ? '—' : ''}</td>
          <td class="doc-table-actions">
            <button class="btn btn-secondary btn-sm edit-pending-btn" data-doc-id="${escapeAttr(doc.id)}">${icon('settings')}</button>
            <button class="btn btn-primary btn-sm approve-pending-btn" data-doc-id="${escapeAttr(doc.id)}">✓ Valider</button>
            <button class="btn btn-danger btn-sm reject-pending-btn" data-doc-id="${escapeAttr(doc.id)}">✕ Rejeter</button>
          </td>
        </tr>
      `;
    });
    html += `<tr><td colspan="10" style="padding:0.5rem 1rem;"><button class="btn btn-primary btn-sm" id="approve-all-pending-btn">✓ Tout valider</button></td></tr>`;
  }

  // Published section
  if (docs.length) {
    html += `<tr class="pending-section-header"><td colspan="10" style="padding:0.75rem 1rem;background:var(--kraft);font-weight:600;">✅ Documents publiés (${docs.length})</td></tr>`;
    html += docs.map(doc => {
      const subject = APP.db.subjects.find(s => s.id === doc.subject);
      const typeName = APP.db.documentTypes.find(ty => ty.id === doc.type);
      const trimestreName = APP.db.trimestres?.find(tr => tr.id === doc.trimestre);
      const isLocal = getLocalDocs().some(d => d.id === doc.id);
      const isHidden = hiddenIds.includes(doc.id);
      return `
        <tr data-doc-id="${escapeAttr(doc.id)}"${isHidden ? ' style="opacity:0.5;"' : ''}>
          <td><input type="checkbox" class="doc-select-cb" data-doc-id="${escapeAttr(doc.id)}" ${selAllChecked}></td>
          <td class="doc-table-title">${escapeHTML(localized(doc.title))} ${isLocal ? '<span class="local-tag">local</span>' : ''}${isHidden ? ' <span class="local-tag" style="background:var(--ink-soft);">masqué</span>' : ''}</td>
          <td>${escapeHTML(subject ? localized(subject.name) : '—')}</td>
          <td>${escapeHTML(typeName ? localized(typeName.name) : doc.type)}</td>
          <td>${escapeHTML(trimestreName ? localized(trimestreName.name) : '—')}</td>
          <td class="ltr-only">${escapeHTML(String(doc.year || '—'))}</td>
          <td style="text-transform:capitalize;">${escapeHTML(doc.host)}</td>
          <td style="text-transform:capitalize;">${escapeHTML(doc.source || '—')}</td>
          <td style="white-space:nowrap;">${doc.urlSource ? `<button class="btn-source-eye" data-url="${escapeAttr(doc.urlSource)}" title="Voir la source">📄</button>` : ''}${doc.previewUrl || doc.downloadUrl || doc.urlPdf ? `<button class="btn-preview-pdf" data-url="${escapeAttr(doc.previewUrl || doc.downloadUrl || doc.urlPdf)}" title="Aperçu PDF">👁</button>` : ''}${!doc.urlSource && !doc.previewUrl && !doc.urlPdf && !doc.downloadUrl ? '—' : ''}</td>
          <td class="doc-table-actions">
            <button class="btn btn-secondary btn-sm edit-doc-btn" data-doc-id="${escapeAttr(doc.id)}">${icon('settings')}</button>
            <button class="btn btn-danger btn-sm delete-doc-btn" data-doc-id="${escapeAttr(doc.id)}">${icon('trash')}</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  if (!html) {
    html = `<tr><td colspan="10" style="text-align:center; padding:1.5rem; color:var(--ink-soft);">${t('empty.title')}</td></tr>`;
  }

  tbody.innerHTML = html;

  // Wire selection toolbar
  const selCountEl = document.getElementById('sel-count');
  const deleteSelBtn = document.getElementById('delete-selected-btn');
  const hideSelBtn = document.getElementById('hide-selected-btn');
  const unhideSelBtn = document.getElementById('unhide-selected-btn');

  function updateSelectionUI() {
    const checked = tbody.querySelectorAll('.doc-select-cb:checked');
    const count = checked.length;
    const hiddenIds = getHiddenIds();
    const hasHidden = [...checked].some(cb => hiddenIds.includes(cb.dataset.docId));
    const hasVisible = [...checked].some(cb => !hiddenIds.includes(cb.dataset.docId));
    if (selCountEl) selCountEl.textContent = count ? count + ' sélectionné(s)' : '';
    if (deleteSelBtn) { deleteSelBtn.disabled = count === 0; deleteSelBtn.style.display = count === 0 ? 'none' : ''; }
    if (hideSelBtn) { hideSelBtn.disabled = count === 0; hideSelBtn.style.display = hasVisible && count > 0 ? '' : 'none'; }
    if (unhideSelBtn) { unhideSelBtn.style.display = hasHidden ? '' : 'none'; }
    const beBtn = document.getElementById('bulk-edit-btn');
    if (beBtn) { beBtn.disabled = count === 0; beBtn.style.display = count === 0 ? 'none' : ''; }
  }

  tbody.querySelectorAll('.doc-select-cb').forEach(cb => {
    cb.addEventListener('change', updateSelectionUI);
  });

  document.getElementById('select-all-btn')?.addEventListener('click', () => {
    tbody.querySelectorAll('.doc-select-cb').forEach(cb => { cb.checked = true; });
    localStorage.setItem('_inry_select_all', 'true');
    updateSelectionUI();
  });
  document.getElementById('deselect-all-btn')?.addEventListener('click', () => {
    tbody.querySelectorAll('.doc-select-cb').forEach(cb => { cb.checked = false; });
    localStorage.setItem('_inry_select_all', 'false');
    updateSelectionUI();
  });

  if (deleteSelBtn) {
    deleteSelBtn.addEventListener('click', () => {
      const ids = [...tbody.querySelectorAll('.doc-select-cb:checked')].map(cb => cb.dataset.docId);
      const ok = window.confirm('Supprimer ' + ids.length + ' document(s) définitivement ?');
      if (!ok) return;
      ids.forEach(id => {
        deleteDocEverywhere(id);
        const pending = getPendingDocs().filter(d => d.id !== id);
        savePendingDocs(pending);
      });
      applyLocalDocOverrides();
      renderAdminDocTable();
      showToast(ids.length + ' document(s) supprimé(s)');
    });
  }

  if (hideSelBtn) {
    hideSelBtn.addEventListener('click', () => {
      const ids = [...tbody.querySelectorAll('.doc-select-cb:checked')].map(cb => cb.dataset.docId);
      const hidden = getHiddenIds();
      ids.forEach(id => { if (!hidden.includes(id)) hidden.push(id); });
      saveHiddenIds(hidden);
      renderAdminDocTable();
      showToast(ids.length + ' document(s) masqué(s)');
    });
  }

  if (unhideSelBtn) {
    unhideSelBtn.addEventListener('click', () => {
      const ids = [...tbody.querySelectorAll('.doc-select-cb:checked')].map(cb => cb.dataset.docId);
      const hidden = getHiddenIds().filter(id => !ids.includes(id));
      saveHiddenIds(hidden);
      renderAdminDocTable();
      showToast(ids.length + ' document(s) ré-affiché(s)');
    });
  }

  // Event handlers
  tbody.querySelectorAll('.edit-doc-btn').forEach(btn => {
    btn.addEventListener('click', () => openDocFormForEdit(btn.dataset.docId));
  });
  tbody.querySelectorAll('.delete-doc-btn').forEach(btn => {
    btn.addEventListener('click', () => confirmDeleteDoc(btn.dataset.docId));
  });
  tbody.querySelectorAll('.edit-pending-btn').forEach(btn => {
    btn.addEventListener('click', () => openDocFormForEdit(btn.dataset.docId));
  });
  tbody.querySelectorAll('.approve-pending-btn').forEach(btn => {
    btn.addEventListener('click', () => approvePendingDoc(btn.dataset.docId));
  });
  tbody.querySelectorAll('.reject-pending-btn').forEach(btn => {
    btn.addEventListener('click', () => rejectPendingDoc(btn.dataset.docId));
  });
  const approveAllBtn = document.getElementById('approve-all-pending-btn');
  if (approveAllBtn) approveAllBtn.addEventListener('click', approveAllPending);

  tbody.querySelectorAll('.btn-source-eye').forEach(btn => {
    btn.addEventListener('click', () => window.open(btn.dataset.url, '_blank'));
  });

  tbody.querySelectorAll('.btn-preview-pdf').forEach(btn => {
    btn.addEventListener('click', () => window.open(btn.dataset.url, '_blank'));
  });

  updateSelectionUI();
  updateSortIndicators();
  wireSortHeaders();

  // ---- Bulk edit wiring ----
  const bulkEditBtn = document.getElementById('bulk-edit-btn');
  const bulkEditRow = document.querySelector('.bulk-edit-row');
  const applyBulkBtn = document.getElementById('apply-bulk-edit-btn');

  const beLevel = document.getElementById('be-level');
  const beSubject = document.getElementById('be-subject');
  const beType = document.getElementById('be-type');
  const beTrimestre = document.getElementById('be-trimestre');
  const beHost = document.getElementById('be-host');
  if (beLevel) beLevel.innerHTML = APP.db.levels.map(grp =>
    `<optgroup label="${escapeAttr(localized(grp.name))}">${grp.years.map(y => `<option value="${escapeAttr(y.id)}">${escapeHTML(localized(y.name))}</option>`).join('')}</optgroup>`
  ).join('');
  if (beSubject) beSubject.innerHTML = `<option value="">—</option>` + APP.db.subjects.map(s => `<option value="${escapeAttr(s.id)}">${escapeHTML(localized(s.name))}</option>`).join('');
  if (beType) beType.innerHTML = APP.db.documentTypes.map(ty => `<option value="${escapeAttr(ty.id)}">${escapeHTML(localized(ty.name))}</option>`).join('');
  if (beTrimestre) beTrimestre.innerHTML = `<option value="">—</option>` + (APP.db.trimestres || []).map(tr => `<option value="${escapeAttr(tr.id)}">${escapeHTML(localized(tr.name))}</option>`).join('');

  (function populateBeUrlDatalist() {
    var dl = document.getElementById('be-url-datalist');
    if (!dl) return;
    var urls = new Set();
    (APP.db.documents || []).forEach(function(d) {
      if (d.urlSource) urls.add(d.urlSource);
      if (d.urlPdf) urls.add(d.urlPdf);
      if (d.previewUrl) urls.add(d.previewUrl);
      if (d.downloadUrl) urls.add(d.downloadUrl);
    });
    dl.innerHTML = '';
    urls.forEach(function(u) { var o = document.createElement('option'); o.value = u; dl.appendChild(o); });
  })();

  if (bulkEditBtn) bulkEditBtn.addEventListener('click', () => {
    const count = tbody.querySelectorAll('.doc-select-cb:checked').length;
    if (!count) return;
    bulkEditRow.style.display = bulkEditRow.style.display === 'none' ? '' : 'none';
  });

  if (applyBulkBtn) applyBulkBtn.addEventListener('click', () => {
    const ids = [...tbody.querySelectorAll('.doc-select-cb:checked')].map(cb => cb.dataset.docId);
    if (!ids.length) return;
    const updates = {};
    if (document.getElementById('be-level-cb').checked) updates.level = beLevel.value;
    if (document.getElementById('be-subject-cb').checked) updates.subject = beSubject.value || null;
    if (document.getElementById('be-type-cb').checked) updates.type = beType.value;
    if (document.getElementById('be-host-cb').checked) updates.host = beHost.value.trim();
    if (document.getElementById('be-trimestre-cb').checked) updates.trimestre = beTrimestre.value || null;
    if (document.getElementById('be-year-cb').checked) updates.year = parseInt(document.getElementById('be-year').value, 10) || new Date().getFullYear();
    if (document.getElementById('be-source-cb').checked && document.getElementById('be-source').value.trim()) updates.source = document.getElementById('be-source').value.trim();
    if (document.getElementById('be-url-source-cb').checked && document.getElementById('be-url-source').value.trim()) updates.urlSource = document.getElementById('be-url-source').value.trim();
    if (document.getElementById('be-url-pdf-cb').checked && document.getElementById('be-url-pdf').value.trim()) updates.urlPdf = document.getElementById('be-url-pdf').value.trim();
    if (!Object.keys(updates).length) return showToast('Aucun champ sélectionné');
    const ok = window.confirm('Modifier ' + ids.length + ' document(s) ?\n' + Object.keys(updates).join(', '));
    if (!ok) return;
    ids.forEach(id => {
      const local = getLocalDocs();
      const li = local.findIndex(d => d.id === id);
      if (li !== -1) { Object.assign(local[li], updates); saveLocalDocs(local); return; }
      const base = APP.db.documents.find(d => d.id === id);
      if (!base) return;
      const clone = Object.assign({}, base, updates);
      const allLocal = getLocalDocs();
      allLocal.push(clone);
      saveLocalDocs(allLocal);
    });
    applyLocalDocOverrides();
    renderAdminDocTable();
    showToast(ids.length + ' document(s) modifié(s)');
  });
}

function updateSortIndicators() {
  document.querySelectorAll('.admin-doc-table th.sortable').forEach(th => {
    const key = th.dataset.sort;
    const text = th.textContent.replace(/[▲▼].*$/, '').trim();
    if (key === sortState.key) {
      th.textContent = text + ' ' + (sortState.dir === 'asc' ? '▲' : '▼');
    } else {
      th.textContent = text;
    }
  });
}

function wireSortHeaders() {
  document.querySelectorAll('.admin-doc-table th.sortable').forEach(th => {
    th.removeEventListener('click', sortClickHandler);
    th.addEventListener('click', sortClickHandler);
  });
}

function sortClickHandler(e) {
  const key = e.currentTarget.dataset.sort;
  if (sortState.key === key) {
    sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
  } else {
    sortState.key = key;
    sortState.dir = 'asc';
  }
  renderAdminDocTable();
}

function openDocFormForEdit(docId) {
  let doc = APP.db.documents.find(d => d.id === docId);
  editingIsPending = false;
  if (!doc) {
    doc = getPendingDocs().find(d => d.id === docId);
    if (!doc) return;
    editingIsPending = true;
  }
  editingDocId = docId;

  // Reset auto-translate state so modifying French re-triggers translation
  titleAutoFill = true;
  descAutoFill = true;
  ['doc-form-title-ar','doc-form-title-en','doc-form-desc-ar','doc-form-desc-en'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.dataset.autofilled = 'true'; }
  });

  document.getElementById('doc-form-title-fr').value = doc.title.fr || '';
  document.getElementById('doc-form-title-ar').value = doc.title.ar || '';
  document.getElementById('doc-form-title-en').value = doc.title.en || '';
  document.getElementById('doc-form-desc-fr').value = doc.description?.fr || '';
  document.getElementById('doc-form-desc-ar').value = doc.description?.ar || '';
  document.getElementById('doc-form-desc-en').value = doc.description?.en || '';

  // Trigger translation for any filled French field (regardless of ar/en existing)
  if (doc.title.fr) {
    document.getElementById('doc-form-title-fr').dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (doc.description?.fr) {
    document.getElementById('doc-form-desc-fr').dispatchEvent(new Event('input', { bubbles: true }));
  }
  document.getElementById('doc-form-level').value = doc.level || '';
  document.getElementById('doc-form-stream').value = doc.stream || '';
  document.getElementById('doc-form-subject').value = doc.subject || '';
  document.getElementById('doc-form-type').value = doc.type || '';
  document.getElementById('doc-form-year').value = doc.year || '';
  document.getElementById('doc-form-trimestre').value = doc.trimestre || '';
  document.getElementById('doc-form-wilaya').value = doc.wilaya || '';
  document.getElementById('doc-form-pages').value = doc.pages || '';
  document.getElementById('doc-form-size').value = doc.size || '';
  document.getElementById('doc-form-host').value = doc.host || 'drive';
  document.getElementById('doc-form-preview-url').value = doc.previewUrl || '';
  document.getElementById('doc-form-download-url').value = doc.downloadUrl || '';
  document.getElementById('doc-form-source').value = doc.source || '';
  document.getElementById('doc-form-url-source').value = doc.urlSource || '';
  document.getElementById('doc-form-url-pdf').value = doc.urlPdf || '';

  // Auto-fetch file info from stored URLs (silently, only if fields are empty or placeholder)
  const previewUrl = doc.previewUrl || doc.downloadUrl;
  if (previewUrl) {
    const sizeField = document.getElementById('doc-form-size');
    const pagesField = document.getElementById('doc-form-pages');
    const currentPages = doc.pages || '';
    const currentSize = doc.size || '';
    if (!sizeField.value || sizeField.value === '—' || !currentSize || currentSize === '—') {
      detectPdfMeta(previewUrl).then(meta => { if (meta && meta.size && !sizeField.value) sizeField.value = meta.size; });
    }
    if (!pagesField.value || pagesField.value === '—' || !currentPages || currentPages === '—') {
      detectPdfMeta(previewUrl).then(meta => { if (meta && meta.pages > 0 && !pagesField.value) pagesField.value = String(meta.pages); });
    }
  }

  document.getElementById('doc-form-title-heading').textContent = t('admin.editDoc');
  document.getElementById('doc-form-submit-btn').textContent = t('admin.saveChanges');

  // Switch to Ajouter sub-tab
  document.querySelectorAll('.admin-sub-tab').forEach(function(b) { b.classList.remove('active'); });
  document.querySelector('.admin-sub-tab[data-subtab="docs-add"]')?.classList.add('active');
  document.querySelectorAll('#tab-panel-docs .admin-sub-panel').forEach(function(p) { p.classList.add('hidden'); });
  document.getElementById('sub-panel-docs-add')?.classList.remove('hidden');
  document.getElementById('sub-panel-docs-add')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function resetDocForm() {
  editingDocId = null;
  editingIsPending = false;
  document.getElementById('doc-form').reset();
  document.getElementById('doc-form-title-heading').textContent = t('admin.addDoc');
  document.getElementById('doc-form-submit-btn').textContent = t('admin.save');
  // Reset auto-translate state
  titleAutoFill = true;
  descAutoFill = true;
  ['doc-form-title-ar','doc-form-title-en','doc-form-desc-ar','doc-form-desc-en'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.dataset.autofilled = 'false'; el.placeholder = ''; }
  });
  if (titleTimer) clearTimeout(titleTimer);
  if (descTimer) clearTimeout(descTimer);
}

function confirmDeleteDoc(docId) {
  let doc = APP.db.documents.find(d => d.id === docId);
  if (!doc) doc = getPendingDocs().find(d => d.id === docId);
  if (!doc) return;
  const ok = window.confirm(t('admin.confirmDelete') + '\n\n"' + localized(doc.title) + '"');
  if (!ok) return;

  deleteDocEverywhere(docId);
  applyLocalDocOverrides();
  renderAdminDocTable();
  showToast(t('admin.docDeleted'));
  if (editingDocId === docId) resetDocForm();
}

// Détection best-effort (taille + nombre de pages réel) d'un PDF depuis son URL, 100 % côté
// navigateur (aucun backend). Google Drive : l'URL de téléchargement uc?export=download
// renvoie 403 aux fetchs cross-origin du navigateur, donc on lit la taille RÉELLE du fichier
// dans la page viewer (/preview, lisible en CORS) via itemJson. Les pages d'un PDF Drive ne
// sont lues par requêtes Range sur drive.usercontent.google.com (comptage PDF intégré). Sinon : HEAD
// pour la taille puis téléchargement + pdfjs-dist (CDN) pour les pages, avec repli sur le
// /Count de l'en-tête du PDF. pages vaut 0 si le comptage a échoué (jamais d'estimation).
function normalizePdfUrl(url) {
  const u = url.trim();
  const gdMatch = u.match(/drive\.google\.com\/file\/d\/([^/?#&]+)/);
  if (gdMatch) return 'https://drive.google.com/uc?export=download&id=' + gdMatch[1];
  return u;
}

function extractDriveSizeFromViewerHtml(html) {
  const item = html.match(/itemJson:\s*\[([\s\S]*?)\]\s*\};/);
  if (!item) return null;
  const sizeMatch = item[1].match(/\[null,null,"(\d+)"\]/);
  if (!sizeMatch) return null;
  const bytes = parseInt(sizeMatch[1], 10);
  return bytes > 0 ? bytes : null;
}

async function detectPdfMeta(url) {
  if (!url || !url.trim()) return null;
  const gdMatch = url.trim().match(/drive\.google\.com\/file\/d\/([^/?#&]+)/);
  if (gdMatch) {
    const fileId = gdMatch[1];
    try {
      const res = await fetch('https://drive.google.com/file/d/' + fileId + '/preview', { signal: AbortSignal.timeout(20000) });
      if (res.ok) {
        const bytes = extractDriveSizeFromViewerHtml(await res.text());
        if (bytes) {
          let pages = await countDrivePdfPages(fileId);
          if (!pages) {
            try {
              const dl = await fetch('https://drive.usercontent.google.com/download?id=' + encodeURIComponent(fileId) + '&export=download', { signal: AbortSignal.timeout(30000) });
              if (dl.ok) {
                const buf = await dl.arrayBuffer();
                const pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.min.mjs');
                const doc = await pdfjs.getDocument({ data: buf, disableWorker: true, isEvalSupported: false }).promise;
                if (doc && typeof doc.numPages === 'number' && doc.numPages > 0) pages = doc.numPages;
                if (typeof doc.destroy === 'function') doc.destroy();
              }
            } catch { /* leave pages = 0 */ }
          }
          return { size: formatFileSize(bytes), pages };
        }
      }
    } catch { /* ignore CORS/network errors */ }
    return null;
  }
  const target = normalizePdfUrl(url);
  let bytes = null;
  try {
    const headRes = await fetch(target, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
    const len = headRes.headers.get('Content-Length');
    if (len && parseInt(len, 10) > 0) bytes = parseInt(len, 10);
  } catch { /* ignore CORS/network errors */ }
  let pages = 0;
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(25000) });
    if (res.ok) {
      const buf = await res.arrayBuffer();
      if (!bytes) bytes = buf.byteLength;
      if (buf.byteLength >= 5 && new TextDecoder('latin1').decode(buf.slice(0, 5)) === '%PDF-') {
        try {
          const pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.min.mjs');
          const doc = await pdfjs.getDocument({ data: buf, disableWorker: true, isEvalSupported: false }).promise;
          if (doc && typeof doc.numPages === 'number' && doc.numPages > 0) pages = doc.numPages;
          if (typeof doc.destroy === 'function') doc.destroy();
        } catch {
          const text = new TextDecoder('latin1').decode(buf.slice(0, 16384));
          const m = text.match(/\/Type\s*\/Pages[^>]*\/Count\s+(\d+)/);
          if (m && m[1]) {
            const c = parseInt(m[1], 10);
            if (c > 0 && c < 500) pages = c;
          }
        }
      }
    }
  } catch { /* ignore CORS/network errors */ }
  if (!bytes) return null;
  return { size: formatFileSize(bytes), pages };
}

function pdfInflateRaw(data) {
  data = new Uint8Array(data);
  const out = [];
  let bitPos = 0;
  function bits(n) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byteIdx = bitPos >> 3, bitIdx = bitPos & 7;
      if (byteIdx < data.length) v |= ((data[byteIdx] >> bitIdx) & 1) << i;
      bitPos++;
    }
    return v;
  }
  function buildCanonical(lengths) {
    const maxBits = Math.max(0, ...lengths);
    const counts = new Array(maxBits + 1).fill(0);
    for (const l of lengths) if (l > 0) counts[l]++;
    const first = new Array(maxBits + 1).fill(0);
    let code = 0;
    for (let l = 1; l <= maxBits; l++) { code = (code + counts[l - 1]) << 1; first[l] = code; }
    const symbolsByLen = new Array(maxBits + 1).fill(null).map(() => []);
    for (let sym = 0; sym < lengths.length; sym++) { const l = lengths[sym]; if (l > 0) symbolsByLen[l].push(sym); }
    return { counts, first, symbolsByLen, maxBits };
  }
  function decodeSym(t) {
    let code = 0, first = 0;
    for (let l = 1; l <= t.maxBits; l++) {
      code |= bits(1);
      const c = t.counts[l];
      if (code - first < c) return t.symbolsByLen[l][code - first];
      first = (first + c) << 1;
      code <<= 1;
    }
    throw new Error('bad huffman code');
  }
  const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const LEN_EXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const DIST_EXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  const FIX_LEN = new Array(288);
  for (let i = 0; i < 144; i++) FIX_LEN[i] = 8;
  for (let i = 144; i < 256; i++) FIX_LEN[i] = 9;
  for (let i = 256; i < 280; i++) FIX_LEN[i] = 7;
  for (let i = 280; i < 288; i++) FIX_LEN[i] = 8;
  const FIX_DIST = new Array(30).fill(5);
  const CLEN_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
  let last = false;
  do {
    last = bits(1) === 1;
    const btype = bits(2);
    if (btype === 0) {
      bitPos = (bitPos + 7) & ~7;
      const len = bits(16), nlen = bits(16);
      if ((len ^ 0xFFFF) !== nlen) throw new Error('stored block length mismatch');
      const base = bitPos >> 3;
      for (let i = 0; i < len; i++) out.push(data[base + i]);
      bitPos += len * 8;
      continue;
    }
    let litLen, dist;
    if (btype === 1) { litLen = buildCanonical(FIX_LEN); dist = buildCanonical(FIX_DIST); }
    else if (btype === 2) {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const clenLens = new Array(19).fill(0);
      for (let i = 0; i < hclen; i++) clenLens[CLEN_ORDER[i]] = bits(3);
      const clenT = buildCanonical(clenLens);
      const allLens = [];
      while (allLens.length < hlit + hdist) {
        const s = decodeSym(clenT);
        if (s < 16) allLens.push(s);
        else if (s === 16) { const r = bits(2) + 3; const prev = allLens[allLens.length - 1]; for (let i = 0; i < r; i++) allLens.push(prev); }
        else if (s === 17) { const r = bits(3) + 3; for (let i = 0; i < r; i++) allLens.push(0); }
        else { const r = bits(7) + 11; for (let i = 0; i < r; i++) allLens.push(0); }
      }
      litLen = buildCanonical(allLens.slice(0, hlit));
      dist = buildCanonical(allLens.slice(hlit, hlit + hdist));
    } else throw new Error('bad block type');
    while (true) {
      const s = decodeSym(litLen);
      if (s < 256) out.push(s);
      else if (s === 256) break;
      else {
        const li = s - 257;
        const len = LEN_BASE[li] + bits(LEN_EXT[li]);
        const ds = decodeSym(dist);
        const d = DIST_BASE[ds] + bits(DIST_EXT[ds]);
        const start = out.length - d;
        for (let i = 0; i < len; i++) out.push(out[start + i]);
      }
    }
  } while (!last);
  return Uint8Array.from(out);
}

function pdfToLatin1(s) { let out = ''; for (let i = 0; i < s.length; i += 8000) out += String.fromCharCode.apply(null, s.subarray(i, i + 8000)); return out; }
function pdfInflateFlate(raw) {
  const z = new Uint8Array(Math.max(0, raw.length - 6));
  for (let i = 0; i < z.length; i++) z[i] = raw.charCodeAt(i + 2) & 0xff;
  return pdfToLatin1(pdfInflateRaw(z));
}
function pdfGetDict(text, fromIdx) {
  const s = text.indexOf('<<', fromIdx);
  if (s < 0) return null;
  let depth = 0, i = s;
  for (; i < text.length; i++) {
    if (text[i] === '<' && text[i + 1] === '<') depth++;
    else if (text[i] === '>' && text[i + 1] === '>') { depth--; i++; if (depth === 0) break; }
  }
  return { dict: text.slice(s, i + 1) };
}
function pdfDictValue(dict, key) {
  const m = dict.match(new RegExp('/' + key + '\\s+([^\\s\\[\\]<>]+)'));
  if (m) return m[1];
  const arr = dict.match(new RegExp('/' + key + '\\s*(\\[[^\\]]*\\])'));
  if (arr) return arr[1];
  return null;
}
function pdfParseXrefTable(chunk) {
  const map = {};
  const re = /xref\s+(\d+)\s+(\d+)\s+((?:(?:\d{10})\s+\d{5}\s+[nf]\s*)+)/g;
  let m;
  while ((m = re.exec(chunk))) {
    const start = parseInt(m[1], 10), count = parseInt(m[2], 10);
    const entries = m[3].trim().split(/\s+/);
    for (let i = 0; i < count; i++) {
      if (entries[i * 3 + 2] === 'n') map[start + i] = { offset: parseInt(entries[i * 3], 10) };
    }
  }
  return map;
}
function pdfParseXrefStream(chunk) {
  const objStart = chunk.search(/\d+\s+\d+\s+obj\s*<<[\s\S]*?\/Type\s*\/XRef/);
  if (objStart < 0) return null;
  const dd = pdfGetDict(chunk, objStart);
  if (!dd) return null;
  const w = pdfDictValue(dd.dict, 'W');
  if (!w) return null;
  const ws = w.slice(1, -1).trim().split(/\s+/).map(Number);
  let idxPairs = [];
  const index = pdfDictValue(dd.dict, 'Index');
  if (index) {
    const arr = index.slice(1, -1).trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < arr.length; i += 2) idxPairs.push([arr[i], arr[i + 1]]);
  } else {
    idxPairs = [[0, parseInt(pdfDictValue(dd.dict, 'Size'), 10)]];
  }
  const sm = chunk.match(/stream\r?\n([\s\S]*?)\r?\n?endstream/);
  if (!sm) return null;
  let raw = sm[1];
  if (pdfDictValue(dd.dict, 'Filter') === '/FlateDecode') raw = pdfInflateFlate(raw);
  const [w0, w1, w2] = ws;
  const map = {};
  for (const [istart, icount] of idxPairs) {
    for (let i = 0; i < icount; i++) {
      const off = istart + i;
      const base = i * (w0 + w1 + w2);
      const t = raw.charCodeAt(base) & 0xff;
      if (w1 > 0) {
        let f1 = 0;
        for (let b = 0; b < w1; b++) f1 = (f1 << 8) | (raw.charCodeAt(base + 1 + b) & 0xff);
        if (t === 1) map[off] = { offset: f1 };
        else if (t === 2) {
          let f2 = 0;
          for (let b = 0; b < w2; b++) f2 = (f2 << 8) | (raw.charCodeAt(base + 1 + w1 + b) & 0xff);
          map[off] = { stream: f1, index: f2 };
        }
      }
    }
  }
  return map;
}
function pdfExtractEmbedded(data, first, targetIndex) {
  let pos = first, idx = 0;
  const len = data.length;
  while (pos < len && idx <= targetIndex) {
    while (pos < len && /\s/.test(data[pos])) pos++;
    const lastStart = pos;
    while (pos < len && /\d/.test(data[pos])) pos++;
    while (pos < len && /\s/.test(data[pos])) pos++;
    let end;
    if (data[pos] === '<' && data[pos + 1] === '<') {
      let depth = 0;
      for (; pos < len; pos++) {
        if (data[pos] === '<' && data[pos + 1] === '<') depth++;
        else if (data[pos] === '>' && data[pos + 1] === '>') { depth--; pos++; if (depth === 0) break; }
      }
      end = pos + 1;
    } else if (data.substr(pos, 6) === 'stream') {
      const e = data.indexOf('endstream', pos);
      end = e >= 0 ? e + 9 : len;
      pos = end;
    } else {
      const m2 = /([\s<])/.exec(data.slice(pos));
      end = m2 ? pos + m2.index : len;
      pos = end;
    }
    if (idx === targetIndex) return data.slice(lastStart, end);
    idx++;
  }
  return null;
}
async function countDrivePdfPages(fileId) {
  const base = 'https://drive.usercontent.google.com/download?id=' + encodeURIComponent(fileId) + '&export=download';
  async function fetchRange(start, end) {
    const range = start < 0 ? 'bytes=-' + (-start) : 'bytes=' + start + '-' + end;
    const res = await fetch(base, { headers: { Range: range }, signal: AbortSignal.timeout(25000) });
    if (!res.ok) throw new Error('http ' + res.status);
    return pdfToLatin1(new Uint8Array(await res.arrayBuffer()));
  }
  try {
    const tail = await fetchRange(-4096, -1);
    const rootM = tail.match(/\/Root\s+(\d+)\s+0\s+R/);
    if (!rootM) return 0;
    const rootNum = parseInt(rootM[1], 10);
    const sxs = tail.match(/startxref\s+(\d+)/g);
    if (!sxs) return 0;
    const lastSx = parseInt(sxs[sxs.length - 1].match(/\d+/)[0], 10);
    const lt = tail.lastIndexOf('trailer');
    const td = lt >= 0 ? pdfGetDict(tail, lt) : null;
    let xrefStm = td ? parseInt(pdfDictValue(td.dict, 'XRefStm'), 10) : NaN;
    let prev = td ? parseInt(pdfDictValue(td.dict, 'Prev'), 10) : NaN;
    const map = {};
    let cursor = lastSx;
    for (let hop = 0; hop < 8; hop++) {
      const chunk = await fetchRange(cursor, cursor + 8192);
      Object.assign(map, pdfParseXrefTable(chunk));
      const stm = pdfParseXrefStream(chunk);
      if (stm) Object.assign(map, stm);
      const ti = chunk.indexOf('trailer');
      if (ti >= 0) { const t = pdfGetDict(chunk, ti); if (t) { const p = pdfDictValue(t.dict, 'Prev'); if (p) prev = parseInt(p, 10); } }
      if (!isNaN(xrefStm) && xrefStm !== cursor) {
        const sc = await fetchRange(xrefStm, xrefStm + 8192);
        const stm2 = pdfParseXrefStream(sc);
        if (stm2) Object.assign(map, stm2);
        xrefStm = NaN;
      }
      if (!isNaN(prev) && prev !== cursor) { cursor = prev; prev = NaN; continue; }
      break;
    }
    const rootE = map[rootNum];
    if (!rootE || rootE.offset === undefined) return 0;
    const rootChunk = await fetchRange(rootE.offset, rootE.offset + 16384);
    const pm = rootChunk.match(/\/Pages\s+(\d+)\s+0\s+R/);
    if (!pm) return 0;
    const pagesNum = parseInt(pm[1], 10);
    const entry = map[pagesNum];
    if (!entry) return 0;
    let pagesChunk;
    if (entry.offset !== undefined) {
      pagesChunk = await fetchRange(entry.offset, entry.offset + 16384);
    } else if (entry.stream !== undefined) {
      const stE = map[entry.stream];
      if (!stE || stE.offset === undefined) return 0;
      const stChunk = await fetchRange(stE.offset, stE.offset + 262144);
      const dd = pdfGetDict(stChunk, 0);
      if (!dd) return 0;
      const first = parseInt(pdfDictValue(dd.dict, 'First'), 10);
      const sm = stChunk.match(/stream\r?\n([\s\S]*?)\r?\n?endstream/);
      if (!sm) return 0;
      let raw = sm[1];
      if (pdfDictValue(dd.dict, 'Filter') === '/FlateDecode') raw = pdfInflateFlate(raw);
      const embedded = pdfExtractEmbedded(raw, first, entry.index);
      if (!embedded) return 0;
      pagesChunk = embedded;
    } else return 0;
    const cm = pagesChunk.match(/\/Count\s+(\d+)/);
    if (!cm) return 0;
    return parseInt(cm[1], 10);
  } catch (e) {
    return 0;
  }
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

async function translateText(text, targetLang) {
  if (!text.trim()) return '';
  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 500))}&langpair=fr|${targetLang}`;
    const res = await fetch(url);
    const data = await res.json();
    return data.responseData?.translatedText || text;
  } catch {
    return text;
  }
}

function wireDocManagerEvents() {
  const form = document.getElementById('doc-form');

  // Auto-translate Arabic and English from French title
  const titleFr = document.getElementById('doc-form-title-fr');
  const titleAr = document.getElementById('doc-form-title-ar');
  const titleEn = document.getElementById('doc-form-title-en');
  titleAutoFill = true;
  titleTimer = null;
  function isAutoTranslateOn() {
    var cb = document.getElementById('auto-translate-toggle');
    return cb && cb.checked;
  }
  titleFr.addEventListener('input', () => {
    if (!titleAutoFill || !isAutoTranslateOn()) return;
    clearTimeout(titleTimer);
    const val = titleFr.value;
    if (!val) { titleAr.value = ''; titleEn.value = ''; return; }
    titleTimer = setTimeout(async () => {
      if (titleAr.value === '' || titleAr.dataset.autofilled === 'true') {
        titleAr.dataset.autofilled = 'true';
        titleAr.placeholder = '...';
        titleAr.value = await translateText(val, 'ar');
        if (titleAr.dataset.autofilled === 'true') titleAr.placeholder = '';
      }
      if (titleEn.value === '' || titleEn.dataset.autofilled === 'true') {
        titleEn.dataset.autofilled = 'true';
        titleEn.placeholder = '...';
        titleEn.value = await translateText(val, 'en');
        if (titleEn.dataset.autofilled === 'true') titleEn.placeholder = '';
      }
    }, 600);
  });
  titleAr.addEventListener('input', () => { titleAr.dataset.autofilled = 'false'; titleAutoFill = false; });
  titleEn.addEventListener('input', () => { titleEn.dataset.autofilled = 'false'; titleAutoFill = false; });

  // Auto-translate Arabic and English from French description
  const descFr = document.getElementById('doc-form-desc-fr');
  const descAr = document.getElementById('doc-form-desc-ar');
  const descEn = document.getElementById('doc-form-desc-en');
  descAutoFill = true;
  descTimer = null;
  descFr.addEventListener('input', () => {
    if (!descAutoFill || !isAutoTranslateOn()) return;
    clearTimeout(descTimer);
    const val = descFr.value;
    if (!val) { descAr.value = ''; descEn.value = ''; return; }
    descTimer = setTimeout(async () => {
      if (descAr.value === '' || descAr.dataset.autofilled === 'true') {
        descAr.dataset.autofilled = 'true';
        descAr.placeholder = '...';
        descAr.value = await translateText(val, 'ar');
        if (descAr.dataset.autofilled === 'true') descAr.placeholder = '';
      }
      if (descEn.value === '' || descEn.dataset.autofilled === 'true') {
        descEn.dataset.autofilled = 'true';
        descEn.placeholder = '...';
        descEn.value = await translateText(val, 'en');
        if (descEn.dataset.autofilled === 'true') descEn.placeholder = '';
      }
    }, 600);
  });
  descAr.addEventListener('input', () => { descAr.dataset.autofilled = 'false'; descAutoFill = false; });
  descEn.addEventListener('input', () => { descEn.dataset.autofilled = 'false'; descAutoFill = false; });

  // Auto-fetch file info from URL (paste + on input when empty)
  const previewUrl = document.getElementById('doc-form-preview-url');
  const downloadUrl = document.getElementById('doc-form-download-url');
  const sizeField = document.getElementById('doc-form-size');
  const pagesField = document.getElementById('doc-form-pages');
  async function tryAutoFetchFromUrl(url) {
    if (!url) return;
    const meta = await detectPdfMeta(url);
    if (!meta) return;
    if (!sizeField.value && meta.size) sizeField.value = meta.size;
    if (!pagesField.value && meta.pages > 0) pagesField.value = String(meta.pages);
  }
  [previewUrl, downloadUrl].forEach(field => {
    if (!field) return;
    field.addEventListener('paste', () => {
      setTimeout(() => tryAutoFetchFromUrl(field.value.trim()), 100);
    });
    field.addEventListener('input', () => {
      if (field.value.trim()) {
        setTimeout(() => tryAutoFetchFromUrl(field.value.trim()), 300);
      }
    });
    field.addEventListener('blur', () => {
      if (!sizeField.value || !pagesField.value) tryAutoFetchFromUrl(field.value.trim());
    });
  });

  // TAB key → fill field from placeholder
  document.querySelectorAll('#doc-form input, #doc-form textarea').forEach(el => {
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !el.value && el.placeholder) {
        el.value = el.placeholder;
      }
    });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const titleFr = document.getElementById('doc-form-title-fr').value.trim();
    const titleAr = document.getElementById('doc-form-title-ar').value.trim();
    const titleEn = document.getElementById('doc-form-title-en').value.trim();
    const previewUrl = document.getElementById('doc-form-preview-url').value.trim();
    const downloadUrl = document.getElementById('doc-form-download-url').value.trim();

    if (!titleFr || !previewUrl || !downloadUrl) {
      showToast(t('admin.requiredFieldsMissing'));
      return;
    }

    if (!sizeField.value || !pagesField.value) await tryAutoFetchFromUrl(previewUrl || downloadUrl);

    const id = editingDocId || nextDocId(APP.db.documents);
    const existing = editingDocId ? APP.db.documents.find(d => d.id === editingDocId) : null;
    const existingPending = editingDocId && !existing ? getPendingDocs().find(d => d.id === editingDocId) : null;

    const doc = {
      id,
      title: { fr: titleFr, ar: titleAr || titleFr, en: titleEn || titleFr },
      level: document.getElementById('doc-form-level').value,
      stream: document.getElementById('doc-form-stream').value || null,
      subject: document.getElementById('doc-form-subject').value,
      type: document.getElementById('doc-form-type').value,
      year: parseInt(document.getElementById('doc-form-year').value, 10) || new Date().getFullYear(),
      trimestre: document.getElementById('doc-form-trimestre').value || null,
      wilaya: document.getElementById('doc-form-wilaya').value.trim() || null,
      description: {
        fr: document.getElementById('doc-form-desc-fr').value.trim(),
        ar: document.getElementById('doc-form-desc-ar').value.trim(),
        en: document.getElementById('doc-form-desc-en').value.trim()
      },
      fileType: 'pdf',
      pages: parseInt(document.getElementById('doc-form-pages').value, 10) || 1,
      size: document.getElementById('doc-form-size').value.trim() || '—',
      previewUrl,
      downloadUrl,
      host: document.getElementById('doc-form-host').value,
      source: document.getElementById('doc-form-source').value.trim() || existing?.source || existingPending?.source || '',
      urlSource: document.getElementById('doc-form-url-source').value.trim() || existing?.urlSource || existingPending?.urlSource || '',
      urlPdf: document.getElementById('doc-form-url-pdf').value.trim() || existing?.urlPdf || existingPending?.urlPdf || '',
      downloads: existing?.downloads || existingPending?.downloads || 0,
      rating: existing?.rating || existingPending?.rating || 0,
      tags: existing?.tags || existingPending?.tags || []
    };

    if (editingIsPending) {
      const pending = getPendingDocs();
      const idx = pending.findIndex(d => d.id === id);
      if (idx >= 0) pending[idx] = doc;
      else pending.push(doc);
      savePendingDocs(pending);
    } else {
      upsertLocalDoc(doc);
      applyLocalDocOverrides();
    }
    renderAdminDocTable();
    resetDocForm();
    showToast(editingDocId ? t('admin.docUpdated') : t('admin.docAdded'));
  });

  document.getElementById('doc-form-cancel-btn').addEventListener('click', resetDocForm);

  const searchInput = document.getElementById('admin-doc-search');
  if (searchInput) {
    searchInput.addEventListener('input', debounce(renderAdminDocTable, 200));
  }

  document.getElementById('export-db-btn').addEventListener('click', exportDbJson);
  wireGithubSync();

  // Spell check descriptions via AI
  const spellCheckBtn = document.getElementById('spell-check-btn');
  if (spellCheckBtn) {
    spellCheckBtn.addEventListener('click', async () => {
      const frText = document.getElementById('doc-form-desc-fr').value.trim();
      if (!frText) { showToast('Remplis d\'abord la description en français.'); return; }
      const key = typeof getSelectedKey === 'function' ? getSelectedKey() : null;
      if (!key && typeof getActiveKey === 'function') {
        // fallback to any stored key
        if (typeof getStoredKeys === 'function') {
          const keys = getStoredKeys();
          if (keys.length) {
            spellCheckBtn.textContent = '⏳ Correction…';
            spellCheckBtn.disabled = true;
            try {
              const corrected = await correctTextWithAI(frText, keys[0]);
              if (corrected && corrected !== frText) {
                document.getElementById('doc-form-desc-fr').value = corrected;
                document.getElementById('doc-form-desc-fr').dispatchEvent(new Event('input', { bubbles: true }));
                showToast('Description corrigée !');
              } else {
                showToast('Aucune correction nécessaire.');
              }
            } catch (err) {
              showToast('Erreur: ' + err.message);
            }
            spellCheckBtn.textContent = t('admin.spellCheck') || 'Corriger l\'orthographe (descriptions)';
            spellCheckBtn.disabled = false;
            return;
          }
        }
        showToast('Configure une clé API dans l\'onglet IA.');
        return;
      }
      if (!key) { showToast('Configure une clé API dans l\'onglet IA.'); return; }
      spellCheckBtn.textContent = '⏳ Correction…';
      spellCheckBtn.disabled = true;
      try {
        const corrected = await correctTextWithAI(frText, key);
        if (corrected && corrected !== frText) {
          document.getElementById('doc-form-desc-fr').value = corrected;
          document.getElementById('doc-form-desc-fr').dispatchEvent(new Event('input', { bubbles: true }));
          showToast('Description corrigée !');
        } else {
          showToast('Aucune correction nécessaire.');
        }
      } catch (err) {
        showToast('Erreur: ' + err.message);
      }
      spellCheckBtn.textContent = t('admin.spellCheck') || 'Corriger l\'orthographe (descriptions)';
      spellCheckBtn.disabled = false;
    });
  }
}

async function correctTextWithAI(text, keyConfig) {
  const apiKey = (typeof sanitizeApiKey === 'function') ? sanitizeApiKey(keyConfig.apiKey) : keyConfig.apiKey.trim();
  const prompt = 'Corrige les fautes d\'orthographe et de grammaire du texte suivant en français. Ne change PAS le contenu, corrige UNIQUEMENT les erreurs. Réponds UNIQUEMENT avec le texte corrigé, sans commentaire ni guillemets.\n\n' + text.slice(0, 1000);
  if (keyConfig.provider === 'openai') {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
      body: JSON.stringify({ model: keyConfig.model || 'gpt-4.1', messages: [{ role: 'user', content: prompt }], max_tokens: 500 })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() || text;
  }
  if (keyConfig.provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: keyConfig.model, max_tokens: 500, messages: [{ role: 'user', content: prompt }] })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim() || text;
  }
  if (keyConfig.provider === 'google') {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${keyConfig.model}:generateContent?key=${apiKey}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.map(p => p.text).join('\n').trim() || text;
  }
  throw new Error('Fournisseur non supporté pour la correction.');
}

async function exportDbJson() {
  try {
    const exportObj = await buildExportObj();
    const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'db.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    saveDbBackup('db.json', exportObj);
    renderDbBackupList();
    showToast(t('admin.exported'));
  } catch (err) {
    console.error('[INRY-Biblio] Échec de l\'export db.json:', err);
    showToast('Erreur export: ' + err.message);
  }
}

/* ---- PAT encryption helpers ---- */
const INRY_PAT_KEY_NAME = 'inry_pat_key';

async function getOrCreatePatKey() {
  const stored = localStorage.getItem(INRY_PAT_KEY_NAME);
  if (stored) {
    const rawKey = Uint8Array.from(atob(stored), c => c.charCodeAt(0));
    return crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const exported = await crypto.subtle.exportKey('raw', key);
  localStorage.setItem(INRY_PAT_KEY_NAME, btoa(String.fromCharCode(...new Uint8Array(exported))));
  return key;
}

async function encryptPat(pat) {
  if (!pat) return { encryptedPAT: '', patKey: '' };
  const key = await getOrCreatePatKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(pat));
  return {
    encryptedPAT: btoa(String.fromCharCode(...new Uint8Array(ciphertext))),
    patKey: btoa(String.fromCharCode(...iv))
  };
}

async function buildExportObj() {
  var ghCfg = getGithubConfig();
  var ghSync = {
    repo: ghCfg.repo || '',
    branch: ghCfg.branch || 'main',
    path: ghCfg.path || 'repo/data/db.json',
    autoPush: getGithubAutoPush()
  };
  if (ghCfg.pat) {
    try {
      var enc = await encryptPat(ghCfg.pat);
      ghSync.encryptedPAT = enc.encryptedPAT;
      ghSync.patKey = enc.patKey;
    } catch (e) { /* PAT encryption failed, omit from export */ }
  }
  return {
    meta: APP.db.meta,
    levels: APP.db.levels,
    streams: APP.db.streams,
    subjects: APP.db.subjects,
    documentTypes: APP.db.documentTypes,
    wilayas: APP.db.wilayas,
    institutions: APP.db.institutions,
    hosts: APP.db.hosts,
    documents: APP.db.documents,
    hidden: {
      docIds: getHiddenIds(),
      levelIds: getEntityHiddenIds('levels'),
      streamIds: getEntityHiddenIds('streams'),
      subjectIds: getEntityHiddenIds('subjects')
    },
    githubSync: ghSync
  };
}

/* ---- GitHub Sync ---- */
const GH_CONFIG_KEY = 'inry_github_sync';
const GH_AUTO_PUSH_KEY = 'inry_github_auto_push';

function getGithubConfig() {
  try {
    var raw = localStorage.getItem(GH_CONFIG_KEY);
    return raw ? JSON.parse(raw) : { pat: '', repo: '', branch: 'main', path: 'data/db.json' };
  } catch { return { pat: '', repo: '', branch: 'main', path: 'data/db.json' }; }
}

function saveGithubConfig(cfg) {
  try { localStorage.setItem(GH_CONFIG_KEY, JSON.stringify(cfg)); } catch {}
}

function getGithubAutoPush() {
  return localStorage.getItem(GH_AUTO_PUSH_KEY) === 'true';
}

function setGithubAutoPush(val) {
  try { localStorage.setItem(GH_AUTO_PUSH_KEY, val ? 'true' : 'false'); } catch {}
}

function githubLog(msg, isError) {
  var el = document.getElementById('github-push-log');
  var status = document.getElementById('github-push-status');
  if (el) {
    el.style.display = 'block';
    var line = document.createElement('div');
    line.style.color = isError ? 'var(--red-stamp)' : 'var(--ink-soft)';
    line.style.marginBottom = '2px';
    line.textContent = '[' + new Date().toLocaleTimeString() + '] ' + msg;
    el.appendChild(line);
    el.scrollTop = el.scrollHeight;
  }
  if (status) {
    status.textContent = isError ? '❌ ' + msg : '✅ ' + msg;
    status.style.color = isError ? 'var(--red-stamp)' : 'var(--green)';
  }
}

async function pushDbToGithub() {
  var cfg = getGithubConfig();
  if (!cfg.pat) { showToast('Token GitHub manquant'); githubLog('Token GitHub manquant', true); return; }
  if (!cfg.repo || !cfg.branch || !cfg.path) { showToast('Config GitHub incomplète'); githubLog('Config GitHub incomplète', true); return; }

  var statusEl = document.getElementById('github-push-status');
  if (statusEl) { statusEl.textContent = '⏳ Push en cours…'; statusEl.style.color = 'var(--ink-soft)'; }
  githubLog('Préparation du push…');

  try {
    applyLocalDocOverrides();
    var exportObj = await buildExportObj();
    var content = JSON.stringify(exportObj, null, 2);
    var encodedContent = btoa(unescape(encodeURIComponent(content)));

    var apiUrl = 'https://api.github.com/repos/' + cfg.repo + '/contents/' + cfg.path;
    var headers = { 'Authorization': 'token ' + cfg.pat, 'Accept': 'application/vnd.github.v3+json' };

    var existingSha = null;
    var getRes = await fetch(apiUrl + '?ref=' + cfg.branch, { headers: headers });
    if (getRes.ok) {
      var existing = await getRes.json();
      existingSha = existing.sha;
      githubLog('Fichier existant trouvé, SHA: ' + existingSha.substring(0, 8));
    } else if (getRes.status === 404) {
      githubLog('Fichier inexistant, création…');
    } else {
      var errText = await getRes.text();
      githubLog('Erreur lecture: ' + getRes.status + ' ' + errText, true);
      showToast('Erreur lecture GitHub');
      return;
    }

    var body = { message: 'chore(db): update db.json via inry-biblio admin [' + new Date().toISOString().slice(0, 19) + ']', content: encodedContent, branch: cfg.branch };
    if (existingSha) body.sha = existingSha;

    var putRes = await fetch(apiUrl, { method: 'PUT', headers: headers, body: JSON.stringify(body) });
    if (putRes.ok) {
      var result = await putRes.json();
      githubLog('Push réussi ! Commit: ' + (result.commit?.sha || '').substring(0, 8));
      showToast('db.json poussé sur GitHub ✓');
      saveDbBackup('github-push', exportObj);
      renderDbBackupList();
    } else {
      var errBody = await putRes.text();
      githubLog('Erreur push: ' + putRes.status + ' ' + errBody, true);
      showToast('Erreur push GitHub');
    }
  } catch (err) {
    githubLog('Erreur réseau: ' + err.message, true);
    showToast('Erreur: ' + err.message);
  }
}

function wireGithubSync() {
  var patInput = document.getElementById('github-pat-input');
  var repoInput = document.getElementById('github-repo-input');
  var branchInput = document.getElementById('github-branch-input');
  var pathInput = document.getElementById('github-path-input');
  var pushBtn = document.getElementById('github-push-btn');
  var saveCfgBtn = document.getElementById('github-save-config-btn');
  var autoPushCheck = document.getElementById('github-auto-push');

  var cfg = getGithubConfig();
  if (patInput) patInput.value = cfg.pat || '';
  if (repoInput) repoInput.value = cfg.repo || '';
  if (branchInput) branchInput.value = cfg.branch || 'main';
  if (pathInput) pathInput.value = cfg.path || 'data/db.json';
  if (autoPushCheck) autoPushCheck.checked = getGithubAutoPush();

  if (saveCfgBtn) {
    saveCfgBtn.addEventListener('click', function() {
      var newCfg = {
        pat: patInput ? patInput.value.trim() : '',
        repo: repoInput ? repoInput.value.trim() : '',
        branch: branchInput ? branchInput.value.trim() : 'main',
        path: pathInput ? pathInput.value.trim() : 'data/db.json'
      };
      saveGithubConfig(newCfg);
      showToast('Config GitHub sauvegardée');
      githubLog('Config sauvegardée');
    });
  }

  if (pushBtn) {
    pushBtn.addEventListener('click', function() {
      var cfg2 = getGithubConfig();
      cfg2.pat = patInput ? patInput.value.trim() : cfg2.pat;
      cfg2.repo = repoInput ? repoInput.value.trim() : cfg2.repo;
      cfg2.branch = branchInput ? branchInput.value.trim() : cfg2.branch;
      cfg2.path = pathInput ? pathInput.value.trim() : cfg2.path;
      saveGithubConfig(cfg2);
      pushDbToGithub();
    });
  }

  if (autoPushCheck) {
    autoPushCheck.addEventListener('change', function() {
      setGithubAutoPush(autoPushCheck.checked);
      showToast(autoPushCheck.checked ? 'Auto-push activé' : 'Auto-push désactivé');
    });
  }
}

var _autoPushTimer = null;
function scheduleAutoPush() {
  if (!getGithubAutoPush()) return;
  if (_autoPushTimer) clearTimeout(_autoPushTimer);
  _autoPushTimer = setTimeout(function() {
    var cfg = getGithubConfig();
    if (cfg.pat) pushDbToGithub();
  }, 2000);
}

/* ---- Import db.json & local backups ---- */
const DB_BACKUPS_KEY = 'inry_db_backups';
const MAX_BACKUPS = 5;

function computeDbStats(data) {
  var docs = data.documents || [];
  var total = docs.length;
  var subjects = {}; var types = {}; var years = {};
  docs.forEach(function(d) {
    var s = APP.db.subjects.find(function(s) { return s.id === d.subject; });
    var sn = s ? (localized(s.name) || d.subject) : d.subject;
    subjects[sn] = (subjects[sn] || 0) + 1;
    var t = APP.db.documentTypes.find(function(t) { return t.id === d.type; });
    var tn = t ? (localized(t.name) || d.type) : d.type;
    types[tn] = (types[tn] || 0) + 1;
    if (d.year) years[d.year] = (years[d.year] || 0) + 1;
  });
  var yearRange = Object.keys(years).sort();
  return { total: total, subjects: subjects, types: types, years: yearRange };
}

function getDbBackups() {
  try { return JSON.parse(localStorage.getItem(DB_BACKUPS_KEY)) || []; } catch(e) { return []; }
}

function saveDbBackup(name, data) {
  var json = JSON.stringify(data);
  var sizeBytes = new Blob([json]).size;
  var sizeLabel = sizeBytes < 1024 ? sizeBytes + ' o' : sizeBytes < 1048576 ? (sizeBytes / 1024).toFixed(1) + ' Ko' : (sizeBytes / 1048576).toFixed(1) + ' Mo';
  var stats = computeDbStats(data);
  var backups = getDbBackups();
  backups.unshift({ id: Date.now(), name: name || 'db.json', timestamp: new Date().toISOString(), size: sizeLabel, stats: stats, data: data });
  if (backups.length > MAX_BACKUPS) backups = backups.slice(0, MAX_BACKUPS);
  try { localStorage.setItem(DB_BACKUPS_KEY, JSON.stringify(backups)); } catch(e) { showToast('Stockage local saturé, sauvegarde ignorée.'); }
}

function deleteDbBackup(id) {
  var backups = getDbBackups().filter(function(b) { return b.id !== id; });
  localStorage.setItem(DB_BACKUPS_KEY, JSON.stringify(backups));
}

function renderDbBackupList() {
  var el = document.getElementById('db-backup-list');
  if (!el) return;
  var backups = getDbBackups();
  if (!backups.length) {
    el.innerHTML = '<div style="padding:var(--space-3);font-size:var(--fs-xs);color:var(--ink-soft);text-align:center;">Aucune sauvegarde locale</div>';
    return;
  }
  el.innerHTML = '<div style="font-size:var(--fs-xs);font-weight:600;margin-bottom:var(--space-1);">Sauvegardes locales :</div>' +
    backups.map(function(b) {
      var s = b.stats || {};
      var tooltipParts = [];
      tooltipParts.push('📄 ' + s.total + ' document' + (s.total > 1 ? 's' : ''));
      if (b.size) tooltipParts.push('💾 ' + b.size);
      if (s.years && s.years.length) tooltipParts.push('📅 ' + s.years[0] + (s.years.length > 1 ? '–' + s.years[s.years.length - 1] : ''));
      if (s.subjects) {
        var topSubj = Object.entries(s.subjects).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 5);
        topSubj.forEach(function(kv) { tooltipParts.push('📁 ' + kv[0] + ': ' + kv[1]); });
      }
      if (s.types) {
        Object.entries(s.types).forEach(function(kv) { tooltipParts.push('🏷 ' + kv[0] + ': ' + kv[1]); });
      }
      var tooltipHtml = tooltipParts.length ? tooltipParts.join('<br>') : '';
      return '<div class="db-backup-item" style="display:flex;align-items:center;gap:var(--space-2);padding:var(--space-2);border:1px solid var(--kraft-line);border-radius:var(--radius-sm);margin-bottom:var(--space-1);">' +
        (tooltipHtml ? '<div class="db-backup-tooltip" data-tt="' + escapeHTML(tooltipHtml) + '">' + tooltipHtml + '</div>' : '') +
        '<span style="flex:1;font-size:var(--fs-xs);">' +
          '<strong>' + escapeHTML(b.name || 'db.json') + '</strong>' +
          (b.size ? ' <span style="color:var(--ink-soft);font-size:9px;">(' + escapeHTML(b.size) + ')</span>' : '') +
          '<br><span style="color:var(--ink-soft);font-size:10px;">' + new Date(b.timestamp).toLocaleString() + '</span>' +
        '</span>' +
        '<button class="btn btn-primary btn-sm db-backup-restore-btn" data-backup-id="' + b.id + '">Restaurer</button>' +
        '<button class="btn btn-ghost btn-sm db-backup-del-btn" data-backup-id="' + b.id + '" title="Supprimer">✕</button></div>';
    }).join('');
  el.querySelectorAll('.db-backup-restore-btn').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var backup = getDbBackups().find(function(b) { return b.id === parseInt(btn.dataset.backupId); });
      if (!backup) return;
      if (!confirm('Restaurer la sauvegarde "' + (backup.name || 'db.json') + '" du ' + new Date(backup.timestamp).toLocaleString() + ' ?')) return;
      importDbData(backup.data);
    });
  });
  el.querySelectorAll('.db-backup-del-btn').forEach(function(btn) {
    btn.addEventListener('click', function() {
      deleteDbBackup(parseInt(btn.dataset.backupId));
      renderDbBackupList();
    });
  });
  // Tooltip positioning on hover
  el.querySelectorAll('.db-backup-item').forEach(function(item) {
    var tip = item.querySelector('.db-backup-tooltip');
    if (!tip) return;
    function showTip(e) {
      var rect = item.getBoundingClientRect();
      var tipRect = tip.getBoundingClientRect();
      var tipH = tipRect.height || 120;
      var spaceBelow = window.innerHeight - rect.bottom;
      var spaceAbove = rect.top;
      tip.classList.add('show');
      tip.style.left = Math.min(rect.left, window.innerWidth - 320) + 'px';
      if (spaceBelow >= tipH + 12) {
        tip.style.top = (rect.bottom + 8) + 'px';
        tip.style.bottom = 'auto';
      } else if (spaceAbove >= tipH + 12) {
        tip.style.top = 'auto';
        tip.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
      } else {
        tip.style.top = Math.max(4, rect.top) + 'px';
        tip.style.bottom = 'auto';
      }
    }
    item.addEventListener('mouseenter', showTip);
    item.addEventListener('mousemove', showTip);
    item.addEventListener('mouseleave', function() { tip.classList.remove('show'); });
  });
}

function importDbData(data) {
  try {
    if (!data || !data.meta || !data.documents) {
      showToast('Fichier invalide : structure db.json non reconnue.');
      return;
    }
    localStorage.setItem('inry_custom_db', JSON.stringify(data));
    localStorage.removeItem('inry_local_docs');
    localStorage.removeItem('inry_deleted_ids');
    showToast('Base importée ! Rechargement…');
    setTimeout(function() { location.reload(); }, 800);
  } catch(err) {
    showToast('Erreur: ' + err.message);
  }
}

/* ---- Auto-backup planifié ---- */

var autoBackupTimer = null;
var AUTO_BACKUP_KEY = 'inry_auto_backup';
var AUTO_BACKUP_LAST_KEY = 'inry_auto_backup_last';
var AUTO_BACKUP_CHECK_INTERVAL = 30000; // check every 30s

function getAutoBackupConfig() {
  try {
    var raw = localStorage.getItem(AUTO_BACKUP_KEY);
    if (!raw) return { mode: 'off' };
    return JSON.parse(raw);
  } catch(e) { return { mode: 'off' }; }
}

function setAutoBackupConfig(cfg) {
  try { localStorage.setItem(AUTO_BACKUP_KEY, JSON.stringify(cfg)); } catch(e) {}
}

function stopAutoBackup() {
  if (autoBackupTimer) { clearInterval(autoBackupTimer); autoBackupTimer = null; }
}

function getDbDataForBackup() {
  var custom = localStorage.getItem('inry_custom_db');
  if (custom) { try { return JSON.parse(custom); } catch(e) {} }
  var local = localStorage.getItem('inry_local_docs');
  var deleted = localStorage.getItem('inry_deleted_ids');
  return {
    meta: APP.db ? APP.db.meta : { version: 1 },
    documents: local ? JSON.parse(local) : (APP.db ? APP.db.documents : []),
    subjects: APP.db ? APP.db.subjects : [],
    documentTypes: APP.db ? APP.db.documentTypes : [],
    studyLevels: APP.db ? APP.db.studyLevels : [],
    removedIds: deleted ? JSON.parse(deleted) : []
  };
}

function shouldRunBackup(cfg) {
  var now = Date.now();
  var last = 0;
  try { last = parseInt(localStorage.getItem(AUTO_BACKUP_LAST_KEY)) || 0; } catch(e) {}
  if (cfg.mode === 'interval') {
    var ms = parseInt(cfg.value) * (cfg.unit === 'minutes' ? 60000 : cfg.unit === 'hours' ? 3600000 : 86400000);
    if (isNaN(ms) || ms <= 0) return false;
    return (now - last) >= ms;
  }
  if (cfg.mode === 'fixed') {
    var d = new Date();
    var target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), parseInt(cfg.hour) || 0, parseInt(cfg.minute) || 0);
    // If target already passed today, schedule for next day
    if (target <= new Date(last)) return false;
    return now >= target.getTime();
  }
  return false;
}

function performAutoBackup() {
  var cfg = getAutoBackupConfig();
  if (cfg.mode === 'off') return;
  if (!shouldRunBackup(cfg)) return;
  var now = Date.now();
  try { localStorage.setItem(AUTO_BACKUP_LAST_KEY, String(now)); } catch(e) {}
  var data = getDbDataForBackup();
  if (!data || !data.documents) return;
  saveDbBackup('auto-' + new Date().toISOString().slice(0,10), data);
}

function startAutoBackup() {
  stopAutoBackup();
  var cfg = getAutoBackupConfig();
  if (cfg.mode === 'off') return;
  performAutoBackup();
  autoBackupTimer = setInterval(performAutoBackup, AUTO_BACKUP_CHECK_INTERVAL);
}

function wireAutoBackupUI() {
  var cfg = getAutoBackupConfig();
  var modeRadios = document.querySelectorAll('input[name="auto-backup-mode"]');
  var intervalGroup = document.getElementById('auto-backup-interval-group');
  var fixedGroup = document.getElementById('auto-backup-fixed-group');

  if (!modeRadios.length) return;
  modeRadios.forEach(function(r) { r.checked = r.value === cfg.mode; });
  toggleAutoBackupGroups(cfg.mode);

  modeRadios.forEach(function(r) {
    r.addEventListener('change', function() {
      toggleAutoBackupGroups(r.value);
    });
  });

  document.getElementById('auto-backup-interval-val').value = cfg.value || 1;
  document.getElementById('auto-backup-interval-unit').value = cfg.unit || 'hours';
  var h = ('0' + (cfg.hour || 8)).slice(-2);
  var m = ('0' + (cfg.minute || 0)).slice(-2);
  document.getElementById('auto-backup-fixed-hour').value = h + ':' + m;

  document.getElementById('auto-backup-save').addEventListener('click', function() {
    var mode = document.querySelector('input[name="auto-backup-mode"]:checked');
    if (!mode) return;
    var newCfg = { mode: mode.value };
    if (mode.value === 'interval') {
      newCfg.value = parseInt(document.getElementById('auto-backup-interval-val').value) || 1;
      newCfg.unit = document.getElementById('auto-backup-interval-unit').value;
    } else if (mode.value === 'fixed') {
      var timeParts = document.getElementById('auto-backup-fixed-hour').value.split(':');
      newCfg.hour = parseInt(timeParts[0]) || 0;
      newCfg.minute = parseInt(timeParts[1]) || 0;
    }
    setAutoBackupConfig(newCfg);
    startAutoBackup();
    showToast(mode.value === 'off' ? 'Sauvegarde automatique désactivée' : 'Sauvegarde automatique activée');
  });
}

function toggleAutoBackupGroups(mode) {
  var intervalGroup = document.getElementById('auto-backup-interval-group');
  var fixedGroup = document.getElementById('auto-backup-fixed-group');
  if (intervalGroup) intervalGroup.style.display = mode === 'interval' ? 'flex' : 'none';
  if (fixedGroup) fixedGroup.style.display = mode === 'fixed' ? 'flex' : 'none';
}

function wireImportBackupUI() {
  document.getElementById('import-db-btn').addEventListener('click', function() {
    var fileInput = document.getElementById('import-db-file-input');
    var file = fileInput.files[0];
    if (!file) { showToast('Sélectionne un fichier db.json d\'abord.'); return; }
    var reader = new FileReader();
    reader.onload = function(e) {
      try {
        var data = JSON.parse(e.target.result);
        importDbData(data);
      } catch(err) {
        showToast('Erreur de lecture du fichier: ' + err.message);
      }
    };
    reader.readAsText(file);
  });

  document.getElementById('reset-db-btn').addEventListener('click', function() {
    if (!confirm('Réinitialiser la base aux données d\'origine ? Toute modification locale sera perdue.')) return;
    localStorage.removeItem('inry_custom_db');
    localStorage.removeItem('inry_local_docs');
    localStorage.removeItem('inry_deleted_ids');
    showToast('Base réinitialisée. Rechargement…');
    setTimeout(function() { location.reload(); }, 800);
  });

  renderDbBackupList();
}

/* ---- Import manifest helpers (dzexams format) ---- */

function guessLevel(raw) {
  const map = { '1am': 'm1','2am': 'm2','3am': 'm3','4am': 'm4',
    '1as': 's1','2as': 's2','3as': 's3',
    'ap1': 'p1','ap2': 'p2','ap3': 'p3','ap4': 'p4','ap5': 'p5' };
  return map[raw] || raw;
}
function guessSubject(raw, db) {
  const sub = (db.subjects || []).find(s => raw.includes(s.id) || raw.includes(localized(s.name).toLowerCase()));
  return sub ? sub.id : raw;
}
function guessType(raw, db) {
  const map = { devoir: 'devoir', composition: 'devoir', examen: 'examen', fiche: 'fiche', cours: 'cours', serie: 'serie', exercice: 'exercice', sujet: 'bac-bem', bac: 'bac-bem', bem: 'bac-bem', corrige: 'corrige', correction: 'corrige' };
  if (raw && typeof raw === 'string') {
    const lc = raw.toLowerCase();
    for (const [k, v] of Object.entries(map)) {
      if (lc.includes(k)) return v;
    }
  }
  return raw || 'devoir';
}
function guessStream(raw, db) {
  const map = { science: 'sci', maths: 'math', technique: 'tech', lettre: 'lettres', gestion: 'eco', economie: 'eco', langues: 'langues', philo: 'philo' };
  if (raw && typeof raw === 'string') {
    const lc = raw.toLowerCase();
    for (const [k, v] of Object.entries(map)) {
      if (lc.includes(k)) return v;
    }
  }
  return raw || null;
}
function guessTrimestre(raw) {
  const map = { '1': 't1', '2': 't2', '3': 't3', '01': 't1', '02': 't2', '03': 't3', premier: 't1', deuxieme: 't2', troisieme: 't3', '1er': 't1', '2eme': 't2', '3eme': 't3' };
  if (raw && typeof raw === 'string') {
    const lc = raw.toLowerCase().trim();
    if (map[lc]) return map[lc];
    if (lc.includes('1')) return 't1';
    if (lc.includes('2')) return 't2';
    if (lc.includes('3')) return 't3';
  }
  return raw || null;
}
function extractDriveId(url) {
  if (!url) return '';
  const m = url.match(/[?&]id=([^&]+)/) || url.match(/\/d\/([^/?#&]+)/) || url.match(/\/file\/d\/([^/?#&]+)/);
  return m ? m[1] : '';
}
function toDrivePreview(id) {
  return id ? 'https://drive.google.com/file/d/' + id + '/preview' : '';
}
function toDriveDownload(id) {
  return id ? 'https://drive.google.com/uc?export=download&id=' + id : '';
}
function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function stripEmoji(str) {
  return str.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}\u{2702}\u{2795}\u{2796}\u{274C}\u{274E}\u{2757}\u{203C}\u{2049}\u{2139}\u{24C2}\u{2934}\u{2935}\u{2B05}\u{2B06}\u{2B07}\u{2B1B}\u{2B1C}\u{2B50}\u{2B55}\u{3030}\u{303D}\u{3297}\u{3299}]/gu, '').trim();
}

async function translateFromAr(text, targetLang) {
  if (!text.trim()) return '';
  const cleaned = stripEmoji(text);
  try {
    const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(cleaned.slice(0, 500)) + '&langpair=ar|' + targetLang;
    const res = await fetch(url);
    const data = await res.json();
    return data.responseData?.translatedText || cleaned;
  } catch { return cleaned; }
}

function detectProviderFromUrl(url) {
  if (!url) return null;
  if (url.includes('mega.nz')) return 'mega';
  if (url.includes('drive.google.com')) return 'google';
  if (url.includes('dropbox.com')) return 'dropbox';
  if (url.includes('sharepoint.com') || url.includes('onedrive.live.com')) return 'onedrive';
  return null;
}

function migrateHostFromUrl() {
  const pending = getPendingDocs();
  const localDocs = getLocalDocs();
  let updated = 0;

  pending.forEach(d => {
    const provider = detectProviderFromUrl(d.previewUrl) || detectProviderFromUrl(d.downloadUrl);
    if (provider && d.host !== provider) { d.host = provider; updated++; }
  });
  savePendingDocs(pending);

  localDocs.forEach(d => {
    const provider = detectProviderFromUrl(d.previewUrl) || detectProviderFromUrl(d.downloadUrl);
    if (provider && d.host !== provider) { d.host = provider; updated++; }
  });
  saveLocalDocs(localDocs);

  try {
    var custom = localStorage.getItem('inry_custom_db');
    if (custom) {
      var data = JSON.parse(custom);
      if (data.documents) {
        data.documents.forEach(d => {
          const provider = detectProviderFromUrl(d.previewUrl) || detectProviderFromUrl(d.downloadUrl);
          if (provider && d.host !== provider) { d.host = provider; updated++; }
        });
        localStorage.setItem('inry_custom_db', JSON.stringify(data));
      }
    }
  } catch(e) {}

  applyLocalDocOverrides();
  renderAdminDocTable();
  showToast(updated + ' document(s) mis à jour (host → provider)');
}

async function batchAddAll(parsedDocs, rawDocs) {
  let idCounter = Math.max(0, ...APP.db.documents.map(d => parseInt((d.id||'').replace('doc-',''),10)).filter(n=>!isNaN(n)), ...getPendingDocs().map(d => parseInt((d.id||'').replace('doc-',''),10)).filter(n=>!isNaN(n)));
  const pending = getPendingDocs();
  let count = 0;
  for (let i = 0; i < parsedDocs.length; i++) {
    const d = parsedDocs[i];
    const [frTitle, enTitle] = await Promise.all([
      d.title.fr || translateFromAr(d.title.ar, 'fr'),
      d.title.en || translateFromAr(d.title.ar, 'en')
    ]);
    idCounter++;
    const doc = {
      id: 'doc-' + String(idCounter).padStart(4, '0'),
      title: { fr: frTitle, ar: d.title.ar, en: enTitle },
      level: d.level, stream: d.stream || null, subject: d.subject,
      type: d.type, year: d.year, trimestre: d.trimestre || null,
      wilaya: d.wilaya, description: { fr: frTitle, ar: d.title.ar, en: enTitle },
      fileType: 'pdf', pages: d.pages, size: d.size,
      previewUrl: d.previewUrl, downloadUrl: d.downloadUrl, host: d.host,
      source: d.source || '', urlSource: d.urlSource || '', urlPdf: d.urlPdf || '',
      downloads: 0, rating: 0, tags: []
    };
    pending.push(doc);
    count++;
  }
  savePendingDocs(pending);
  renderAdminDocTable();
  showToast(count + ' document(s) importé(s) — en attente de validation dans la liste 📋');
}

function openAdminPdfPreview(url) {
  const overlay = document.createElement('div');
  overlay.className = 'pdf-preview-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center;';
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  const box = document.createElement('div');
  box.style.cssText = 'position:relative;width:90vw;height:90vh;background:#fff;border-radius:8px;overflow:hidden;display:flex;flex-direction:column;';

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:#f5f5f5;border-bottom:1px solid #ddd;';
  const title = document.createElement('span');
  title.textContent = '📄 Aperçu PDF';
  title.style.cssText = 'font-weight:600;';
  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✕';
  closeBtn.style.cssText = 'background:none;border:none;font-size:18px;cursor:pointer;padding:0 4px;';
  closeBtn.addEventListener('click', close);
  header.appendChild(title);
  header.appendChild(closeBtn);

  const iframe = document.createElement('iframe');
  iframe.src = url;
  iframe.style.cssText = 'flex:1;border:none;width:100%;';
  iframe.allow = 'fullscreen';

  box.appendChild(header);
  box.appendChild(iframe);
  overlay.appendChild(box);
  document.body.appendChild(overlay);

  function close() {
    overlay.remove();
    document.removeEventListener('keydown', keyHandler);
  }
  function keyHandler(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', keyHandler);
}

/* ============================================================
   EXPORT MANIFEST — download or copy to clipboard
   ============================================================ */
function getManifestDocuments() {
  return getLocalDocs().map(d => { const c = Object.assign({}, d); if (c.title && typeof c.title === 'object') c.title = c.title.fr || c.title.ar || c.title.en || ''; if (c.description && typeof c.description === 'object') c.description = c.description.fr || c.description.ar || c.description.en || ''; return c; });
}
function generateManifestJSON() { return { meta: { project: 'inry-biblio', generatedAt: new Date().toISOString(), docCount: getManifestDocuments().length }, documents: getManifestDocuments() }; }
function downloadManifestJSON() { const m = generateManifestJSON(); const b = new Blob([JSON.stringify(m, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'manifest-inry-' + Date.now() + '.json'; a.click(); showToast('Manifest téléchargé.'); }
function copyManifestToClipboard() { navigator.clipboard.writeText(JSON.stringify(generateManifestJSON(), null, 2)).then(() => { showToast('Manifest copié.'); }).catch(() => { showToast('Erreur copie.'); }); }
function wireExportManifest() { const e = document.getElementById('export-manifest-btn'); const c = document.getElementById('copy-manifest-btn'); if (e) e.addEventListener('click', downloadManifestJSON); if (c) c.addEventListener('click', copyManifestToClipboard); }
