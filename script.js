(() => {
  "use strict";

  const PASSCODE = ["23", "38", "34", "64", "20"].join("");
  const DB_NAME = "curtain_rebuild_v1";
  const DB_VERSION = 1;
  const STORES = ["photoFolders", "photos", "contactFolders", "contacts", "noteFolders", "notes"];
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const uid = p => `${p}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const now = () => new Date().toISOString();
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const date = iso => iso ? new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "Never";

  let db;
  const state = {
    view: "photos",
    photoFolderId: "",
    viewerFolderId: "",
    viewerIndex: 0,
    data: Object.fromEntries(STORES.map(s => [s, []])),
    search: { contacts: "", notes: "" },
    storage: { usage: 0, quota: 0 }
  };

  const els = {};
  document.addEventListener("DOMContentLoaded", init);

  async function init() {
    Object.assign(els, {
      lockScreen: $("#lockScreen"), lockForm: $("#lockForm"), passInput: $("#passInput"), lockError: $("#lockError"),
      app: $("#app"), lockBtn: $("#lockBtn"), title: $("#viewTitle"), sub: $("#viewSub"),
      photos: $("#photosView"), contacts: $("#contactsView"), notes: $("#notesView"), settings: $("#settingsView"),
      modal: $("#modalLayer"), viewer: $("#viewer"), toasts: $("#toasts")
    });
    wireBaseEvents();
    clearOldBrowserAppState();
    installManifest();
    showLock();
    try {
      db = await openDb();
      await refreshAll();
    } catch (err) {
      console.warn(err);
      toast("Storage failed to initialize.");
    }
  }

  function clearOldBrowserAppState() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.getRegistrations()
        .then(regs => regs.forEach(reg => reg.unregister()))
        .catch(() => {});
    }
    if ("caches" in window) {
      caches.keys()
        .then(keys => keys.filter(key => /curtain|cloak|vault|photo/i.test(key)).forEach(key => caches.delete(key)))
        .catch(() => {});
    }
  }

  function wireBaseEvents() {
    els.lockForm.addEventListener("submit", e => {
      e.preventDefault();
      if (els.passInput.value.trim() !== PASSCODE) return deny();
      unlock();
    });
    els.passInput.addEventListener("input", () => { els.lockError.textContent = ""; });
    els.lockBtn.addEventListener("click", showLock);
    $$(".dock-btn").forEach(btn => btn.addEventListener("click", () => setView(btn.dataset.view)));
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") { closeModal(); closeViewer(); }
      if (!els.viewer.hidden && e.key === "ArrowRight") nextPhoto(1);
      if (!els.viewer.hidden && e.key === "ArrowLeft") nextPhoto(-1);
    });
    window.addEventListener("unhandledrejection", e => {
      console.warn(e.reason);
      toast("Action failed.");
    });
  }

  function showLock() {
    document.body.classList.remove("unlocked");
    els.app.style.display = "none";
    els.lockScreen.style.display = "grid";
    els.lockScreen.style.zIndex = "9999";
    els.passInput.value = "";
    setTimeout(() => els.passInput.focus(), 80);
  }

  function unlock() {
    document.body.classList.add("unlocked");
    els.lockScreen.style.display = "none";
    els.app.style.display = "block";
    setView(state.view);
    toast("Curtain opened");
  }

  function deny() {
    els.lockError.textContent = "Access denied";
    els.lockForm.classList.remove("shake");
    void els.lockForm.offsetWidth;
    els.lockForm.classList.add("shake");
    els.passInput.value = "";
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const database = req.result;
        STORES.forEach(store => {
          if (!database.objectStoreNames.contains(store)) database.createObjectStore(store, { keyPath: "id" });
        });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function storeOp(store, mode, action) {
    if (!db) db = await openDb();
    return new Promise((resolve, reject) => {
      const req = action(db.transaction(store, mode).objectStore(store));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  const all = store => storeOp(store, "readonly", os => os.getAll()).then(v => v || []);
  const put = (store, item) => storeOp(store, "readwrite", os => os.put(item)).then(() => item);
  const del = (store, id) => storeOp(store, "readwrite", os => os.delete(id));
  const clear = store => storeOp(store, "readwrite", os => os.clear());

  async function refreshAll() {
    for (const store of STORES) state.data[store] = await all(store);
    await refreshStorageEstimate();
    render();
  }

  async function refreshStorageEstimate() {
    if (!navigator.storage?.estimate) return;
    try {
      const estimate = await navigator.storage.estimate();
      state.storage.usage = estimate.usage || 0;
      state.storage.quota = estimate.quota || 0;
    } catch {
      state.storage.usage = 0;
      state.storage.quota = 0;
    }
  }

  function setView(view) {
    state.view = view;
    if (view !== "photos") state.photoFolderId = "";
    $$(".dock-btn").forEach(b => b.classList.toggle("active", b.dataset.view === view));
    $$(".view").forEach(v => v.classList.remove("active"));
    $(`#${view}View`).classList.add("active");
    const copy = {
      photos: ["Photos", state.photoFolderId ? "Folder contents, uploads, and edits." : "Private image folders stored locally on this device."],
      contacts: ["Contacts", "Private people, numbers, addresses, and notes."],
      notes: ["Notes", "Local notes and folders for quiet records."],
      settings: ["Settings", "Storage, identity, backup, and burn controls."]
    };
    els.title.textContent = copy[view][0];
    els.sub.textContent = copy[view][1];
    render();
  }

  function render() {
    renderPhotos();
    renderContacts();
    renderNotes();
    renderSettings();
  }

  const toolbar = (buttons, extra = "") => `<div class="toolbar">${extra}${buttons.map(b => `<button class="${b.kind || "primary"}" data-action="${b.action}">${b.label}</button>`).join("")}</div>`;
  const empty = (title, text) => `<div class="empty"><strong>${esc(title)}</strong><p>${esc(text)}</p></div>`;

  function renderPhotos() {
    if (state.photoFolderId) return renderPhotoFolder();
    const folders = [...state.data.photoFolders].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    els.photos.innerHTML = toolbar([{ label: "New Folder", action: "photo-folder" }]) +
      (folders.length ? `<div class="grid">${folders.map(photoFolderCard).join("")}</div>` : empty("No photo folders yet", "Create a folder, then add private photos."));
    $("[data-action='photo-folder']", els.photos).onclick = () => openPhotoFolderModal();
    $$("[data-folder]", els.photos).forEach(card => card.onclick = () => { state.photoFolderId = card.dataset.folder; setView("photos"); });
  }

  function photoFolderCard(f) {
    const photos = state.data.photos.filter(p => p.folderId === f.id).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    const thumb = photos[0] ? `<img src="${URL.createObjectURL(photos[0].blob)}" alt="">` : "Photo";
    return `<article class="card" data-folder="${f.id}"><div class="thumb">${thumb}</div><h3>${esc(f.name)}</h3><p>${esc(f.description || "No description")}</p><div class="meta"><span class="badge">${photos.length} photos</span><span class="badge">${date(f.updatedAt)}</span></div></article>`;
  }

  function renderPhotoFolder() {
    const folder = state.data.photoFolders.find(f => f.id === state.photoFolderId);
    if (!folder) { state.photoFolderId = ""; return renderPhotos(); }
    const photos = state.data.photos.filter(p => p.folderId === folder.id).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    els.photos.innerHTML = `<div class="folder-head"><div><p class="eyebrow">Photo Folder</p><h2>${esc(folder.name)}</h2><p class="muted">${esc(folder.description || "No description")}</p></div><button class="ghost" data-action="back">Back</button></div>
      ${toolbar([{ label: "Add Photos", action: "add-photos" }, { label: "Edit Folder", action: "edit-folder", kind: "ghost" }, { label: "Delete Folder", action: "delete-folder", kind: "danger" }])}
      ${photos.length ? `<div class="photo-grid">${photos.map((p, i) => `<div class="photo-tile" data-photo-index="${i}"><img src="${URL.createObjectURL(p.blob)}" alt="${esc(p.name)}"><button data-del-photo="${p.id}">X</button></div>`).join("")}</div>` : empty("This folder is empty", "Add photos. Curtain compresses them before storage.")}`;
    $("[data-action='back']", els.photos).onclick = () => { state.photoFolderId = ""; setView("photos"); };
    $("[data-action='add-photos']", els.photos).onclick = () => openPhotoUploadModal(folder.id);
    $("[data-action='edit-folder']", els.photos).onclick = () => openPhotoFolderModal(folder);
    $("[data-action='delete-folder']", els.photos).onclick = () => confirmModal("Delete folder and all photos inside?", async () => {
      for (const photo of photos) await del("photos", photo.id);
      await del("photoFolders", folder.id);
      state.photoFolderId = "";
      await refreshAll();
      toast("Folder deleted");
    });
    $$("[data-del-photo]", els.photos).forEach(btn => btn.onclick = e => {
      e.stopPropagation();
      confirmModal("Delete this photo?", async () => { await del("photos", btn.dataset.delPhoto); await refreshAll(); toast("Photo deleted"); });
    });
    $$("[data-photo-index]", els.photos).forEach(tile => tile.onclick = () => openViewer(folder.id, Number(tile.dataset.photoIndex)));
  }

  function openPhotoFolderModal(folder = null) {
    openModal(`${folder ? "Edit" : "New"} Photo Folder`, `<form id="photoFolderForm" class="form-grid">
      <label class="field"><span>Name</span><input name="name" required value="${esc(folder?.name || "")}"></label>
      <label class="field"><span>Description</span><textarea name="description">${esc(folder?.description || "")}</textarea></label>
      <div class="modal-actions"><button type="button" class="ghost" data-close>Cancel</button><button class="primary">Save Folder</button></div>
    </form>`);
    $("#photoFolderForm").onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await put("photoFolders", { id: folder?.id || uid("pf"), name: fd.get("name").trim(), description: fd.get("description").trim(), createdAt: folder?.createdAt || now(), updatedAt: now() });
      closeModal(); await refreshAll(); toast("Folder saved");
    };
  }

  function openPhotoUploadModal(folderId) {
    openModal("Add Photos", `<form id="photoUploadForm" class="form-grid">
      <p class="muted">Photos are resized to 1600px max and redrawn through canvas to strip metadata.</p>
      <label class="field"><span>Photos</span><input name="photos" type="file" accept="image/*" multiple required></label>
      <p class="error-line" id="uploadState"></p>
      <div class="modal-actions"><button type="button" class="ghost" data-close>Cancel</button><button class="primary">Process Upload</button></div>
    </form>`);
    $("#photoUploadForm").onsubmit = async e => {
      e.preventDefault();
      const files = Array.from(e.target.photos.files || []);
      for (let i = 0; i < files.length; i++) {
        $("#uploadState").textContent = `Processing ${i + 1} of ${files.length}...`;
        const img = await compressImage(files[i]);
        await put("photos", { id: uid("ph"), folderId, name: files[i].name, blob: img.blob, size: img.blob.size, type: img.blob.type, width: img.width, height: img.height, createdAt: now(), updatedAt: now() });
      }
      const folder = state.data.photoFolders.find(f => f.id === folderId);
      if (folder) await put("photoFolders", { ...folder, updatedAt: now() });
      closeModal(); await refreshAll(); toast("Photos stored");
    };
  }

  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(blob => blob ? resolve({ blob, width: canvas.width, height: canvas.height }) : reject(new Error("Compression failed")), "image/webp", .78);
      };
      img.onerror = () => reject(new Error("Image could not be read"));
      img.src = URL.createObjectURL(file);
    });
  }

  function openViewer(folderId, index) {
    state.viewerFolderId = folderId;
    state.viewerIndex = index;
    drawViewer();
    els.viewer.hidden = false;
  }
  function drawViewer() {
    const photos = state.data.photos.filter(p => p.folderId === state.viewerFolderId).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    const photo = photos[state.viewerIndex];
    if (!photo) return closeViewer();
    els.viewer.innerHTML = `<button class="x" data-close-viewer>X</button>${photos.length > 1 ? `<button class="nav prev" data-prev>&lt;</button><button class="nav next" data-next>&gt;</button>` : ""}<img src="${URL.createObjectURL(photo.blob)}" alt="${esc(photo.name)}">`;
    $("[data-close-viewer]", els.viewer).onclick = closeViewer;
    $("[data-prev]", els.viewer)?.addEventListener("click", () => nextPhoto(-1));
    $("[data-next]", els.viewer)?.addEventListener("click", () => nextPhoto(1));
  }
  function nextPhoto(dir) {
    const photos = state.data.photos.filter(p => p.folderId === state.viewerFolderId);
    if (photos.length < 2) return;
    state.viewerIndex = (state.viewerIndex + dir + photos.length) % photos.length;
    drawViewer();
  }
  function closeViewer() { els.viewer.hidden = true; els.viewer.innerHTML = ""; }

  function renderContacts() {
    const q = state.search.contacts.toLowerCase();
    const folders = state.data.contactFolders;
    const contacts = state.data.contacts.filter(c => [c.name, c.phone, c.address, c.note].join(" ").toLowerCase().includes(q));
    els.contacts.innerHTML = toolbar([{ label: "Add Contact", action: "contact" }, { label: "New Folder", action: "contact-folder", kind: "ghost" }], `<input class="search" id="contactSearch" placeholder="Search contacts..." value="${esc(state.search.contacts)}">`) +
      `<div class="list">${folders.map(f => contactFolderBlock(f, contacts.filter(c => c.folderId === f.id))).join("")}${contactFolderBlock({ id: "", name: "Unfiled", description: "Contacts outside folders" }, contacts.filter(c => !c.folderId))}</div>`;
    $("#contactSearch").oninput = e => { state.search.contacts = e.target.value; renderContacts(); };
    $("[data-action='contact']").onclick = () => openContactModal();
    $("[data-action='contact-folder']").onclick = () => openSimpleFolderModal("contactFolders", "Contact Folder");
    $$("[data-edit-cf]").forEach(b => b.onclick = () => openSimpleFolderModal("contactFolders", "Contact Folder", state.data.contactFolders.find(f => f.id === b.dataset.editCf)));
    $$("[data-edit-contact]").forEach(b => b.onclick = () => openContactModal(state.data.contacts.find(c => c.id === b.dataset.editContact)));
    $$("[data-del-contact]").forEach(b => b.onclick = () => confirmModal("Delete this contact?", async () => { await del("contacts", b.dataset.delContact); await refreshAll(); toast("Contact deleted"); }));
  }
  function contactFolderBlock(folder, contacts) {
    return `<section class="card"><div class="folder-head"><div><h3>${esc(folder.name)}</h3><p>${esc(folder.description || "")}</p></div>${folder.id ? `<button class="ghost" data-edit-cf="${folder.id}">Edit</button>` : ""}</div>${contacts.length ? contacts.map(contactCard).join("") : `<p class="muted">No contacts here.</p>`}</section>`;
  }
  function contactCard(c) {
    const maps = c.address ? `https://maps.apple.com/?q=${encodeURIComponent(c.address)}` : "#";
    return `<article class="card"><h3>${esc(c.name)}</h3><p>${esc(c.note || "")}</p><div class="contact-actions">${c.phone ? `<a class="ghost" href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ""}${c.address ? `<a class="ghost" href="${maps}" target="_blank">Map</a>` : ""}<button class="ghost" data-edit-contact="${c.id}">Edit</button><button class="danger" data-del-contact="${c.id}">Delete</button></div></article>`;
  }
  function openContactModal(contact = null) {
    openModal(`${contact ? "Edit" : "Add"} Contact`, itemForm("contactForm", [
      ["name", "Name", contact?.name, "required"], ["phone", "Phone", contact?.phone], ["address", "Address", contact?.address], ["note", "Note", contact?.note, "textarea"]
    ], folderSelect("contactFolders", contact?.folderId)));
    $("#contactForm").onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await put("contacts", { id: contact?.id || uid("ct"), name: fd.get("name").trim(), phone: fd.get("phone").trim(), address: fd.get("address").trim(), note: fd.get("note").trim(), folderId: fd.get("folderId"), createdAt: contact?.createdAt || now(), updatedAt: now() });
      closeModal(); await refreshAll(); toast("Contact saved");
    };
  }

  function renderNotes() {
    const q = state.search.notes.toLowerCase();
    const folders = state.data.noteFolders;
    const notes = state.data.notes.filter(n => [n.title, n.body].join(" ").toLowerCase().includes(q));
    els.notes.innerHTML = toolbar([{ label: "New Note", action: "note" }, { label: "New Folder", action: "note-folder", kind: "ghost" }], `<input class="search" id="noteSearch" placeholder="Search notes..." value="${esc(state.search.notes)}">`) +
      `<div class="list">${folders.map(f => noteFolderBlock(f, notes.filter(n => n.folderId === f.id))).join("")}${noteFolderBlock({ id: "", name: "Unfiled", description: "Standalone notes" }, notes.filter(n => !n.folderId))}</div>`;
    $("#noteSearch").oninput = e => { state.search.notes = e.target.value; renderNotes(); };
    $("[data-action='note']").onclick = () => openNoteModal();
    $("[data-action='note-folder']").onclick = () => openSimpleFolderModal("noteFolders", "Note Folder");
    $$("[data-edit-nf]").forEach(b => b.onclick = () => openSimpleFolderModal("noteFolders", "Note Folder", state.data.noteFolders.find(f => f.id === b.dataset.editNf)));
    $$("[data-note]").forEach(b => b.onclick = () => openNoteModal(state.data.notes.find(n => n.id === b.dataset.note)));
    $$("[data-del-note]").forEach(b => b.onclick = e => { e.stopPropagation(); confirmModal("Delete this note?", async () => { await del("notes", b.dataset.delNote); await refreshAll(); toast("Note deleted"); }); });
  }
  function noteFolderBlock(folder, notes) {
    return `<section class="card"><div class="folder-head"><div><h3>${esc(folder.name)}</h3><p>${esc(folder.description || "")}</p></div>${folder.id ? `<button class="ghost" data-edit-nf="${folder.id}">Edit</button>` : ""}</div><div class="grid">${notes.length ? notes.map(noteCard).join("") : `<p class="muted">No notes here.</p>`}</div></section>`;
  }
  function noteCard(n) {
    return `<article class="card" data-note="${n.id}"><h3>${esc(n.title)}</h3><p class="note-body">${esc(n.body || "")}</p><div class="meta"><span class="badge">Updated ${date(n.updatedAt)}</span></div><div class="contact-actions"><button class="danger" data-del-note="${n.id}">Delete</button></div></article>`;
  }
  function openNoteModal(note = null) {
    openModal(`${note ? "Edit" : "New"} Note`, itemForm("noteForm", [["title", "Title", note?.title, "required"], ["body", "Body", note?.body, "textarea"]], folderSelect("noteFolders", note?.folderId)));
    $("#noteForm").onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await put("notes", { id: note?.id || uid("nt"), title: fd.get("title").trim(), body: fd.get("body").trim(), folderId: fd.get("folderId"), createdAt: note?.createdAt || now(), updatedAt: now() });
      closeModal(); await refreshAll(); toast("Note saved");
    };
  }

  function openSimpleFolderModal(store, label, folder = null) {
    openModal(`${folder ? "Edit" : "New"} ${label}`, `<form id="folderForm" class="form-grid">
      <label class="field"><span>Name</span><input name="name" required value="${esc(folder?.name || "")}"></label>
      <label class="field"><span>Description</span><textarea name="description">${esc(folder?.description || "")}</textarea></label>
      <div class="modal-actions">${folder ? `<button type="button" class="danger" data-delete-folder>Delete</button>` : ""}<button type="button" class="ghost" data-close>Cancel</button><button class="primary">Save</button></div>
    </form>`);
    $("#folderForm").onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await put(store, { id: folder?.id || uid(store), name: fd.get("name").trim(), description: fd.get("description").trim(), createdAt: folder?.createdAt || now(), updatedAt: now() });
      closeModal(); await refreshAll(); toast("Folder saved");
    };
    $("[data-delete-folder]")?.addEventListener("click", () => confirmModal("Delete folder? Items inside will become unfiled.", async () => {
      const itemStore = store === "contactFolders" ? "contacts" : "notes";
      for (const item of state.data[itemStore].filter(i => i.folderId === folder.id)) await put(itemStore, { ...item, folderId: "", updatedAt: now() });
      await del(store, folder.id);
      closeModal(); await refreshAll(); toast("Folder deleted");
    }));
  }

  function itemForm(id, fields, extra = "") {
    return `<form id="${id}" class="form-grid">${fields.map(([name, label, value, type]) => type === "textarea"
      ? `<label class="field"><span>${label}</span><textarea name="${name}">${esc(value || "")}</textarea></label>`
      : `<label class="field"><span>${label}</span><input name="${name}" ${type === "required" ? "required" : ""} value="${esc(value || "")}"></label>`).join("")}${extra}<div class="modal-actions"><button type="button" class="ghost" data-close>Cancel</button><button class="primary">Save</button></div></form>`;
  }
  function folderSelect(store, selected = "") {
    return `<label class="field"><span>Folder</span><select name="folderId"><option value="">Unfiled</option>${state.data[store].map(f => `<option value="${f.id}" ${f.id === selected ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select></label>`;
  }

  function renderSettings() {
    const counts = { "Photo folders": state.data.photoFolders.length, Photos: state.data.photos.length, "Contact folders": state.data.contactFolders.length, Contacts: state.data.contacts.length, "Note folders": state.data.noteFolders.length, Notes: state.data.notes.length };
    const sizes = usageSplit();
    const knownUsed = sizes.photos + sizes.contacts + sizes.notes;
    const browserUsed = Math.max(knownUsed, state.storage.usage || 0);
    const quota = state.storage.quota || 0;
    const total = Math.max(1, quota || browserUsed || knownUsed);
    const other = Math.max(0, browserUsed - knownUsed);
    const available = Math.max(0, total - browserUsed);
    const percentUsed = Math.min(100, browserUsed / total * 100);
    const percentFree = Math.max(0, 100 - percentUsed);
    els.settings.innerHTML = `<section class="list">
      <article class="card"><p class="eyebrow">Identity</p><h3>Curtain</h3><p>Keeping things backstage. A local-only vault for photos, contacts, and notes.</p></article>
      <article class="card"><p class="eyebrow">Storage</p><h3>${percentUsed.toFixed(percentUsed < 10 ? 1 : 0)}% used</h3><p>${bytes(browserUsed)} used of ${quota ? bytes(total) : "available browser storage"}</p><div class="usage" aria-label="${percentUsed.toFixed(1)}% storage used, ${percentFree.toFixed(1)}% available"><span class="u-photos" title="Photos" style="width:${sizes.photos / total * 100}%"></span><span class="u-contacts" title="Contacts" style="width:${sizes.contacts / total * 100}%"></span><span class="u-notes" title="Notes" style="width:${sizes.notes / total * 100}%"></span><span class="u-other" title="Other browser storage" style="width:${other / total * 100}%"></span><span class="u-free" title="Available" style="width:${available / total * 100}%"></span></div><div class="meta"><span class="badge">Available ${quota ? bytes(available) : "unknown"}</span><span class="badge">Photos ${bytes(sizes.photos)}</span><span class="badge">Contacts ${bytes(sizes.contacts)}</span><span class="badge">Notes ${bytes(sizes.notes)}</span><span class="badge">Other ${bytes(other)}</span></div></article>
      <article class="card"><p class="eyebrow">Counts</p><div class="stat-grid">${Object.entries(counts).map(([k, v]) => `<div class="stat"><strong>${v}</strong><span>${k}</span></div>`).join("")}</div></article>
      <article class="card"><p class="eyebrow">Danger Zone</p><h3>Burn Data</h3><p>This permanently deletes all Curtain data in this browser.</p><div class="toolbar"><button class="danger" data-burn>Burn Data</button><button class="ghost" data-export>Export JSON</button><button class="ghost" data-import>Import JSON</button><input id="importFile" type="file" accept="application/json" hidden></div></article>
    </section>`;
    $("[data-burn]").onclick = openBurnModal;
    $("[data-export]").onclick = exportBackup;
    $("[data-import]").onclick = () => $("#importFile").click();
    $("#importFile").onchange = importBackup;
  }
  function usageSplit() {
    return { photos: state.data.photos.reduce((n, p) => n + (p.size || 0), 0), contacts: rough(state.data.contactFolders) + rough(state.data.contacts), notes: rough(state.data.noteFolders) + rough(state.data.notes) };
  }
  const rough = obj => new Blob([JSON.stringify(obj)]).size;
  function bytes(n) { const u = ["B", "KB", "MB", "GB"]; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return `${n.toFixed(n < 10 && i ? 1 : 0)} ${u[i]}`; }

  function openBurnModal() {
    openModal("Burn Data", `<form id="burnForm" class="form-grid"><p class="muted">Enter the access phrase to delete everything.</p><label class="field"><span>Access phrase</span><input type="password" name="pass"></label><p class="error-line" id="burnError"></p><div class="modal-actions"><button type="button" class="ghost" data-close>Cancel</button><button class="danger">Burn Data</button></div></form>`);
    $("#burnForm").onsubmit = async e => {
      e.preventDefault();
      if (new FormData(e.target).get("pass") !== PASSCODE) { $("#burnError").textContent = "Access denied"; return; }
      for (const store of STORES) await clear(store);
      closeModal(); await refreshAll(); showLock(); toast("Data burned");
    };
  }

  function exportBackup() {
    const safe = { ...state.data, photos: state.data.photos.map(p => ({ ...p, blob: undefined, omitted: true })) };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(safe, null, 2)], { type: "application/json" }));
    a.download = `curtain-backup-${Date.now()}.json`;
    a.click();
    toast("Backup exported");
  }
  async function importBackup(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      for (const store of STORES.filter(s => s !== "photos")) if (Array.isArray(data[store])) for (const item of data[store]) await put(store, item);
      await refreshAll();
      toast("Backup imported");
    } catch {
      toast("Import failed");
    }
  }

  function openModal(title, body) {
    els.modal.hidden = false;
    els.modal.innerHTML = `<section class="modal" role="dialog" aria-modal="true"><div class="modal-head"><h2>${esc(title)}</h2><button class="x" data-close>X</button></div>${body}</section>`;
    $$("[data-close]", els.modal).forEach(b => b.onclick = closeModal);
    setTimeout(() => $("input,textarea,select", els.modal)?.focus(), 60);
  }
  function closeModal() { els.modal.hidden = true; els.modal.innerHTML = ""; }
  function confirmModal(message, onYes) {
    openModal("Confirm", `<p class="muted">${esc(message)}</p><div class="modal-actions"><button class="ghost" data-close>Cancel</button><button class="danger" id="confirmYes">Delete</button></div>`);
    $("#confirmYes").onclick = async () => { closeModal(); await onYes(); };
  }
  function toast(message) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    els.toasts.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  function installManifest() {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#08050b"/><path d="M118 90h276v332H118z" fill="#180817"/><path d="M256 90v332" stroke="#d93b54" stroke-width="28"/><path d="M144 128c54 52 58 99 28 151-19 33-12 77 24 118" stroke="#7d4dff" stroke-width="22" fill="none"/><path d="M368 128c-54 52-58 99-28 151 19 33 12 77-24 118" stroke="#d93b54" stroke-width="22" fill="none"/></svg>`;
    const icon = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    const manifest = { name: "Curtain", short_name: "Curtain", start_url: ".", display: "standalone", background_color: "#08050b", theme_color: "#08050b", icons: [{ src: icon, sizes: "512x512", type: "image/svg+xml" }] };
    const link = document.createElement("link");
    link.rel = "manifest";
    link.href = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: "application/manifest+json" }));
    document.head.appendChild(link);
    const apple = document.createElement("link");
    apple.rel = "apple-touch-icon";
    apple.href = icon;
    document.head.appendChild(apple);
  }
})();
