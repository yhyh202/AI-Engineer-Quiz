/* Keepstack single-page client. Vanilla JS, no build step. */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const state = { token: localStorage.getItem("keepstack_token"), user: null,
  q: "", media: "", collection: "", includeTags: [], excludeTags: [],
  sort: "newest", page: 1, total: 0, ready: false, exporting: false };

// ---------- API helper ----------
async function api(path, opts = {}) {
  const headers = opts.headers || {};
  if (state.token) headers["Authorization"] = "Bearer " + state.token;
  if (opts.json) {
    opts.method ??= "POST";
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, { ...opts, headers });
  if (!res.ok) {
    if (res.status === 401) logout();
    const error = new Error(await res.text() || res.statusText);
    error.status = res.status;
    throw error;
  }
  return res.headers.get("content-type")?.includes("json") ? res.json() : res;
}

function toast(msg, kind = "ok") {
  const t = $("#toast"); t.textContent = msg; t.className = "toast " + kind;
  setTimeout(() => t.classList.add("hidden"), 2600);
}
const fmtBytes = (b) => { if (!b) return "0 B"; const u = ["B","KB","MB","GB","TB"]; const i = Math.floor(Math.log(b)/Math.log(1024)); return (b/Math.pow(1024,i)).toFixed(i?1:0)+" "+u[i]; };
const esc = (s) => (s ?? "").toString().replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

// ---------- auth ----------
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const r = await api("/api/auth/login", { json: { username: $("#login-user").value, password: $("#login-pass").value } });
    state.token = r.token; localStorage.setItem("keepstack_token", r.token);
    state.user = r.user; enterApp();
  } catch { $("#login-error").textContent = "Invalid credentials"; $("#login-error").classList.remove("hidden"); }
});
$("#btn-logout").addEventListener("click", logout);
function logout() { localStorage.removeItem("keepstack_token"); state.token = null; state.user = null;
  $("#app").classList.add("hidden"); $("#login").classList.remove("hidden"); }

function refreshLibrary() { optionsLoaded = false; loadLibrary(); }

function enterApp() {
  $("#login").classList.add("hidden"); $("#app").classList.remove("hidden");
  $("#user-label").textContent = `${state.user.username} (${state.user.role})`;
  const isAdmin = state.user.role === "admin";
  $$(".admin-only").forEach(el => el.classList.toggle("hidden", !isAdmin));
  refreshLibrary();
}

// ---------- navigation ----------
$$(".nav-item").forEach(btn => btn.addEventListener("click", () => {
  $$(".nav-item").forEach(b => b.classList.remove("active")); btn.classList.add("active");
  const view = btn.dataset.view;
  $$(".view").forEach(v => v.classList.add("hidden"));
  $("#view-" + (view === "library" ? "library" : view)).classList.remove("hidden");
  $("#facets").classList.toggle("hidden", view !== "library");
  if (view === "library") loadLibrary();
  if (view === "collections") loadCollections();
  if (view === "dashboard") loadDashboard();
  if (view === "users") loadUsers();
  if (view === "audit") loadAudit();
}));

// ---------- library / search ----------
const pageSize = 20;
let searchTimer, libraryRequest;
let optionsLoaded = false;

function searchParams(paginate) {
  const params = new URLSearchParams({ q: state.q, sort: state.sort });
  if (state.collection) params.set("collection_id", state.collection);
  if (state.media) params.set("media_type", state.media);
  state.includeTags.forEach(tag => params.append("include_tags", tag));
  state.excludeTags.forEach(tag => params.append("exclude_tags", tag));
  if (paginate) {
    params.set("limit", pageSize);
    params.set("offset", (state.page - 1) * pageSize);
  }
  return params;
}

function renderFilters() {
  const chips = $("#active-filters");
  chips.replaceChildren();
  function chip(key, label, value) {
    const button = document.createElement("button");
    button.className = "chip " + key;
    button.textContent = label;
    button.setAttribute("aria-label", "Remove " + label);
    button.onclick = () => {
      if (Array.isArray(state[key])) state[key] = state[key].filter(tag => tag !== value);
      else state[key] = "";
      filtersChanged();
    };
    chips.append(button);
  }
  $("#search").value = state.q;
  $("#collection").value = state.collection;
  $("#media").value = state.media;
  if (state.q.trim()) chip("q", "Search: " + state.q.trim());
  if (state.collection) chip("collection", "Collection: " + ($("#collection").selectedOptions[0]?.text || state.collection));
  if (state.media) chip("media", "Type: " + state.media);
  for (const key of ["includeTags", "excludeTags"]) {
    for (const tag of state[key]) chip(key, (key === "includeTags" ? "Include: " : "Exclude: ") + tag, tag);
    for (const opt of $("#" + key).options) opt.disabled = state[key].includes(opt.value);
  }
  $("#clear-filters").disabled = !chips.childElementCount && !state.q;
}

function filtersChanged(delay = 0) {
  state.page = 1;
  renderFilters();
  if ($("#view-library").classList.contains("hidden")) {
    $('.nav-item[data-view="library"]').click();
    return;
  }
  loadLibrary(delay);
}

$("#search").oninput = e => { state.q = e.target.value; filtersChanged(250); };
for (const key of ["sort", "collection", "media"]) {
  $("#" + key).onchange = e => { state[key] = e.target.value; filtersChanged(); };
}
for (const key of ["includeTags", "excludeTags"]) {
  $("#" + key).onchange = e => {
    if (!e.target.value) return;
    state[key].push(e.target.value);
    e.target.value = "";
    filtersChanged();
  };
}
$("#clear-filters").onclick = () => {
  Object.assign(state, { q: "", collection: "", media: "", includeTags: [], excludeTags: [] });
  filtersChanged();
};
$("#previous").onclick = () => { state.page--; loadLibrary(); };
$("#next").onclick = () => { state.page++; loadLibrary(); };
$("#retry").onclick = () => loadLibrary();

function updateExport() {
  $("#export-csv").disabled = !state.ready || state.exporting;
  $("#export-csv").textContent = state.exporting ? "Exporting?" : "Export CSV";
  $("#export-csv").title = "Download all " + state.total + " matching assets";
}

$("#export-csv").onclick = async () => {
  state.exporting = true;
  updateExport();
  try {
    const response = await api("/api/assets/export.csv?" + searchParams(false));
    if (!response.headers.get("content-type")?.startsWith("text/csv")) throw new Error("Invalid CSV");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = "assets.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (error) {
    if (error.status === 404) {
      toast("CSV export unavailable (404). Restart the Keepstack server and reload this page.", "err");
    } else if (error.status === 401) {
      toast("Session expired. Sign in again to export.", "err");
    } else {
      const status = error.status ? " (HTTP " + error.status + ")" : "";
      toast("CSV download failed" + status + ". Please try again.", "err");
    }
  } finally {
    state.exporting = false;
    updateExport();
  }
};

function loadLibrary(delay = 0) {
  clearTimeout(searchTimer);
  libraryRequest?.abort();
  libraryRequest = new AbortController();
  state.ready = false;
  updateExport();
  $("#retry").classList.add("hidden");
  $(".pager").classList.add("hidden");
  $("#result-title").textContent = "Library";
  $("#library-status").textContent = "Loading assets?";
  $("#grid").replaceChildren();
  const { signal } = libraryRequest;
  searchTimer = setTimeout(() => fetchLibrary(signal), delay);
}

function setOptions(id, entries) {
  const select = $("#" + id);
  select.replaceChildren(select.options[0], ...entries.map(([value, label]) => new Option(label, value)));
}

async function fetchLibrary(signal) {
  try {
    const [data, collections, tags] = await Promise.all([
      api("/api/assets?" + searchParams(true), { signal }),
      !optionsLoaded && api("/api/collections", { signal }),
      !optionsLoaded && api("/api/tags", { signal }),
    ]);
    if (signal.aborted) return;
    if (collections) {
      setOptions("collection", collections.collections.map(c => [c.id, c.name]));
      const entries = tags.tags.map(t => [t.name, t.name]);
      setOptions("includeTags", entries);
      setOptions("excludeTags", entries);
      optionsLoaded = true;
    }
    state.total = data.total;
    const pages = Math.max(1, Math.ceil(data.total / pageSize));
    if (state.page > pages) {
      state.page = pages;
      return loadLibrary();
    }
    setOptions("media", data.facets.media_types.map(m => [m.value, m.value]));
    renderFilters();
    $("#result-title").textContent = "Library (" + data.total + ")";
    $("#library-status").textContent = data.total ? "" : $("#active-filters").childElementCount
      ? "No matching assets. Try removing a filter." : "No assets yet. Upload an asset to get started.";
    renderGrid(data.items);
    $("#page-info").textContent = "Page " + state.page + " of " + pages;
    $("#previous").disabled = state.page === 1;
    $("#next").disabled = state.page >= pages;
    $(".pager").classList.toggle("hidden", !data.total);
    state.ready = true;
    updateExport();
  } catch {
    if (signal.aborted) return;
    $("#library-status").textContent = "Could not load the library.";
    $("#retry").classList.remove("hidden");
  }
}

function renderGrid(items) {
  $("#grid").innerHTML = items.map(a => `
    <div class="card" data-uuid="${a.uuid}">
      <img class="thumb" loading="lazy" src="/api/assets/${a.uuid}/thumb" alt="${esc(a.alt_text || a.title)}">
      <div class="meta">
        <span class="title" title="${esc(a.title)}">${esc(a.title)}</span>
        <span class="sub"><span class="badge">${a.media_type}</span><span>${fmtBytes(a.size)}</span></span>
      </div>
    </div>`).join("");
  $$("#grid .card").forEach(c => c.addEventListener("click", () => openAsset(c.dataset.uuid)));
}

// ---------- asset detail drawer ----------
const drawer = $("#drawer");
$("#drawer-close").addEventListener("click", closeDrawer);
$(".drawer-backdrop").addEventListener("click", closeDrawer);
function closeDrawer() { drawer.classList.add("hidden"); document.body.classList.remove("modal-open"); }

async function openAsset(uuid) {
  drawer.classList.remove("hidden");
  document.body.classList.add("modal-open");
  $("#drawer-body").innerHTML = '<p class="muted">Loading...</p>';
  const [d, meta, sim] = await Promise.all([
    api("/api/assets/" + uuid),
    api("/api/assets/" + uuid + "/metadata"),
    api("/api/assets/" + uuid + "/similar"),
  ]);
  const a = d.asset;
  const canEdit = ["admin","editor","contributor"].includes(state.user.role);
  const preview = a.media_type === "image"
    ? `<img class="detail-preview" src="/api/assets/${uuid}/preview" alt="${esc(a.alt_text||a.title)}">`
    : `<img class="detail-preview" src="/api/assets/${uuid}/thumb" alt="${esc(a.title)}">`;
  const dc = a.dublin_core || {};
  $("#drawer-body").innerHTML = `
    ${preview}
    <h2 class="detail-title">${esc(a.title)}</h2>
    <p class="muted">${a.media_type} &middot; ${a.ext?.toUpperCase()} &middot; ${fmtBytes(a.size)} ${a.width?`&middot; ${a.width}&times;${a.height}`:""}</p>
    <div class="btn-row">
      <a class="btn" href="/api/assets/${uuid}/file" download>Download</a>
      ${canEdit?`<button class="btn" id="d-share">Create share link</button>`:""}
      ${["admin","editor"].includes(state.user.role)?`<button class="btn btn-danger" id="d-delete">Delete</button>`:""}
    </div>

    ${canEdit ? `<div class="detail-section"><h4>Edit metadata</h4>
      <div class="edit-grid">
        <label>Title<input id="e-title" value="${esc(a.title)}"></label>
        <label>Description<textarea id="e-description" rows="2">${esc(a.description)}</textarea></label>
        <label>Alt text (accessibility)<input id="e-alt_text" value="${esc(a.alt_text)}"></label>
        <label>Creator<input id="e-dc_creator" value="${esc(a.dc_creator)}"></label>
        <label>Rights / license<input id="e-rights_statement" value="${esc(a.rights_statement)}"></label>
        <label>Retention until<input id="e-retention_until" type="date" value="${esc((a.retention_until||'').slice(0,10))}"></label>
      </div>
      <div class="btn-row"><button class="btn btn-primary" id="d-save">Save changes</button></div></div>` : ""}

    <div class="detail-section"><h4>Tags</h4>
      <div class="tag-row" id="tag-row">
        ${d.tags.map(t => `<span class="tag ${t.source==='ai'?'ai':''}">${esc(t.name)}${canEdit?`<span class="rm" data-tag="${esc(t.name)}">&times;</span>`:""}</span>`).join("")}
        ${canEdit?`<input class="tag-add" id="tag-add" placeholder="+ add tag">`:""}
      </div></div>

    ${sim.items.length?`<div class="detail-section"><h4>Similar assets</h4>
      <div class="similar-strip">${sim.items.slice(0,8).map(s=>`<img src="/api/assets/${s.uuid}/thumb" data-uuid="${s.uuid}" title="${esc(s.title)}">`).join("")}</div></div>`:""}

    <div class="detail-section"><h4>Dublin Core</h4>
      ${Object.entries(dc).filter(([,v])=>v).map(([k,v])=>`<div class="field-row"><span class="k">${k}</span><span class="v">${esc(v)}</span></div>`).join("")}
      <div class="btn-row"><a class="btn btn-ghost" href="/oai?verb=GetRecord&metadataPrefix=oai_dc&identifier=oai::${a.uuid}" target="_blank">View OAI-PMH XML</a></div>
    </div>

    ${Object.keys(meta.exif||{}).length||Object.keys(meta.iptc||{}).length?`<div class="detail-section"><h4>Embedded metadata (EXIF / IPTC)</h4>
      <div class="kv-scroll">${[...Object.entries(meta.iptc||{}),...Object.entries(meta.exif||{})].slice(0,40).map(([k,v])=>`<div class="field-row"><span class="k">${esc(k)}</span><span class="v">${esc(typeof v==='object'?JSON.stringify(v):v)}</span></div>`).join("")}</div></div>`:""}

    ${d.versions.length?`<div class="detail-section"><h4>Versions</h4>${d.versions.map(v=>`<div class="field-row"><span class="k">v${v.version_no}</span><span class="v">${esc(v.note||'')} &middot; ${fmtBytes(v.size)} &middot; ${(v.created_at||'').slice(0,10)}</span></div>`).join("")}</div>`:""}
  `;

  // wire detail actions
  $$("#drawer-body .similar-strip img").forEach(img => img.addEventListener("click", () => openAsset(img.dataset.uuid)));
  if (canEdit) {
    $("#d-save")?.addEventListener("click", async () => {
      const body = {};
      ["title","description","alt_text","dc_creator","rights_statement","retention_until"].forEach(f => { const el = $("#e-"+f); if (el) body[f] = el.value; });
      await api("/api/assets/"+uuid, { method: "PATCH", json: body });
      toast("Saved"); openAsset(uuid); loadLibrary();
    });
    $("#tag-add")?.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" && e.target.value.trim()) {
        await api("/api/assets/"+uuid+"/tags", { json: { name: e.target.value.trim() } });
        openAsset(uuid); refreshLibrary();
      }
    });
    $$("#tag-row .rm").forEach(rm => rm.addEventListener("click", async () => {
      await api("/api/assets/"+uuid+"/tags?" + new URLSearchParams({ name: rm.dataset.tag }), { method: "DELETE" });
      openAsset(uuid); refreshLibrary();
    }));
    $("#d-share")?.addEventListener("click", async () => {
      const r = await api("/api/shares", { json: { target_type: "asset", target_id: a.id, permission: "download" } });
      await navigator.clipboard?.writeText(r.url).catch(()=>{});
      toast("Share link copied: " + r.url);
    });
  }
  $("#d-delete")?.addEventListener("click", async () => {
    if (!confirm("Delete this asset?")) return;
    await api("/api/assets/"+uuid, { method: "DELETE" });
    toast("Deleted"); closeDrawer(); loadLibrary();
  });
}

// ---------- upload ----------
const uploadModal = $("#upload-modal");
$("#btn-upload").addEventListener("click", () => { uploadModal.classList.remove("hidden"); document.body.classList.add("modal-open"); });
$("#upload-cancel").addEventListener("click", () => { uploadModal.classList.add("hidden"); document.body.classList.remove("modal-open"); refreshLibrary(); });
$(".modal-backdrop").addEventListener("click", () => { uploadModal.classList.add("hidden"); document.body.classList.remove("modal-open"); });
const dz = $("#dropzone"), fileInput = $("#file-input");
dz.addEventListener("click", () => fileInput.click());
dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("drag"); });
dz.addEventListener("dragleave", () => dz.classList.remove("drag"));
dz.addEventListener("drop", e => { e.preventDefault(); dz.classList.remove("drag"); uploadFiles(e.dataTransfer.files); });
fileInput.addEventListener("change", () => uploadFiles(fileInput.files));

async function uploadFiles(files) {
  const list = $("#upload-list");
  for (const file of files) {
    const row = document.createElement("div");
    row.className = "upload-item"; row.innerHTML = `<span>${esc(file.name)}</span><span>uploading...</span>`;
    list.prepend(row);
    const fd = new FormData(); fd.append("files", file); fd.append("run_ai", $("#ai-toggle").checked);
    try {
      const r = await api("/api/assets", { method: "POST", body: fd });
      const created = r.created[0];
      row.classList.add(created.duplicate ? "dup" : "ok");
      row.lastChild.textContent = created.duplicate ? "duplicate (deduped)" : "done";
    } catch (err) { row.classList.add("err"); row.lastChild.textContent = "failed"; }
  }
}

// ---------- collections ----------
async function loadCollections() {
  const data = await api("/api/collections");
  $("#collection-list").innerHTML = data.collections.map(c =>
    `<div class="collection-card" data-id="${c.id}"><span class="n">${esc(c.name)}</span><span class="muted">${c.asset_count} assets</span><span class="muted">${esc(c.description||"")}</span></div>`).join("")
    || '<p class="muted">No collections yet.</p>';
  $$("#collection-list .collection-card").forEach(card => card.addEventListener("click", () => {
    state.collection = card.dataset.id;
    state.page = 1;
    $('.nav-item[data-view="library"]').click();
  }));
}
$("#btn-new-collection").addEventListener("click", async () => {
  const name = prompt("Collection name"); if (!name) return;
  await api("/api/collections", { json: { name } }); optionsLoaded = false; loadCollections();
});

// ---------- dashboard ----------
async function loadDashboard() {
  const s = await api("/api/stats");
  const cards = [
    ["Total assets", s.total_assets], ["Storage used", fmtBytes(s.total_bytes)],
    ["Saved by dedup", fmtBytes(s.dedup_saved_bytes)], ["Tags", s.tags], ["Collections", s.collections],
    ...Object.entries(s.by_type).map(([k,v]) => [k.charAt(0).toUpperCase()+k.slice(1), v]),
  ];
  $("#stat-cards").innerHTML = cards.map(([l,n]) => `<div class="stat-card"><div class="n">${n}</div><div class="l">${l}</div></div>`).join("");
}
$("#btn-fixity").addEventListener("click", async () => {
  $("#fixity-result").textContent = "Checking...";
  const r = await api("/api/admin/fixity", { method: "POST" });
  $("#fixity-result").textContent = r.ok ? `All ${r.checked} blobs verified. Integrity intact.` : `${r.failures.length} of ${r.checked} failed fixity.`;
});

// ---------- users ----------
async function loadUsers() {
  const data = await api("/api/users");
  $("#user-rows").innerHTML = data.users.map(u =>
    `<tr><td>${esc(u.username)}</td><td>${esc(u.email||"")}</td><td>${u.role}</td><td>${u.is_active?"Yes":"No"}</td><td>${(u.last_login||"").slice(0,16).replace("T"," ")}</td></tr>`).join("");
}
$("#btn-new-user").addEventListener("click", async () => {
  const username = prompt("Username"); if (!username) return;
  const password = prompt("Temporary password"); if (!password) return;
  const role = prompt("Role (admin/editor/contributor/viewer)", "contributor") || "viewer";
  await api("/api/users", { json: { username, password, role } }); loadUsers();
});

// ---------- audit ----------
async function loadAudit() {
  const data = await api("/api/audit");
  $("#audit-rows").innerHTML = data.entries.map(e =>
    `<tr><td>${(e.ts||"").slice(0,19).replace("T"," ")}</td><td>${esc(e.username||"-")}</td><td>${esc(e.action)}</td>
     <td>${esc(e.target_type||"")} ${esc((e.target_id||"").slice(0,8))}</td><td>${esc(e.detail||"")}</td><td>${esc(e.ip||"")}</td></tr>`).join("");
}

// ---------- boot ----------
(async function boot() {
  if (state.token) {
    try { state.user = await api("/api/auth/me"); enterApp(); return; } catch {}
  }
  $("#login").classList.remove("hidden");
})();
