// Spricht über die WebView-Entwicklerschnittstelle mit der App und prüft das Wichtigste.
const pages = await (await fetch("http://127.0.0.1:9222/json")).json();
const page = pages.find((p) => p.type === "page") || pages[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const waiting = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } });
const ev = (expression) => new Promise((res) => { const i = ++id; waiting.set(i, res); ws.send(JSON.stringify({ id: i, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); }).then((d) => d.result && d.result.result ? d.result.result.value : d);
const out = {};
out.seite = await ev(`({ url: location.href, titel: document.title, version: document.querySelector('meta[name="digipa-scan-version"]').content, bruecke: typeof window.DigiPAAndroid, zurueck: typeof window.digipaBack, text: document.querySelector("#app").innerText.slice(0, 200) })`);
out.kamera = await ev(`navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { const n = s.getVideoTracks().length; s.getTracks().forEach((t) => t.stop()); return "ok, Spuren: " + n; }).catch((e) => "Fehler: " + e.name + " " + e.message)`);
out.teilen = await ev(`(() => { window.DigiPAAndroid.shareFiles(JSON.stringify([{ name: "Test.pdf", b64: btoa("%PDF-1.4\\n%%EOF") }])); return "aufgerufen"; })()`);
console.log(JSON.stringify(out, null, 2));
ws.close();
