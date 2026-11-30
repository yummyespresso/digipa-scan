/* DigiScan – Dokumente mit dem Handy scannen und verschlüsselt an DigiPA übergeben.
 *
 * Ablauf
 *  1. Kopplung: DigiPA (Admin) zeigt QR-Codes. Darin: öffentlicher Schlüssel (ECDH P-256),
 *     Schlüssel-ID, PDF-Kategorien und die Mitarbeiterliste (Personalnummer, Name).
 *     Format je QR-Code: "DPK1/<satz>/<nr>/<anzahl>/<base64url-Teil>", zusammengesetzt =
 *     base64url(deflate-raw(JSON {f:"digipa-scan-kopplung", v:1, kid, pub, t, by, kat, p:[[pnr, nachname, vorname, aktiv]]})).
 *  2. Scannen: Fotos aufnehmen, Ecken zuschneiden (Perspektive wird entzerrt), Filter, PDF bauen.
 *  3. Verschlüsseln: neuer Einmal-Schlüssel (ECDH) + HKDF-SHA-256 + AES-256-GCM. Nur DigiPA hat den
 *     privaten Schlüssel. Das Handy kann die fertige Datei selbst nicht mehr öffnen.
 *     Klartext = [4 Byte Länge][Meta-JSON][PDF]. Meta: {f:"digipa-scan", v:1, pnr, person, kategorie, name, seiten, erstellt, von, app}.
 *  4. Hülle: eine kleine PDF mit Hinweisseite. Darin ein Stream mit
 *     "DPSCAN1\n" + JSON {v, kid, epk, salt, iv, n} + "\n" + Chiffrat (JSON-Zeile = zusätzliche Daten für AES-GCM).
 *     Dateiname ohne Personendaten: DigiPA-Scan_JJJJ-MM-TT_HHMMSS_xxxx.pdf
 *  5. Teilen (OneDrive/Teams-App) in den Ordner "eingang" des DigiPA-Datenordners.
 */
(function () {
  "use strict";
  const VERSION = document.querySelector('meta[name="digipa-scan-version"]').content;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const enc = new TextEncoder(), dec = new TextDecoder();
  const app = $("#app");
  const pad = (n, l = 2) => String(n).padStart(l, "0");
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }) : "";
  const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  /* ---------------- Icons (einfarbig) ---------------- */
  const P = {
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4V8Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/>',
    image: '<rect x="3" y="5" width="18" height="14" rx="1" fill="none" stroke="currentColor" stroke-width="2"/><path d="m3 16 5-5 4 4 3-3 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="16" cy="9" r="1.5" fill="currentColor"/>',
    qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2zM16 16h2v2h-2z" fill="currentColor"/>',
    rotate: '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    share: '<path d="M12 15V3M7 8l5-5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 12v8h14v-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
    alert: '<path d="M12 3 2 20h20L12 3Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="17" r="1.2" fill="currentColor"/>',
    info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7.5" r="1.2" fill="currentColor"/>',
    lock: '<rect x="5" y="10" width="14" height="10" rx="1" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/>',
    plus: '<path d="M12 4v16M4 12h16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    back: '<path d="M15 5 8 12l7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 15v5h16v-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  };
  const icon = (n) => `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${P[n]}</svg>`;

  function toast(msg, kind = "check") {
    const el = document.createElement("div");
    el.className = "toast"; el.innerHTML = icon(kind) + `<span>${esc(msg)}</span>`;
    $("#toasts").appendChild(el); setTimeout(() => el.remove(), 3500);
  }
  function dialog({ title, body, confirm, cancel = "Abbrechen", danger = false }) {
    return new Promise((resolve) => {
      const d = $("#dlg");
      d.innerHTML = `<form method="dialog"><div class="dlg-body"><h2 id="dlgT">${esc(title)}</h2>${body}</div>
        <div class="dlg-actions">${cancel ? `<button class="btn btn-text" value="cancel">${esc(cancel)}</button>` : ""}
        <button class="btn ${danger ? "btn-primary" : "btn-secondary"}" value="ok">${esc(confirm)}</button></div></form>`;
      d.setAttribute("aria-labelledby", "dlgT");
      d.returnValue = ""; d.onclose = () => resolve(d.returnValue || "cancel");
      d.showModal();
    });
  }

  /* ---------------- Speicher (IndexedDB, nur auf diesem Handy) ---------------- */
  const DB = {
    _p: null,
    open() {
      if (!this._p) this._p = new Promise((res, rej) => {
        const r = indexedDB.open("digipa-scan", 1);
        r.onupgradeneeded = () => { r.result.createObjectStore("kv"); r.result.createObjectStore("ausgang", { keyPath: "id" }); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      return this._p;
    },
    async req(store, mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => { const t = db.transaction(store, mode); const q = fn(t.objectStore(store)); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); });
    },
    get(k) { return this.req("kv", "readonly", (s) => s.get(k)); },
    set(k, v) { return this.req("kv", "readwrite", (s) => s.put(v, k)); },
    del(k) { return this.req("kv", "readwrite", (s) => s.delete(k)); },
    ausgang() { return this.req("ausgang", "readonly", (s) => s.getAll()); },
    putAusgang(x) { return this.req("ausgang", "readwrite", (s) => s.put(x)); },
    delAusgang(id) { return this.req("ausgang", "readwrite", (s) => s.delete(id)); },
    clear() { return Promise.all([this.req("kv", "readwrite", (s) => s.clear()), this.req("ausgang", "readwrite", (s) => s.clear())]); },
  };

  const state = { kopplung: null, von: "", pages: [], ziel: "person", person: null, fahrzeug: null, kategorie: "", name: "", fertig: null };
  const FZ_KATS_START = ["Fahrzeugschein / Zulassung", "Mietvertrag", "Prüfbericht (HU, UVV)", "Werkstatt / Rechnung", "Schaden", "Sonstiges"];

  /* ---------------- Base64 ---------------- */
  const b64e = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const b64urlD = (s) => b64d(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));

  /* ================================================================== */
  /* Kopplung per QR-Code                                                 */
  /* ================================================================== */
  async function inflate(u8) {
    const ds = new DecompressionStream("deflate-raw");
    const out = new Response(new Blob([u8]).stream().pipeThrough(ds));
    return new Uint8Array(await out.arrayBuffer());
  }
  const QR = { satz: null, teile: [], n: 0 };
  /** Einen gelesenen QR-Text verarbeiten. true = Kopplung vollständig. */
  async function qrTeil(text) {
    const m = /^DPK1\/([A-Za-z0-9]{2,8})\/(\d+)\/(\d+)\/([A-Za-z0-9_-]+)$/.exec(String(text || "").trim());
    if (!m) {
      if (/^https?:\/\//.test(text)) throw new Error("Das ist der QR-Code zum Öffnen der App. Bitte in DigiPA auf „Weiter“ tippen und die nächsten QR-Codes scannen.");
      throw new Error("Das ist kein DigiPA-Kopplungscode.");
    }
    const [, satz, i, n, teil] = m;
    if (QR.satz !== satz) { QR.satz = satz; QR.teile = []; QR.n = +n; }
    QR.teile[+i - 1] = teil;
    const da = QR.teile.filter(Boolean).length;
    updateQrProgress(da, QR.n);
    if (da < QR.n) return false;
    const json = JSON.parse(dec.decode(await inflate(b64urlD(QR.teile.join("")))));
    if (json.f !== "digipa-scan-kopplung" || json.v !== 1 || !json.pub || !json.kid) throw new Error("Unbekanntes Kopplungsformat. Bitte DigiPA aktualisieren.");
    await crypto.subtle.importKey("raw", b64d(json.pub), { name: "ECDH", namedCurve: "P-256" }, false, []);   // prüfen
    const k = { kid: json.kid, pub: json.pub, t: json.t, by: json.by || "", kat: json.kat || [], liste: (json.p || []).map((x) => ({ pnr: String(x[0]), nachname: x[1] || "", vorname: x[2] || "", aktiv: x[3] !== 0 })),
      fz: Array.isArray(json.fz) ? json.fz.map((x) => ({ id: x[0], kz: x[1] || "", typ: x[2] || "" })) : null, fkat: json.fkat || null, gekoppelt: new Date().toISOString() };
    await DB.set("kopplung", k);
    state.kopplung = k;
    QR.satz = null;
    return true;
  }
  let qrCtx = null;
  function updateQrProgress(da, n) {
    const p = $("#qrProg"); if (!p) return;
    p.querySelector("span").style.width = Math.round((da / n) * 100) + "%";
    $("#qrProgTxt").textContent = n > 1 ? `QR-Code ${da} von ${n} gelesen` : "Gelesen";
  }
  function stopCam() {
    if (qrCtx) { qrCtx.stop = true; if (qrCtx.stream) qrCtx.stream.getTracks().forEach((t) => t.stop()); qrCtx = null; }
  }
  async function qrFound(text) {
    try {
      if (await qrTeil(text)) { stopCam(); toast("Gekoppelt"); viewHome(); return true; }
    } catch (e) { $("#qrMsg").innerHTML = `<div class="notice error">${icon("alert")}<p>${esc(e.message)}</p></div>`; }
    return false;
  }
  async function startCam() {
    stopCam();
    const ctx = { stop: false }; qrCtx = ctx;
    const video = $("#qrVideo");
    try {
      ctx.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
    } catch (e) {
      $("#qrMsg").innerHTML = `<div class="notice warn">${icon("alert")}<p>Die Kamera lässt sich hier nicht live öffnen (${esc(e.name || e.message)}). Tippen Sie auf „Foto vom QR-Code“.</p></div>`;
      return;
    }
    if (ctx.stop) { ctx.stream.getTracks().forEach((t) => t.stop()); return; }
    video.srcObject = ctx.stream; video.setAttribute("playsinline", ""); video.muted = true;
    await video.play().catch(() => {});
    const c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true });
    let last = "";
    const loop = async () => {
      if (ctx.stop) return;
      if (video.readyState >= 2 && video.videoWidth) {
        const s = Math.min(1, 900 / Math.max(video.videoWidth, video.videoHeight));
        c.width = Math.round(video.videoWidth * s); c.height = Math.round(video.videoHeight * s);
        g.drawImage(video, 0, 0, c.width, c.height);
        const r = window.jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: "dontInvert" });
        if (r && r.data && r.data !== last) { last = r.data; if (navigator.vibrate) navigator.vibrate(30); if (await qrFound(r.data)) return; }
      }
      setTimeout(loop, 120);
    };
    loop();
  }
  async function qrFromPhoto(file) {
    const bmp = await createImageBitmap(file);
    for (const max of [1200, 2000, 800]) {
      const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas"); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
      const g = c.getContext("2d"); g.drawImage(bmp, 0, 0, c.width, c.height);
      const r = window.jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      if (r && r.data) { await qrFound(r.data); return; }
    }
    $("#qrMsg").innerHTML = `<div class="notice warn">${icon("alert")}<p>Auf dem Foto wurde kein QR-Code erkannt. Bitte näher heran und ohne Spiegelung fotografieren.</p></div>`;
  }

  function viewPair() {
    $("#menuBtn").hidden = !state.kopplung;
    const iosHint = isIOS && !standalone;
    app.innerHTML = `
      <section class="panel">
        <div class="hero"><img src="icons/signet.svg" alt=""></div>
        <h1>${state.kopplung ? "Neu koppeln" : "Willkommen bei DigiScan"}</h1>
        <p>Mit dieser App fotografieren Sie Dokumente, ordnen sie einer Personalakte zu und schicken sie verschlüsselt an DigiPA.</p>
        ${iosHint ? `<div class="notice warn">${icon("alert")}<div><strong>Bitte zuerst installieren</strong><p>Tippen Sie unten in Safari auf „Teilen“ und dann auf „Zum Home-Bildschirm“. Öffnen Sie DigiScan danach über das neue Symbol und koppeln Sie erst dort. Was Sie hier in Safari koppeln, kennt die installierte App nicht.</p></div></div>` : ""}
        <ol class="steps">
          <li><span>In DigiPA am PC: <strong>Einstellungen › Scan-App › Handy koppeln</strong> (nur Admins).</span></li>
          <li><span>Hier auf „QR-Codes scannen“ tippen und die Kamera auf den Bildschirm richten. Bei mehreren QR-Codes wechselt DigiPA sie automatisch.</span></li>
        </ol>
      </section>
      <section class="panel">
        <div class="cam" id="qrCam" hidden><video id="qrVideo" playsinline muted></video><div class="frame"></div></div>
        <div class="progress" id="qrProg" hidden><span></span></div><p class="muted" id="qrProgTxt" aria-live="polite"></p>
        <div id="qrMsg" aria-live="polite"></div>
        <div class="stack">
          <button class="btn ${iosHint ? "btn-secondary" : "btn-primary"} btn-block" id="qrStart" type="button">${icon("qr")}QR-Codes scannen</button>
          <button class="btn btn-text btn-block" id="qrPhotoBtn" type="button">${icon("camera")}Foto vom QR-Code</button>
          ${state.kopplung ? `<button class="btn btn-text btn-block" id="qrBack" type="button">${icon("back")}Zurück</button>` : ""}
        </div>
      </section>`;
    $("#qrStart").onclick = () => { $("#qrCam").hidden = false; $("#qrProg").hidden = false; $("#qrMsg").innerHTML = ""; startCam(); };
    $("#qrPhotoBtn").onclick = () => { $("#qrPhoto").value = ""; $("#qrPhoto").click(); };
    if ($("#qrBack")) $("#qrBack").onclick = () => { stopCam(); viewHome(); };
  }
  $("#qrPhoto").addEventListener("change", (e) => { const f = e.target.files[0]; if (f) { $("#qrProg").hidden = false; qrFromPhoto(f).catch((x) => toast(x.message, "alert")); } });

  /* ================================================================== */
  /* Startseite                                                           */
  /* ================================================================== */
  async function viewHome() {
    stopCam();
    if (!state.kopplung) return viewPair();
    $("#menuBtn").hidden = false;
    const k = state.kopplung;
    const alter = Math.floor((Date.now() - Date.parse(k.gekoppelt)) / 864e5);
    const alt7 = (x) => x.gesendet && Date.now() - Date.parse(x.gesendet) > 7 * 864e5;
    const alle = (await DB.ausgang()).sort((a, b) => b.created.localeCompare(a.created));
    for (const x of alle.filter(alt7)) await DB.delAusgang(x.id);
    const ausgang = alle.filter((x) => !alt7(x));
    const offen = ausgang.filter((x) => !x.gesendet), gesendet = ausgang.filter((x) => x.gesendet);
    app.innerHTML = `
      ${state.pages.length ? `<div class="notice info">${icon("info")}<div><strong>Angefangener Scan</strong><p>${state.pages.length} Seite${state.pages.length === 1 ? "" : "n"}. <a href="#" id="resume">Weiter scannen</a></p></div></div>` : ""}
      <section class="panel">
        <h1>Dokument scannen</h1>
        <p class="muted">Seiten fotografieren, Mitarbeiter oder Fahrzeug wählen, verschlüsselt in den Ordner <strong>eingang</strong> legen. Übernommen wird der Scan dann mit einem Klick in DigiPA (Personalakte) oder DigiFleet (Fahrzeug).</p>
        <button class="btn ${offen.length ? "btn-secondary" : "btn-primary"} btn-block" id="newScan" type="button">${icon("camera")}Neuen Scan starten</button>
      </section>
      ${offen.length ? `<section class="panel"><h2>Bereit zum Senden (${offen.length})</h2>
        <ul class="list">${offen.map((x) => `<li><div><span class="t">${esc(x.info)}</span><span class="muted">${esc(fmtDateTime(x.created))}</span></div>
          <button class="btn btn-text btn-sm" data-del="${esc(x.id)}" type="button" aria-label="Verwerfen" style="flex:none">${icon("trash")}</button></li>`).join("")}</ul>
        <button class="btn btn-primary btn-block" id="sendAll" type="button" style="margin-top:.5rem">${icon("share")}${offen.length === 1 ? "Senden" : `Alle ${offen.length} senden`}</button></section>` : ""}
      ${gesendet.length ? `<section class="panel"><h2>Zuletzt gesendet</h2>
        <p class="muted">Bleiben 7 Tage verschlüsselt auf dem Handy, falls etwas nicht angekommen ist.</p>
        <ul class="list">${gesendet.map((x) => `<li><div><span class="t">${esc(x.info)}</span><span class="muted">gesendet ${esc(fmtDateTime(x.gesendet))}</span></div>
          <button class="btn btn-text btn-sm" data-share="${esc(x.id)}" type="button" style="flex:none">${icon("share")}Nochmal</button></li>`).join("")}</ul></section>` : ""}
      <section class="panel">
        <h2>Kopplung</h2>
        <dl class="kv"><dt>Mitarbeiter</dt><dd>${k.liste.length}</dd><dt>Fahrzeuge</dt><dd>${k.fz ? k.fz.length : "noch keine (neu koppeln)"}</dd><dt>Stand</dt><dd>${esc(fmtDate(k.t))}${k.by ? ", von " + esc(k.by) : ""}</dd><dt>Gescannt von</dt><dd>${esc(state.von || "noch nicht eingetragen")}</dd></dl>
        ${alter > 30 ? `<div class="notice warn">${icon("alert")}<p>Die Mitarbeiterliste ist ${alter} Tage alt. Neue Kolleginnen und Kollegen fehlen eventuell. Neu koppeln aktualisiert sie.</p></div>` : ""}
        <div class="btn-row"><button class="btn btn-secondary btn-sm" id="repair" type="button">${icon("qr")}Liste aktualisieren</button>
        <button class="btn btn-text btn-sm" id="setVon" type="button">Name ändern</button></div>
      </section>
      <p class="muted" style="text-align:center">DigiScan ${esc(VERSION)} · <a href="#" id="about">Datenschutz und Hilfe</a></p>`;
    $("#newScan").onclick = () => { state.pages = []; state.person = null; state.fahrzeug = null; state.name = ""; state.kategorie = ""; viewLive(); };
    if ($("#resume")) $("#resume").onclick = (e) => { e.preventDefault(); viewPages(); };
    $("#repair").onclick = () => viewPair();
    $("#setVon").onclick = () => askVon();
    $("#about").onclick = (e) => { e.preventDefault(); viewAbout(); };
    $$("[data-share]").forEach((b) => b.onclick = async () => { const x = ausgang.find((y) => y.id === b.dataset.share); if (await sendItems([x])) viewHome(); });
    if ($("#sendAll")) $("#sendAll").onclick = async () => { if (await sendItems(offen)) viewHome(); };
    $$("[data-del]").forEach((b) => b.onclick = async () => {
      if (await dialog({ title: "Scan verwerfen?", body: "<p>Der Scan wurde noch nicht gesendet und ist danach weg.</p>", confirm: "Verwerfen" }) !== "ok") return;
      await DB.delAusgang(b.dataset.del); viewHome();
    });
  }
  async function askVon() {
    const r = await dialog({ title: "Wer scannt?", body: `<p class="muted">Steht in DigiPA beim Dokument als „gescannt von“.</p><div class="field"><label for="vonIn">Ihr Name</label><input id="vonIn" type="text" autocomplete="name" value="${esc(state.von)}" placeholder="z. B. Max Muster"></div>`, confirm: "Speichern" });
    if (r !== "ok") return false;
    const v = $("#vonIn").value.trim(); if (!v) return false;
    state.von = v; await DB.set("von", v); viewHome(); return true;
  }

  function viewAbout() {
    app.innerHTML = `<section class="panel"><h1>Datenschutz und Hilfe</h1>
      <h3>Was liegt auf dem Handy?</h3>
      <p>Die Mitarbeiterliste aus der Kopplung (Personalnummer, Vor- und Nachname), die Fahrzeugliste (Kennzeichen, Typ) und, bis Sie es löschen, die fertigen Scans. Die Scans sind verschlüsselt. Öffnen können sie nur DigiPA und DigiFleet, auch dieses Handy nicht. Die Fotos selbst werden nicht in der Galerie gespeichert, wenn Sie direkt in der App fotografieren.</p>
      <h3>Wohin gehen die Daten?</h3>
      <p>Nirgendwohin außer dorthin, wo Sie die Datei teilen. Die App läuft komplett auf dem Handy und sendet nichts an einen Server.</p>
      <h3>So kommt der Scan in DigiPA oder DigiFleet</h3>
      <p>Nach dem Scannen „Jetzt senden“ tippen (oder auf der Startseite „Alle senden“):</p>
      ${ablageHilfe()}
      <p>Am PC auf <strong>Eingang</strong> klicken und den Scan übernehmen: Personalakten-Scans in DigiPA, Fahrzeug-Scans in DigiFleet.</p>
      <h3>Handy verloren oder abgegeben?</h3>
      <p>Ein Admin erneuert in DigiPA unter Einstellungen › Scan-App den Schlüssel. Danach nimmt DigiPA keine neuen Scans dieses Handys mehr an. Mit „Kopplung entfernen“ im Menü löschen Sie alles aus der App.</p>
      <button class="btn btn-secondary btn-block" id="aboutBack" type="button">${icon("back")}Zurück</button></section>`;
    $("#aboutBack").onclick = () => viewHome();
  }

  $("#menuBtn").addEventListener("click", async () => {
    const d = $("#dlg");
    d.innerHTML = `<form method="dialog"><div class="dlg-body"><h2>Menü</h2><div class="stack">
      <button class="btn btn-secondary btn-block" value="home">Startseite</button>
      <button class="btn btn-secondary btn-block" value="pair">Liste aktualisieren (neu koppeln)</button>
      <button class="btn btn-secondary btn-block" value="about">Datenschutz und Hilfe</button>
      <button class="btn btn-text btn-block" value="unpair">Kopplung entfernen</button></div></div>
      <div class="dlg-actions"><button class="btn btn-text" value="cancel">Schließen</button></div></form>`;
    d.returnValue = ""; d.showModal();
    d.onclose = async () => {
      const v = d.returnValue;
      if (v === "home") viewHome();
      if (v === "pair") viewPair();
      if (v === "about") viewAbout();
      if (v === "unpair") {
        if (await dialog({ title: "Kopplung entfernen?", body: "<p>Mitarbeiterliste, Name und alle Scans auf dem Handy werden von diesem Handy gelöscht.</p>", confirm: "Alles löschen", danger: true }) !== "ok") return;
        await DB.clear(); state.kopplung = null; state.von = ""; state.pages = []; viewPair();
      }
    };
  });

  /* ================================================================== */
  /* Bildverarbeitung                                                     */
  /* ================================================================== */
  const MAX_SRC = 2400, MAX_OUT = 2000;
  async function loadImage(file) {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch (_) {
      bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("Bild lässt sich nicht lesen")); i.src = URL.createObjectURL(file); });
    }
    const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
    const s = Math.min(1, MAX_SRC / Math.max(w0, h0));
    const c = document.createElement("canvas"); c.width = Math.round(w0 * s); c.height = Math.round(h0 * s);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return c;
  }
  /** Papier im Bild suchen. Das Blatt wird in mehreren Merkmalen gesucht: Helligkeit, „Weiß“ (hell und farblos,
   *  trennt Papier von hellem Holz) und Farblosigkeit. Je Merkmal: 3x3 weichzeichnen, Otsu-Schwelle, größte
   *  zusammenhängende Fläche, Ecken über x+y / x−y. Gewählt wird das Merkmal, das Blatt und Tisch am klarsten trennt.
   *  Liefert {quad, ok, fill, area} in Koordinaten von src. ok = sieht nach einem Blatt aus. */
  let detCanvas = null;
  function findQuad(src, size = 256) {
    const W = src.width || src.videoWidth, H = src.height || src.videoHeight;
    const s = size / Math.max(W, H), w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s));
    if (!detCanvas) detCanvas = document.createElement("canvas");
    const c = detCanvas; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(src, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, n = w * h;
    const lum = new Uint8Array(n), weiss = new Uint8Array(n), grau = new Uint8Array(n);
    // Weißabgleich grob ausgleichen: Kanäle auf den hellen Bereich (oberste 10 %) normieren
    const hR = new Uint32Array(256), hG = new Uint32Array(256), hB = new Uint32Array(256);
    for (let i = 0; i < n; i++) { hR[d[i * 4]]++; hG[d[i * 4 + 1]]++; hB[d[i * 4 + 2]]++; }
    const p90 = (hh) => { let acc = 0; for (let v = 255; v >= 0; v--) { acc += hh[v]; if (acc >= n * 0.1) return Math.max(v, 40); } return 255; };
    const top = Math.max(p90(hR), p90(hG), p90(hB)), fR = top / p90(hR), fG = top / p90(hG), fB = top / p90(hB);
    for (let i = 0; i < n; i++) {
      const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2];
      lum[i] = (r * 77 + gg * 150 + b * 29) >> 8;
      const r2 = Math.min(255, r * fR), g2 = Math.min(255, gg * fG), b2 = Math.min(255, b * fB);
      const mx = Math.max(r2, g2, b2), mn = Math.min(r2, g2, b2);
      weiss[i] = Math.max(0, mn - (mx - mn));
      grau[i] = Math.max(0, 255 - 3 * (mx - mn));
    }
    let best = null;
    for (const [name, feat, minC] of [["hell", lum, 35], ["weiss", weiss, 28], ["farblos", grau, 40]]) {
      const r = segment(feat, w, h, minC); if (!r) continue; r.name = name;
      if (!best || (r.ok && !best.ok) || (r.ok === best.ok && r.sep > best.sep)) best = r;
    }
    if (!best) return { ok: false };
    const k = 1 / s;
    return { ok: best.ok, fill: best.fill, area: best.area, merkmal: best.name, quad: best.qs.map((q) => [Math.min(W, Math.max(0, q[0] * k)), Math.min(H, Math.max(0, q[1] * k))]) };
  }
  function segment(raw, w, h, minContrast) {
    const n = w * h, gray = new Uint8Array(n), hist = new Uint32Array(256);
    // 3x3 weichzeichnen, damit Schrift und Maserung das Blatt nicht zerreißen
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let t = 0, k = 0;
      for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; t += raw[yy * w + xx]; k++; } }
      const v = (t / k) | 0; gray[y * w + x] = v; hist[v]++;
    }
    const stufe = (lo) => {
    let sum = 0, sum2 = 0, cnt = 0; for (let i = lo; i < 256; i++) { sum += i * hist[i]; sum2 += i * i * hist[i]; cnt += hist[i]; }
    if (cnt < n * 0.15) return null;
    let sB = 0, wB = 0, bestV = 0, thr = 128, mBg = 0, mFg = 0;
    for (let t = lo; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = cnt - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > bestV) { bestV = v; thr = t; mBg = mB; mFg = mF; } }
    const varT = sum2 / cnt - (sum / cnt) ** 2, sep = varT > 0 ? bestV / (cnt * cnt) / varT : 0;
    const lab = new Int32Array(n).fill(-1); let bestLab = -1, bestSize = 0;
    const stack = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      if (lab[i] !== -1 || gray[i] <= thr) continue;
      let sp = 0, size = 0; stack[sp++] = i; lab[i] = i;
      while (sp) { const p = stack[--sp]; size++; const x = p % w, y = (p / w) | 0;
        if (x > 0 && lab[p - 1] === -1 && gray[p - 1] > thr) { lab[p - 1] = i; stack[sp++] = p - 1; }
        if (x < w - 1 && lab[p + 1] === -1 && gray[p + 1] > thr) { lab[p + 1] = i; stack[sp++] = p + 1; }
        if (y > 0 && lab[p - w] === -1 && gray[p - w] > thr) { lab[p - w] = i; stack[sp++] = p - w; }
        if (y < h - 1 && lab[p + w] === -1 && gray[p + w] > thr) { lab[p + w] = i; stack[sp++] = p + w; } }
      if (size > bestSize) { bestSize = size; bestLab = i; }
    }
    if (bestLab < 0) return null;
    const tAkt = thr;
    let tl = [0, 0, Infinity], tr = [0, 0, -Infinity], br = [0, 0, -Infinity], bl = [0, 0, Infinity];
    for (let p = 0; p < n; p++) {
      if (lab[p] !== bestLab) continue;
      const x = p % w, y = (p / w) | 0;
      if (x + y < tl[2]) tl = [x, y, x + y]; if (x + y > br[2]) br = [x, y, x + y];
      if (x - y > tr[2]) tr = [x, y, x - y]; if (x - y < bl[2]) bl = [x, y, x - y];
    }
    const qs = [tl, tr, br, bl].map((q) => [q[0] + 0.5, q[1] + 0.5]);
    const qa = Math.abs(qs.reduce((a2, p, i) => { const q = qs[(i + 1) % 4]; return a2 + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    const fill = bestSize / Math.max(1, qa), area = bestSize / n, contrast = mFg - mBg;
    // Seitenlängen: keine entarteten Vierecke
    const sides = qs.map((p, i) => dist(p, qs[(i + 1) % 4])), minSide = Math.min(...sides) / Math.max(w, h);
    const ok = area > 0.12 && area < 0.96 && fill > 0.86 && fill < 1.12 && minSide > 0.15 && contrast > (lo ? 15 : minContrast);
    return { ok, fill, area, sep, qs, thr: tAkt };
    };
    // Erst normal trennen. Passt das nicht (z. B. dunkle Schrift gegen alles Helle), im hellen Teil noch einmal trennen.
    const r1 = stufe(0); if (!r1 || r1.ok) return r1;
    const r2 = stufe(r1.thr + 1); return r2 && r2.ok ? r2 : r1;
  }
  function detectCorners(src) {
    const r = findQuad(src);
    return r.quad && (r.ok || (r.area > 0.12 && r.area < 0.97)) ? r.quad : defaultCorners(src.width, src.height);
  }
  const defaultCorners = (W, H) => { const m = 0.04; return [[W * m, H * m], [W * (1 - m), H * m], [W * (1 - m), H * (1 - m)], [W * m, H * (1 - m)]]; };
  const fullCorners = (W, H) => [[0, 0], [W, 0], [W, H], [0, H]];

  /** Einheitsquadrat → Viereck (Heckbert). Ecken in Reihenfolge oben links, oben rechts, unten rechts, unten links. */
  function sq2quad(q) {
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) return { a: x1 - x0, b: x3 - x0, c: x0, d: y1 - y0, e: y3 - y0, f: y0, g: 0, h: 0 };
    const den = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den;
    return { a: x1 - x0 + g * x1, b: x3 - x0 + h * x3, c: x0, d: y1 - y0 + g * y1, e: y3 - y0 + h * y3, f: y0, g, h };
  }
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  /** Viereck entzerren, drehen und filtern → Canvas */
  function processPage(pg) {
    const src = pg.src, q = pg.corners;
    let W = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), H = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    const s = Math.min(1, MAX_OUT / Math.max(W, H)); W = Math.max(16, Math.round(W * s)); H = Math.max(16, Math.round(H * s));
    const sd = src.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, src.width, src.height), S = sd.data, SW = src.width, SH = src.height;
    const out = new ImageData(W, H), O = out.data, m = sq2quad(q);
    for (let Y = 0; Y < H; Y++) {
      const v = (Y + 0.5) / H;
      for (let X = 0; X < W; X++) {
        const u = (X + 0.5) / W, z = m.g * u + m.h * v + 1;
        let x = (m.a * u + m.b * v + m.c) / z - 0.5, y = (m.d * u + m.e * v + m.f) / z - 0.5;
        if (x < 0) x = 0; if (y < 0) y = 0; if (x > SW - 1.001) x = SW - 1.001; if (y > SH - 1.001) y = SH - 1.001;
        const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, i00 = (yi * SW + xi) * 4, i10 = i00 + 4, i01 = i00 + SW * 4, i11 = i01 + 4, o = (Y * W + X) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const a = S[i00 + ch] + (S[i10 + ch] - S[i00 + ch]) * fx, b = S[i01 + ch] + (S[i11 + ch] - S[i01 + ch]) * fx;
          O[o + ch] = a + (b - a) * fy;
        }
        O[o + 3] = 255;
      }
    }
    applyFilter(out, pg.filter);
    let c = document.createElement("canvas"); c.width = W; c.height = H; c.getContext("2d").putImageData(out, 0, 0);
    const r = ((pg.rot % 4) + 4) % 4;
    if (r) {
      const c2 = document.createElement("canvas"); c2.width = r % 2 ? H : W; c2.height = r % 2 ? W : H;
      const g = c2.getContext("2d"); g.translate(c2.width / 2, c2.height / 2); g.rotate(r * Math.PI / 2); g.drawImage(c, -W / 2, -H / 2); c = c2;
    }
    return c;
  }
  /** Filter: "dokument" (Hintergrund ausgleichen, Graustufen), "sw" (Schwarz-Weiß), "farbe" (Tonwerte strecken). */
  function applyFilter(img, f) {
    const { width: W, height: H, data: D } = img, n = W * H;
    if (f === "farbe") {
      const lo = [255, 255, 255], hi = [0, 0, 0], hs = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
      for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) hs[c][D[i * 4 + c]]++;
      for (let c = 0; c < 3; c++) { let a = 0; for (let v = 0; v < 256; v++) { a += hs[c][v]; if (a > n * 0.01) { lo[c] = v; break; } } a = 0; for (let v = 255; v >= 0; v--) { a += hs[c][v]; if (a > n * 0.01) { hi[c] = v; break; } } }
      for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const k = 255 / Math.max(20, hi[c] - lo[c]); D[i * 4 + c] = Math.max(0, Math.min(255, (D[i * 4 + c] - lo[c]) * k)); }
      return;
    }
    // Graustufen + Hintergrund über großes Mittelungsfenster (Integralbild) herausrechnen
    const gray = new Float32Array(n);
    for (let i = 0; i < n; i++) gray[i] = D[i * 4] * 0.299 + D[i * 4 + 1] * 0.587 + D[i * 4 + 2] * 0.114;
    const I = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += gray[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row; } }
    const R = Math.max(8, Math.round(Math.max(W, H) / 24));
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - R), y1 = Math.min(H, y + R + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - R), x1 = Math.min(W, x + R + 1);
        const mean = (I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
        const r = gray[y * W + x] / Math.max(mean, 1);
        let v;
        if (f === "sw") v = r < 0.84 ? 0 : 255;
        else { v = (r - 0.55) / 0.37; v = v < 0 ? 0 : v > 1 ? 255 : Math.pow(v, 1.3) * 255; }
        const o = (y * W + x) * 4; D[o] = D[o + 1] = D[o + 2] = v;
      }
    }
  }
  const toJpeg = (c, q) => new Promise((res) => c.toBlob((b) => res(b), "image/jpeg", q));

  /* ================================================================== */
  /* Seitenübersicht                                                      */
  /* ================================================================== */
  function viewPages() {
    window.scrollTo(0, 0);
    const n = state.pages.length;
    app.innerHTML = `
      <section class="panel">
        <h1>Seiten</h1>
        <p class="muted">${n ? `${n} Seite${n === 1 ? "" : "n"}. Antippen zum Bearbeiten.` : "Fotografieren Sie die erste Seite. Legen Sie das Blatt flach auf den Tisch. Ein farbiger oder dunkler Untergrund hilft, ein weißer Tisch eher nicht."}</p>
        <div class="pages">
          ${state.pages.map((p, i) => `<button class="page" type="button" data-i="${i}" aria-label="Seite ${i + 1} bearbeiten"><img src="${p.thumb}" alt=""><span class="no">${i + 1}</span></button>`).join("")}
          <button class="page add" type="button" id="addCam">${icon("camera")}Seite fotografieren</button>
          <button class="page add" type="button" id="addGal">${icon("image")}Aus Galerie</button>
          <button class="page add" type="button" id="addApp">${icon("camera")}Kamera-App</button>
        </div>
      </section>
      <div class="sticky-actions">
        <button class="btn btn-text" id="pgCancel" type="button">Abbrechen</button>
        <button class="btn btn-primary" id="pgNext" type="button" ${n ? "" : "disabled"}>Weiter zur Akte</button>
      </div>`;
    $("#addCam").onclick = () => viewLive();
    $("#addGal").onclick = () => { $("#galInput").value = ""; $("#galInput").click(); };
    $("#addApp").onclick = () => { $("#camInput").value = ""; $("#camInput").click(); };
    $$(".page[data-i]").forEach((b) => b.onclick = () => viewEdit(+b.dataset.i));
    $("#pgCancel").onclick = async () => {
      if (n && await dialog({ title: "Scan verwerfen?", body: `<p>${n} Seite${n === 1 ? "" : "n"} gehen verloren.</p>`, confirm: "Verwerfen" }) !== "ok") return;
      state.pages = []; viewHome();
    };
    $("#pgNext").onclick = () => viewAssign();
  }
  async function addFiles(files, edit) {
    if (!files.length) return;
    app.innerHTML = `<div class="busy"><div class="spinner"></div><p>Bild wird vorbereitet …</p></div>`;
    let firstNew = state.pages.length;
    for (const f of files) {
      try {
        const src = await loadImage(f);
        const pg = { src, corners: detectCorners(src), rot: 0, filter: state.lastFilter || "dokument" };
        await renderPage(pg);
        state.pages.push(pg);
      } catch (e) { toast("Ein Bild ließ sich nicht öffnen: " + e.message, "alert"); }
    }
    if (edit && state.pages.length > firstNew) viewEdit(firstNew, true); else viewPages();
  }
  async function renderPage(pg) {
    const c = processPage(pg);
    pg.jpeg = await toJpeg(c, pg.filter === "sw" ? 0.6 : 0.72);
    pg.w = c.width; pg.h = c.height;
    const t = document.createElement("canvas"), s = 240 / Math.max(c.width, c.height);
    t.width = Math.round(c.width * s); t.height = Math.round(c.height * s);
    t.getContext("2d").drawImage(c, 0, 0, t.width, t.height);
    pg.thumb = t.toDataURL("image/jpeg", 0.7);
    pg.preview = c.toDataURL("image/jpeg", 0.6);
  }
  $("#camInput").addEventListener("change", (e) => addFiles(Array.from(e.target.files), true));
  $("#galInput").addEventListener("change", (e) => addFiles(Array.from(e.target.files), e.target.files.length === 1));

  /* ================================================================== */
  /* Seite bearbeiten: Ecken, Drehen, Filter                              */
  /* ================================================================== */
  function viewEdit(i, fresh) {
    window.scrollTo(0, 0);
    const pg = state.pages[i];
    let corners = pg.corners.map((p) => p.slice());
    let mode = "crop";
    const src = pg.src;
    app.innerHTML = `
      <section class="panel">
        <h1>Seite ${i + 1}</h1>
        <div class="seg" role="group" aria-label="Ansicht"><button type="button" data-m="crop" aria-pressed="true">Zuschneiden</button><button type="button" data-m="view" aria-pressed="false">Ergebnis</button></div>
        <div id="cropBox">
          <p class="muted">Ziehen Sie die gelben Punkte auf die Ecken des Blatts.</p>
          <div class="editor" id="ed"><canvas id="edC"></canvas><svg class="ov" id="edO" viewBox="0 0 ${src.width} ${src.height}" preserveAspectRatio="none"></svg></div>
          <div class="btn-row" style="margin-bottom:.75rem"><button class="btn btn-text btn-sm" id="cAuto" type="button">Ränder suchen</button><button class="btn btn-text btn-sm" id="cFull" type="button">Ganzes Bild</button></div>
        </div>
        <div id="viewBox" hidden><img class="preview" id="pv" alt="Vorschau der Seite"></div>
        <span class="lbl">Darstellung</span>
        <div class="seg" role="group" aria-label="Filter">
          <button type="button" data-f="dokument" aria-pressed="${pg.filter === "dokument"}">Dokument</button>
          <button type="button" data-f="sw" aria-pressed="${pg.filter === "sw"}">Schwarz-Weiß</button>
          <button type="button" data-f="farbe" aria-pressed="${pg.filter === "farbe"}">Farbe</button>
        </div>
        <div class="btn-row">
          <button class="btn btn-secondary btn-sm" id="rot" type="button">${icon("rotate")}Drehen</button>
          ${i > 0 ? `<button class="btn btn-text btn-sm" id="up" type="button">Nach vorn</button>` : ""}
          <button class="btn btn-text btn-sm" id="del" type="button">${icon("trash")}Seite löschen</button>
        </div>
      </section>
      <div class="sticky-actions">
        ${fresh ? `<button class="btn btn-secondary" id="more" type="button">${icon("camera")}Nächste Seite</button>` : `<button class="btn btn-text" id="back" type="button">Zurück</button>`}
        <button class="btn btn-primary" id="ok" type="button">${fresh ? "Fertig" : "Übernehmen"}</button>
      </div>`;
    const cv = $("#edC"); cv.width = src.width; cv.height = src.height; cv.getContext("2d").drawImage(src, 0, 0);
    const ov = $("#edO"), R = Math.max(src.width, src.height) / 28;
    function draw() {
      const pts = corners.map((p) => p.join(",")).join(" ");
      ov.innerHTML = `<polygon points="${pts}" fill="rgba(255,204,0,.18)" stroke="#FFCC00" stroke-width="${R / 5}"/>` +
        corners.map((p, k) => `<circle class="handle" cx="${p[0]}" cy="${p[1]}" r="${R}" data-k="${k}" style="stroke-width:${R / 6}"/>`).join("");
    }
    draw();
    let drag = -1;
    const toSrc = (e) => { const r = ov.getBoundingClientRect(); return [Math.min(src.width, Math.max(0, (e.clientX - r.left) / r.width * src.width)), Math.min(src.height, Math.max(0, (e.clientY - r.top) / r.height * src.height))]; };
    ov.addEventListener("pointerdown", (e) => {
      const p = toSrc(e); let best = -1, bd = Infinity;
      corners.forEach((c, k) => { const d = dist(c, p); if (d < bd) { bd = d; best = k; } });
      if (bd < R * 4) { drag = best; ov.setPointerCapture(e.pointerId); e.preventDefault(); }
    });
    ov.addEventListener("pointermove", (e) => { if (drag < 0) return; corners[drag] = toSrc(e); draw(); });
    const end = () => { drag = -1; };
    ov.addEventListener("pointerup", end); ov.addEventListener("pointercancel", end);
    $("#cAuto").onclick = () => { corners = detectCorners(src); draw(); };
    $("#cFull").onclick = () => { corners = fullCorners(src.width, src.height); draw(); };
    const refreshView = async () => { pg.corners = corners.map((p) => p.slice()); await renderPage(pg); $("#pv").src = pg.preview; };
    $$("[data-m]").forEach((b) => b.onclick = async () => {
      mode = b.dataset.m; $$("[data-m]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      $("#cropBox").hidden = mode !== "crop"; $("#viewBox").hidden = mode !== "view";
      if (mode === "view") await refreshView();
    });
    $$("[data-f]").forEach((b) => b.onclick = async () => {
      pg.filter = state.lastFilter = b.dataset.f; $$("[data-f]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      if (mode === "view") await refreshView();
    });
    $("#rot").onclick = async () => { pg.rot = (pg.rot + 1) % 4; if (mode !== "view") $$("[data-m]")[1].click(); else await refreshView(); };
    if ($("#up")) $("#up").onclick = async () => { pg.corners = corners; await renderPage(pg); state.pages.splice(i, 1); state.pages.splice(i - 1, 0, pg); viewPages(); };
    $("#del").onclick = () => { state.pages.splice(i, 1); viewPages(); };
    const commit = async () => { pg.corners = corners.map((p) => p.slice()); await renderPage(pg); };
    $("#ok").onclick = async () => { await commit(); viewPages(); };
    if ($("#more")) $("#more").onclick = async () => { await commit(); viewLive(); };
    if ($("#back")) $("#back").onclick = () => viewPages();
  }

  /* ================================================================== */
  /* Live-Kamera: Blatt erkennen und selbst auslösen (wie ein Scanner)   */
  /* ================================================================== */
  const LIVE = { stream: null, stop: true };
  /* Die Kamera bleibt nach dem Verlassen der Live-Ansicht noch 3 Minuten offen (pausiert). So fragt der
     Browser (vor allem iPhone) nicht bei jeder Seite oder jedem Dokument erneut nach der Kamera-Erlaubnis. */
  const KEEP_CAM_MS = 3 * 60 * 1000;
  function stopLive() { LIVE.stop = true; clearTimeout(LIVE.timer); if (LIVE.stream) LIVE.stream.getTracks().forEach((t) => t.stop()); LIVE.stream = null; }
  function pauseLive() {
    LIVE.stop = true;
    if (!LIVE.stream) return;
    LIVE.stream.getTracks().forEach((t) => { t.enabled = false; });
    clearTimeout(LIVE.timer); LIVE.timer = setTimeout(stopLive, KEEP_CAM_MS);
  }
  const liveTrackOk = () => LIVE.stream && LIVE.stream.getVideoTracks().some((t) => t.readyState === "live");
  async function viewLive() {
    LIVE.stop = true; clearTimeout(LIVE.timer);
    window.scrollTo(0, 0);
    document.body.classList.add("live-mode");
    const auto = (await DB.get("auto")) !== false;
    app.innerHTML = `
      <div class="live" id="live">
        <video id="lv" playsinline muted autoplay></video>
        <svg class="live-ov" id="lo" preserveAspectRatio="xMidYMid meet"></svg>
        <div class="live-flash" id="lf"></div>
        <div class="live-top">
          <button class="live-chip" id="lAuto" type="button" aria-pressed="${auto}">${auto ? "Automatisch" : "Von Hand"}</button>
          <button class="live-chip" id="lTorch" type="button" aria-pressed="false" hidden>Licht</button>
        </div>
        <p class="live-hint" id="lh" aria-live="polite">Kamera wird gestartet …</p>
        <div class="live-bar">
          <button class="live-side" id="lGal" type="button" aria-label="Aus Galerie">${icon("image")}</button>
          <button class="live-shutter" id="lShot" type="button" aria-label="Foto aufnehmen"><span></span></button>
          <button class="live-side live-done" id="lDone" type="button" aria-label="Fertig">${state.pages.length ? `<img src="${state.pages[state.pages.length - 1].thumb}" alt=""><b>${state.pages.length}</b>` : icon("check")}</button>
        </div>
      </div>`;
    const video = $("#lv"), ov = $("#lo"), hint = $("#lh");
    let autoOn = auto, busyShot = false;
    const leave = (to) => { pauseLive(); document.body.classList.remove("live-mode"); to(); };
    $("#lDone").onclick = () => leave(state.pages.length ? viewPages : viewHome);
    $("#lGal").onclick = () => { leave(viewPages); $("#galInput").value = ""; $("#galInput").click(); };
    $("#lAuto").onclick = async (e) => { autoOn = !autoOn; e.currentTarget.setAttribute("aria-pressed", String(autoOn)); e.currentTarget.textContent = autoOn ? "Automatisch" : "Von Hand"; await DB.set("auto", autoOn); };
    try {
      if (liveTrackOk()) LIVE.stream.getTracks().forEach((t) => { t.enabled = true; });
      else { stopLive(); LIVE.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } }); }
    } catch (e) {
      document.body.classList.remove("live-mode");
      toast("Kamera lässt sich nicht live öffnen. Die normale Kamera-App wird verwendet.", "alert");
      viewPages(); $("#camInput").value = ""; $("#camInput").click(); return;
    }
    LIVE.stop = false;
    const track = LIVE.stream.getVideoTracks()[0];
    try {
      const cap = track.getCapabilities ? track.getCapabilities() : {};
      if (cap.focusMode && cap.focusMode.includes("continuous")) track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
      if (cap.torch) {
        const tb = $("#lTorch"); tb.hidden = false; let on = false;
        tb.onclick = () => { on = !on; track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => {}); tb.setAttribute("aria-pressed", String(on)); };
      }
    } catch (_) { /* egal */ }
    video.srcObject = LIVE.stream; await video.play().catch(() => {});
    await new Promise((r) => { if (video.videoWidth) r(); else video.onloadedmetadata = () => r(); });
    const VW = video.videoWidth, VH = video.videoHeight;
    ov.setAttribute("viewBox", `0 0 ${VW} ${VH}`);
    const sw = Math.max(VW, VH) / 160;
    const draw = (q, prog, good) => {
      if (!q) { ov.innerHTML = ""; return; }
      const pts = q.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ");
      ov.innerHTML = `<polygon points="${pts}" fill="${good ? "rgba(255,204,0,.28)" : "rgba(255,255,255,.12)"}" stroke="${good ? "#FFCC00" : "#FFFFFF"}" stroke-width="${sw * (good ? 1.6 : 1)}" stroke-linejoin="round"/>` +
        (prog > 0 ? `<polygon points="${pts}" fill="none" stroke="#D40511" stroke-width="${sw * 1.6}" pathLength="100" stroke-dasharray="${(prog * 100).toFixed(1)} 100"/>` : "");
    };
    let hist = [], stableSince = 0, armed = true, lostSince = 0, lastQuad = null;
    const HOLD_MS = 1100;
    async function shoot(quad) {
      if (busyShot) return; busyShot = true;
      const c = document.createElement("canvas"); c.width = VW; c.height = VH; c.getContext("2d").drawImage(video, 0, 0, VW, VH);
      const fl = $("#lf"); fl.classList.remove("on"); void fl.offsetWidth; fl.classList.add("on");
      if (navigator.vibrate) navigator.vibrate(40);
      let src = c;
      const sc = Math.min(1, MAX_SRC / Math.max(VW, VH));
      if (sc < 1) { src = document.createElement("canvas"); src.width = Math.round(VW * sc); src.height = Math.round(VH * sc); src.getContext("2d").drawImage(c, 0, 0, src.width, src.height); }
      const q = quad ? quad.map((p) => [p[0] * sc, p[1] * sc]) : detectCorners(src);
      const pg = { src, corners: q, rot: 0, filter: state.lastFilter || "dokument" };
      await renderPage(pg);
      state.pages.push(pg);
      $("#lDone").innerHTML = `<img src="${pg.thumb}" alt=""><b>${state.pages.length}</b>`;
      hint.textContent = `Seite ${state.pages.length} aufgenommen. Nächste Seite hinlegen.`;
      armed = false; hist = []; stableSince = 0; busyShot = false;
    }
    $("#lShot").onclick = () => shoot(lastQuad);
    const loop = () => {
      if (LIVE.stop) return;
      if (!busyShot && video.readyState >= 2) {
        const r = findQuad(video, 240), now = performance.now();
        if (r.ok) {
          lostSince = 0;
          hist.push({ t: now, q: r.quad }); hist = hist.filter((x) => now - x.t < HOLD_MS + 400);
          const move = hist.length > 1 ? Math.max(...hist.map((x) => Math.max(...x.q.map((p, i) => dist(p, r.quad[i]))))) / Math.max(VW, VH) : 1;
          const still = move < 0.025 && hist.length >= 4;
          if (!still) stableSince = now; else if (!stableSince) stableSince = now;
          // Neu scharf schalten, wenn ein anderes Blatt daliegt
          if (!armed && lastQuad && Math.max(...r.quad.map((p, i) => dist(p, lastQuad[i]))) / Math.max(VW, VH) > 0.12) armed = true;
          lastQuad = r.quad;
          const prog = autoOn && armed && still ? Math.min(1, (now - hist[0].t) / HOLD_MS) : 0;
          draw(r.quad, prog, true);
          hint.textContent = !autoOn ? "Blatt erkannt. Auslöser drücken." : !armed ? "Aufgenommen. Nächstes Blatt hinlegen oder „Fertig“." : still ? "Ruhig halten …" : "Blatt erkannt. Ruhig halten.";
          if (autoOn && armed && still && prog >= 1) shoot(r.quad);
        } else {
          if (!lostSince) lostSince = now;
          if (now - lostSince > 600) { armed = true; hist = []; lastQuad = null; }
          draw(r.quad && r.area > 0.12 ? r.quad : null, 0, false);
          hint.textContent = state.pages.length ? "Nächste Seite ins Bild halten." : "Blatt ganz ins Bild halten.";
        }
      }
      setTimeout(() => requestAnimationFrame(loop), 90);
    };
    loop();
  }
  window.addEventListener("pagehide", stopLive);
  document.addEventListener("visibilitychange", () => { if (document.hidden && !LIVE.stop) { stopLive(); document.body.classList.remove("live-mode"); viewPages(); } });

  /* ================================================================== */
  /* Akte, Kategorie, Name                                                */
  /* ================================================================== */
  const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");
  const kzNorm = (s) => norm(s).replace(/[^a-z0-9]/g, "");
  function viewAssign() {
    window.scrollTo(0, 0);
    const k = state.kopplung, fz = state.ziel === "fahrzeug";
    const kats = fz ? (k.fkat && k.fkat.length ? k.fkat : FZ_KATS_START) : (k.kat.length ? k.kat : ["Sonstiges"]);
    if (!state.kategorie || !kats.includes(state.kategorie)) state.kategorie = kats.includes("Sonstiges") ? "Sonstiges" : kats[kats.length - 1];
    app.innerHTML = `
      <section class="panel">
        <h1>Wofür ist das Dokument?</h1>
        <div class="seg" role="tablist" aria-label="Ziel">
          <button type="button" role="tab" data-ziel="person" aria-selected="${!fz}">Mitarbeiter</button>
          <button type="button" role="tab" data-ziel="fahrzeug" aria-selected="${fz}">Fahrzeug</button>
        </div>
        <div id="chosen"></div>
        ${fz && !k.fz ? `<div class="notice warn">${icon("alert")}<p>Diese Kopplung enthält noch keine Fahrzeuge. Bitte in DigiPA unter Einstellungen › Scan-App neu koppeln (DigiPA ab 0.30.0).</p></div>` : `
        <div class="field" id="searchBox"><label for="q">${fz ? "Kennzeichen" : "Name oder Personalnummer"}</label>
          <input id="q" type="search" autocomplete="off" autocapitalize="${fz ? "characters" : "off"}" spellcheck="false" placeholder="${fz ? "z. B. BN-DH 123" : "z. B. Muster oder 12345"}">
          <ul class="people" id="ppl" aria-label="Treffer"></ul></div>`}
      </section>
      <section class="panel">
        <div class="field"><label for="kat">${fz ? "Art" : "Kategorie"}</label><select id="kat">${kats.map((x) => `<option ${x === state.kategorie ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></div>
        <div class="field"><label for="dn">Dokumentname</label><input id="dn" type="text" value="${esc(state.name)}" placeholder="${esc(defaultName())}"><p class="muted" style="margin-top:4px" id="dnHint">Leer lassen für „${esc(defaultName())}“.</p></div>
      </section>
      <div class="sticky-actions">
        <button class="btn btn-text" id="aBack" type="button">Zurück</button>
        <button class="btn btn-primary" id="aNext" type="button">${icon("lock")}Verschlüsseln</button>
      </div>`;
    $$("[data-ziel]").forEach((b) => b.onclick = () => { if (state.ziel !== b.dataset.ziel) { state.ziel = b.dataset.ziel; state.kategorie = ""; DB.set("ziel", state.ziel).catch(() => {}); viewAssign(); } });
    const q = $("#q");
    function showChosen() {
      const p = fz ? state.fahrzeug : state.person;
      $("#chosen").innerHTML = !p ? "" : fz
        ? `<div class="chosen"><div><strong>${esc(p.kz)}</strong><span class="muted">${esc(p.typ || "Fahrzeug")}</span></div><button class="btn btn-text btn-sm" id="chg" type="button">Ändern</button></div>`
        : `<div class="chosen"><div><strong>${esc(p.nachname)}, ${esc(p.vorname)}</strong><span class="muted">Pers.-Nr. ${esc(p.pnr)}${p.aktiv ? "" : " · inaktiv"}</span></div><button class="btn btn-text btn-sm" id="chg" type="button">Ändern</button></div>`;
      if ($("#searchBox")) $("#searchBox").hidden = !!p;
      if (p) $("#chg").onclick = () => { if (fz) state.fahrzeug = null; else state.person = null; showChosen(); if (q) q.focus(); };
    }
    function list() {
      if (fz) {
        const t = kzNorm(q.value);
        let r = k.fz.slice();
        if (t) r = r.filter((v) => kzNorm(v.kz).includes(t) || norm(v.typ).includes(norm(q.value)));
        r = r.slice(0, 60);
        $("#ppl").innerHTML = r.length ? r.map((v) => `<li><button type="button" data-f="${esc(v.id)}"><span>${esc(v.kz)}</span><span class="pnr">${esc(v.typ)}</span></button></li>`).join("")
          : `<li style="padding:.75rem" class="muted">Kein Fahrzeug gefunden. Fehlt es, bitte in DigiPA neu koppeln.</li>`;
        $$("#ppl [data-f]").forEach((b) => b.onclick = () => { state.fahrzeug = k.fz.find((v) => v.id === b.dataset.f); showChosen(); });
        return;
      }
      const t = norm(q.value).split(/\s+/).filter(Boolean);
      let r = k.liste;
      if (t.length) r = r.filter((p) => { const h = norm(`${p.nachname} ${p.vorname} ${p.pnr}`); return t.every((x) => h.includes(x)); });
      r = r.slice().sort((a, b) => (b.aktiv - a.aktiv) || (a.nachname + a.vorname).localeCompare(b.nachname + b.vorname, "de")).slice(0, 60);
      $("#ppl").innerHTML = r.length ? r.map((p) => `<li><button type="button" data-p="${esc(p.pnr)}"><span>${esc(p.nachname)}, ${esc(p.vorname)}${p.aktiv ? "" : ' <span class="inaktiv">inaktiv</span>'}</span><span class="pnr">${esc(p.pnr)}</span></button></li>`).join("")
        : `<li style="padding:.75rem" class="muted">Niemand gefunden. Fehlt die Person, bitte in DigiPA neu koppeln.</li>`;
      $$("#ppl [data-p]").forEach((b) => b.onclick = () => { state.person = k.liste.find((p) => p.pnr === b.dataset.p); showChosen(); });
    }
    if (q) { q.addEventListener("input", list); list(); }
    showChosen();
    $("#kat").onchange = (e) => { state.kategorie = e.target.value; $("#dn").placeholder = defaultName(); $("#dnHint").textContent = `Leer lassen für „${defaultName()}“.`; };
    $("#dn").oninput = (e) => { state.name = e.target.value; };
    $("#aBack").onclick = () => viewPages();
    $("#aNext").onclick = async () => {
      if (fz ? !state.fahrzeug : !state.person) { toast(fz ? "Bitte zuerst das Fahrzeug wählen" : "Bitte zuerst die Akte wählen", "alert"); if (q) q.focus(); return; }
      if (!state.von && !(await askVon())) return;
      viewEncrypt();
    };
  }
  const today = () => { const d = new Date(); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`; };
  const defaultName = () => `${state.kategorie || "Scan"} ${today()}`;

  /* ================================================================== */
  /* PDF bauen                                                            */
  /* ================================================================== */
  const latin1 = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); u[i] = c < 256 ? c : 63; } return u; };
  /** PDF-Textstring (WinAnsi, ohne Klammer-Probleme) */
  const pdfStr = (s) => "(" + String(s).replace(/[\\()]/g, (c) => "\\" + c).replace(/[^\x20-\x7e]/g, (c) => { const k = c.charCodeAt(0); return k < 256 ? "\\" + k.toString(8).padStart(3, "0") : "?"; }) + ")";
  function PdfWriter() {
    const parts = []; let len = 0; const offs = [];
    const w = (x) => { const b = typeof x === "string" ? latin1(x) : x; parts.push(b); len += b.length; };
    w("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    return {
      obj(n, body, stream) { offs[n] = len; w(`${n} 0 obj\n`); w(body); if (stream) { w("\nstream\n"); w(stream); w("\nendstream"); } w("\nendobj\n"); },
      finish(root, info) {
        const xref = len, n = offs.length;
        let x = `xref\n0 ${n}\n0000000000 65535 f \n`;
        for (let i = 1; i < n; i++) x += String(offs[i] || 0).padStart(10, "0") + " 00000 n \n";
        w(x + `trailer\n<< /Size ${n} /Root ${root} 0 R${info ? ` /Info ${info} 0 R` : ""} >>\nstartxref\n${xref}\n%%EOF\n`);
        return new Blob(parts, { type: "application/pdf" });
      },
    };
  }
  async function buildScanPdf(pages, title) {
    const pw = PdfWriter(), kids = [];
    let n = 4;
    for (const pg of pages) {
      const jpg = new Uint8Array(await pg.jpeg.arrayBuffer());
      const land = pg.w > pg.h, PW = land ? 842 : 595, PH = land ? 595 : 842;
      const s = Math.min(PW / pg.w, PH / pg.h), iw = pg.w * s, ih = pg.h * s, x = (PW - iw) / 2, y = (PH - ih) / 2;
      const pageN = n++, imgN = n++, cN = n++;
      const content = `q ${iw.toFixed(2)} 0 0 ${ih.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im0 Do Q`;
      pw.obj(imgN, `<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>`, jpg);
      pw.obj(cN, `<< /Length ${content.length} >>`, content);
      pw.obj(pageN, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 ${imgN} 0 R >> >> /Contents ${cN} 0 R >>`);
      kids.push(pageN);
    }
    pw.obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    pw.obj(2, `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => k + " 0 R").join(" ")}] >>`);
    pw.obj(3, `<< /Title ${pdfStr(title)} /Producer (DigiScan ${VERSION}) >>`);
    return pw.finish(1, 3);
  }
  /** Hülle: Hinweisseite + Chiffrat in einem eigenen Stream */
  function buildEnvelope(headerLine, ct) {
    const pw = PdfWriter();
    const lines = [
      ["F2", 20, "Verschlüsselter DigiScan-Scan"],
      ["F1", 12, "Diese Datei enthält ein verschlüsseltes Dokument für DigiPA oder DigiFleet."],
      ["F1", 12, "Sie lässt sich nur dort öffnen (Eingang)."],
      ["F1", 12, "Bitte in den Ordner „eingang“ des DigiPA-Datenordners legen."],
    ].map(([f, s, t]) => [f, s, t.replace(/„|“/g, '"')]);
    let y = 760, content = "0 0 0 rg\n";
    for (const [f, s, t] of lines) { content += `BT /${f} ${s} Tf 56 ${y} Td ${pdfStr(t)} Tj ET\n`; y -= s === 20 ? 36 : 20; }
    content += "1 0.8 0 rg 56 790 483 6 re f\n";
    const data = new Uint8Array(enc.encode("DPSCAN1\n" + headerLine + "\n").length + ct.length);
    const head = enc.encode("DPSCAN1\n" + headerLine + "\n"); data.set(head); data.set(ct, head.length);
    pw.obj(1, "<< /Type /Catalog /Pages 2 0 R /DigiPAScan 7 0 R >>");
    pw.obj(2, "<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
    pw.obj(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>");
    pw.obj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    pw.obj(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    pw.obj(6, `<< /Length ${content.length} >>`, content);
    pw.obj(7, `<< /Type /DigiPAScan /Length ${data.length} >>`, data);
    pw.obj(8, `<< /Title (DigiScan, verschluesselt) /Producer (DigiScan ${VERSION}) >>`);
    return pw.finish(1, 8);
  }

  /* ================================================================== */
  /* Verschlüsseln (ECDH P-256 + HKDF-SHA-256 + AES-256-GCM)             */
  /* ================================================================== */
  async function encryptForDigiPA(pubB64, kid, meta, pdfBytes) {
    const pub = await crypto.subtle.importKey("raw", b64d(pubB64), { name: "ECDH", namedCurve: "P-256" }, false, []);
    const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, eph.privateKey, 256);
    const epk = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const hk = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode("DigiPA-Scan v1") }, hk, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const m = enc.encode(JSON.stringify(meta));
    const plain = new Uint8Array(4 + m.length + pdfBytes.length);
    new DataView(plain.buffer).setUint32(0, m.length); plain.set(m, 4); plain.set(pdfBytes, 4 + m.length);
    const n = plain.length + 16;
    const header = JSON.stringify({ v: 1, kid, epk: b64e(epk), salt: b64e(salt), iv: b64e(iv), n });
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(header) }, key, plain));
    plain.fill(0);
    return { header, ct };
  }

  async function viewEncrypt() {
    app.innerHTML = `<div class="busy"><div class="spinner"></div><p>PDF wird erstellt und verschlüsselt …</p></div>`;
    try {
      const fz = state.ziel === "fahrzeug", p = state.person, v = state.fahrzeug, name = (state.name || "").trim() || defaultName();
      const pdf = new Uint8Array(await (await buildScanPdf(state.pages, name)).arrayBuffer());
      const now = new Date();
      const basis = { f: "digipa-scan", v: 1, kategorie: state.kategorie, name, seiten: state.pages.length, erstellt: now.toISOString(), von: state.von, app: VERSION };
      const meta = fz ? { ...basis, ziel: "fahrzeug", fid: v.id, kennzeichen: v.kz, typ: v.typ } : { ...basis, ziel: "person", pnr: p.pnr, person: `${p.nachname}, ${p.vorname}` };
      const { header, ct } = await encryptForDigiPA(state.kopplung.pub, state.kopplung.kid, meta, pdf);
      pdf.fill(0);
      const blob = buildEnvelope(header, ct);
      const rnd = Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) => b.toString(16).padStart(2, "0")).join("");
      const fname = `${fz ? "DigiScan-Fz" : "DigiScan-PA"}_${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}_${rnd}.pdf`;
      const item = { id: fname, name: fname, created: now.toISOString(), blob, info: fz ? `${v.kz} · ${name}` : `${p.nachname}, ${p.vorname} · ${name}` };
      await DB.putAusgang(item);
      state.pages = []; state.person = null; state.fahrzeug = null; state.name = "";
      viewDone(item);
    } catch (e) {
      console.error(e);
      app.innerHTML = `<section class="panel"><div class="notice error">${icon("alert")}<div><strong>Das hat nicht geklappt</strong><p>${esc(e.message || e)}</p></div></div><button class="btn btn-secondary btn-block" id="errBack" type="button">Zurück</button></section>`;
      $("#errBack").onclick = () => viewAssign();
    }
  }

  /** Kurze Anleitung zum Ablegen, je nach Handy. */
  const ablageHilfe = () => isIOS ? `
      <ol class="steps"><li><span>Im Teilen-Menü <strong>„In Dateien sichern“</strong> wählen.</span></li>
      <li><span>Beim ersten Mal: <strong>OneDrive</strong> › DigiPA-Datenordner › <strong>eingang</strong>. Danach ist der Ordner schon gewählt.</span></li>
      <li><span><strong>Sichern</strong> tippen. Fertig.</span></li></ol>
      <p class="muted">Noch schneller mit einem Kurzbefehl, der immer in „eingang“ speichert: In der App <strong>Kurzbefehle</strong> einen neuen Kurzbefehl anlegen, Aktion <strong>„Datei sichern“</strong> hinzufügen, „Fragen, wo gesichert werden soll“ ausschalten und als Ziel OneDrive › DigiPA-Datenordner › eingang wählen. In den Details „Im Teilen-Menü anzeigen“ einschalten und ihn „DigiPA ablegen“ nennen. Danach im Teilen-Menü einfach „DigiPA ablegen“ tippen.</p>` : `
      <ol class="steps"><li><span>Im Teilen-Menü <strong>OneDrive</strong> wählen.</span></li>
      <li><span>Ordner wählen: DigiPA-Datenordner › <strong>eingang</strong>, dann <strong>Hochladen</strong> bzw. das Häkchen.</span></li></ol>
      <p class="muted">Tipp: OneDrive im Teilen-Menü lange drücken und anheften, dann steht es immer vorne.</p>`;

  function viewDone(item) {
    window.scrollTo(0, 0);
    app.innerHTML = `
      <section class="panel">
        <div class="notice ok">${icon("lock")}<div><strong>Verschlüsselt und bereit</strong><p>${esc(item.info)}</p></div></div>
        <div class="stack">
          <button class="btn btn-primary btn-block" id="send" type="button">${icon("share")}Jetzt senden</button>
          <button class="btn btn-secondary btn-block" id="more" type="button">${icon("camera")}Noch ein Dokument scannen</button>
        </div>
        <p class="muted" style="margin-top:.75rem">Mehrere Dokumente? Erst alle scannen, dann auf der Startseite mit <strong>Alle senden</strong> in einem Rutsch ablegen.</p>
      </section>`;
    $("#send").onclick = async () => { if (await sendItems([item])) viewHome(); };
    $("#more").onclick = () => { state.pages = []; state.person = null; state.name = ""; viewLive(); };
  }
  /** Scans über das Teilen-Menü ablegen. Beim ersten Mal kurze Anleitung. Danach gelten sie als gesendet
   *  (7 Tage zum erneuten Senden auf dem Handy, dann automatisch entfernt). */
  async function sendItems(items) {
    if (!items.length) return false;
    if (!(await DB.get("hilfeGesehen"))) {
      const r = await dialog({ title: "So legen Sie Scans ab", body: ablageHilfe() + `<p class="muted">Diese Hilfe steht auch unter „Datenschutz und Hilfe“.</p>`, confirm: "Verstanden, senden", cancel: "Abbrechen" });
      if (r !== "ok") return false;
      await DB.set("hilfeGesehen", true);
    }
    const files = items.map((x) => new File([x.blob], x.name, { type: "application/pdf" }));
    let ok = false;
    if (window.DigiPAAndroid) {
      // Android-App: Dateien an die App geben, die öffnet das normale Teilen-Menü.
      const b64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
      const liste = await Promise.all(items.map(async (x) => ({ name: x.name, b64: await b64(x.blob) })));
      window.DigiPAAndroid.shareFiles(JSON.stringify(liste)); ok = true;
    } else if (navigator.canShare && navigator.canShare({ files })) {
      try { await navigator.share({ files }); ok = true; }
      catch (e) { if (e.name === "AbortError") return false; toast("Teilen ging nicht: " + e.message, "alert"); }
    } else toast("Teilen wird hier nicht unterstützt. Die Dateien werden gespeichert.", "info");
    if (!ok) { items.forEach((x) => saveBlob(x.blob, x.name)); ok = true; }
    const now = new Date().toISOString();
    for (const x of items) await DB.putAusgang({ ...x, gesendet: now });
    toast(items.length === 1 ? "Gesendet" : `${items.length} Scans gesendet`);
    return true;
  }
  function saveBlob(blob, name) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  /* ================================================================== */
  /* Start, Offline, Updates                                              */
  /* ================================================================== */
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").then((reg) => {
      const ask = (w) => {
        const b = $("#banner"); b.hidden = false;
        b.innerHTML = `<span>Neue Version von DigiScan ist da.</span><button class="btn btn-secondary btn-sm" id="upd" type="button">Neu laden</button>`;
        $("#upd").onclick = () => { w.postMessage("skipWaiting"); };
      };
      if (reg.waiting && navigator.serviceWorker.controller) ask(reg.waiting);
      reg.addEventListener("updatefound", () => { const w = reg.installing; w && w.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) ask(w); }); });
      setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
    }).catch(() => {});
    // Nur nach einem Update neu laden, nicht beim allerersten Besuch.
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  }
  if (location.hostname.endsWith("netlify.app")) document.body.classList.add("nl-badge");
  /* Die App ist umgezogen. Unter der alten Adresse einen Hinweis zeigen (Daten bleiben hier, bis man sie löscht). */
  const NEUE_ADRESSE = "https://digipa-scan.netlify.app/";
  if (location.hostname.endsWith("github.io")) {
    const b = $("#banner"); b.hidden = false; b.classList.add("umzug");
    b.innerHTML = `<span><strong>DigiScan hat eine neue Adresse.</strong> Offene Scans erst hier senden, dann die neue Adresse öffnen, zum Home-Bildschirm hinzufügen und neu koppeln.</span><a class="btn btn-primary btn-sm" href="${NEUE_ADRESSE}">Neue Adresse öffnen</a>`;
  }
  /* Zurück-Taste der Android-App: true = in der App erledigt, false = App schließen. */
  window.digipaBack = () => {
    const d = $("#dlg"); if (d && d.open) { d.close("cancel"); return true; }
    if (app.querySelector(".busy")) return true;
    for (const sel of ["#lDone", "#back", "#aBack", "#errBack", "#aboutBack", "#qrBack", "#pgCancel"]) { const b = $(sel); if (b) { b.click(); return true; } }
    if ($("#send")) { viewHome(); return true; }
    return false;
  };
  window.addEventListener("pagehide", stopCam);
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopCam(); });

  (async function init() {
    if (!window.crypto || !crypto.subtle || typeof DecompressionStream === "undefined") {
      app.innerHTML = `<section class="panel"><div class="notice error">${icon("alert")}<p>Dieser Browser ist zu alt für DigiScan. Bitte das Handy aktualisieren (Android: Chrome, iPhone: iOS 16.4 oder neuer).</p></div></section>`;
      return;
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    state.kopplung = await DB.get("kopplung") || null;
    state.von = await DB.get("von") || "";
    state.ziel = (await DB.get("ziel")) === "fahrzeug" ? "fahrzeug" : "person";
    viewHome();
  })();

  // Für Tests
  window.DigiPAScan = { qrTeil, encryptForDigiPA, buildScanPdf, buildEnvelope, sq2quad, detectCorners, findQuad };
})();
