// ロボ組み立てナビ — ブラウザ側
import { GoogleGenAI, Modality } from "https://cdn.jsdelivr.net/npm/@google/genai@3.7.0/+esm";

const $ = (id) => document.getElementById(id);
const el = {
  guideSelect: $("guideSelect"), guideFile: $("guideFile"), video: $("video"), status: $("status"),
  mic: $("mic").firstElementChild, cameraSelect: $("cameraSelect"), startBtn: $("startBtn"), stopBtn: $("stopBtn"),
  log: $("log"), progressBar: $("progressBar"), stepCard: $("stepCard"), powerBox: $("powerBox"),
  powerChecks: $("powerChecks"), checkResult: $("checkResult"), prevBtn: $("prevBtn"), checkBtn: $("checkBtn"),
  nextBtn: $("nextBtn"), partsList: $("partsList"), stepList: $("stepList"), canvas: $("frameCanvas"),
};

const DEFAULT_POWER_CHECKS = [
  "電池（バッテリー）の＋と－の向きが、手順書・基板の表示どおりになっている",
  "むき出しの金属や配線どうしが触れていない（ショートしていない）",
  "電源スイッチがOFFの状態から始める",
];

// ---------- 状態 ----------
const state = {
  guides: [],          // {label, guide}
  guide: null,
  step: 0,
  done: new Set(),
  powerOk: {},         // stepIndex -> [bool]
  running: false,
  session: null,
  stream: null,
  frameTimer: null,
  audioIn: null,       // {ctx, node, src}
  audioOut: null,      // {ctx, next, sources:Set}
  checking: false,
  closingByUser: false,
  reconnects: 0,
};

// ---------- ログ ----------
let liveLine = { you: null, ai: null };
function log(kind, text, append = false) {
  if (append && liveLine[kind]) {
    liveLine[kind].textContent += text;
  } else {
    const p = document.createElement("p");
    p.className = kind;
    p.textContent = (kind === "you" ? "あなた：" : kind === "ai" ? "AI：" : "") + text;
    el.log.appendChild(p);
    if (kind === "you" || kind === "ai") liveLine[kind] = p;
  }
  el.log.scrollTop = el.log.scrollHeight;
}
function endLines() { liveLine = { you: null, ai: null }; }
function setStatus(text, cls) { el.status.textContent = text; el.status.className = "status " + cls; }

// ---------- 手順書 ----------
async function loadGuides() {
  try {
    const list = await (await fetch("guides/index.json")).json();
    for (const item of list) {
      const g = await (await fetch("guides/" + item.file)).json();
      state.guides.push({ label: item.label || g.title, guide: g });
    }
  } catch (e) {
    log("sys", "手順書の読み込みに失敗しました：" + e.message);
  }
  renderGuideSelect();
  if (state.guides.length) selectGuide(0);
}
function renderGuideSelect() {
  el.guideSelect.innerHTML = "";
  state.guides.forEach((g, i) => {
    const o = document.createElement("option");
    o.value = i; o.textContent = g.label;
    el.guideSelect.appendChild(o);
  });
}
function basicValidate(g) {
  if (!g || typeof g.title !== "string" || !Array.isArray(g.steps) || !g.steps.length) return "title と steps が必要です";
  for (const [i, s] of g.steps.entries()) if (!s.title || !s.instruction) return `手順${i + 1} に title と instruction が必要です`;
  return null;
}
function selectGuide(i) {
  state.guide = state.guides[i].guide;
  state.step = 0; state.done = new Set(); state.powerOk = {};
  el.guideSelect.value = i;
  el.partsList.innerHTML = "";
  for (const p of state.guide.parts || []) {
    const li = document.createElement("li");
    li.textContent = p.name + (p.qty ? ` ×${p.qty}` : "");
    el.partsList.appendChild(li);
  }
  render();
}
el.guideSelect.onchange = () => {
  if (state.running) { alert("終わってから切り替えてください"); el.guideSelect.value = state.guides.findIndex((g) => g.guide === state.guide); return; }
  selectGuide(+el.guideSelect.value);
};
el.guideFile.onchange = async () => {
  const f = el.guideFile.files[0];
  if (!f) return;
  try {
    const g = JSON.parse(await f.text());
    const err = basicValidate(g);
    if (err) throw new Error(err);
    state.guides.push({ label: "読込：" + g.title, guide: g });
    renderGuideSelect();
    if (!state.running) selectGuide(state.guides.length - 1);
  } catch (e) {
    alert("手順書を読み込めませんでした：" + e.message);
  }
  el.guideFile.value = "";
};

// ---------- 手順の表示 ----------
function powerChecksFor(i) { const s = state.guide.steps[i]; return s.power_checks?.length ? s.power_checks : DEFAULT_POWER_CHECKS; }
function powerConfirmed(i) {
  const s = state.guide.steps[i];
  if (!s.power) return true;
  const arr = state.powerOk[i] || [];
  return powerChecksFor(i).every((_, k) => arr[k]);
}
function render() {
  const g = state.guide, i = state.step, s = g.steps[i];
  el.progressBar.style.width = `${((i + 1) / g.steps.length) * 100}%`;
  el.stepCard.innerHTML = "";
  const add = (tag, cls, text) => { if (!text) return; const e = document.createElement(tag); e.className = cls; e.textContent = text; el.stepCard.appendChild(e); };
  add("div", "num", `手順 ${i + 1} / ${g.steps.length}`);
  add("h2", "", s.title);
  add("p", "instruction", s.instruction);
  add("p", "check", s.check ? "できた状態：" + s.check : "");
  add("p", "caution", s.caution ? "⚠ " + s.caution : "");
  if (s.video && /^https:\/\//.test(s.video)) {
    const a = document.createElement("a");
    a.href = s.video; a.target = "_blank"; a.rel = "noopener"; a.className = "video-link";
    a.textContent = "▶ この手順の公式動画を見る";
    el.stepCard.appendChild(a);
  }

  el.powerBox.hidden = !s.power;
  if (s.power) {
    el.powerChecks.innerHTML = "";
    powerChecksFor(i).forEach((text, k) => {
      const lab = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.checked = !!(state.powerOk[i] || [])[k];
      cb.onchange = () => { (state.powerOk[i] ||= [])[k] = cb.checked; renderButtons(); };
      lab.append(cb, document.createTextNode(text));
      el.powerChecks.appendChild(lab);
    });
  }
  el.checkResult.hidden = true;

  el.stepList.innerHTML = "";
  g.steps.forEach((st, k) => {
    const li = document.createElement("li");
    li.textContent = st.title + (st.power ? " ⚡" : "");
    if (k === i) li.className = "current"; else if (state.done.has(k)) li.className = "done";
    li.onclick = () => userMove(k);
    el.stepList.appendChild(li);
  });
  renderButtons();
}
function renderButtons() {
  el.prevBtn.disabled = state.step === 0;
  el.nextBtn.disabled = state.step >= state.guide.steps.length - 1 || !powerConfirmed(state.step);
  el.nextBtn.textContent = !powerConfirmed(state.step) ? "画面の確認が必要" : "次へ →";
  el.checkBtn.disabled = !state.stream || state.checking;
}

// ---------- 手順の移動（AIからもボタンからも、ここを通る） ----------
function stepInfo(i) {
  const s = state.guide.steps[i];
  return { step_number: i + 1, total: state.guide.steps.length, title: s.title, instruction: s.instruction, check: s.check || "", caution: s.caution || "", power: !!s.power };
}
function moveTo(i) {
  const n = state.guide.steps.length;
  if (i < 0 || i >= n) return { status: "blocked", reason: `手順は1〜${n}です` };
  if (i > state.step) {
    for (let k = state.step; k < i; k++) {
      if (!powerConfirmed(k)) {
        state.step = k; render();
        return { status: "blocked", reason: `手順${k + 1}は電源に関わるので、ユーザーが画面のチェック項目を全部確認するまで進めません`, current: stepInfo(k) };
      }
    }
    for (let k = state.step; k < i; k++) state.done.add(k);
  }
  state.step = i;
  render();
  if (i === n - 1 && state.done.size >= n - 1) { /* 最後の手順 */ }
  return { status: "ok", current: stepInfo(i), is_last: i === n - 1 };
}
// ボタンで動かしたときは、AIにも知らせる
function userMove(i) {
  const r = moveTo(i);
  if (r.status !== "ok") { alert(r.reason); return; }
  tellAI(`（ユーザーが画面で手順${i + 1}「${state.guide.steps[i].title}」に移動しました。この手順を短く説明してください）`);
}
el.prevBtn.onclick = () => userMove(state.step - 1);
el.nextBtn.onclick = () => userMove(state.step + 1);
el.checkBtn.onclick = async () => {
  const r = await runCheck();
  if (r && state.session) tellAI(`（ユーザーが画面で確認ボタンを押しました。結果：${r.result} / ${r.summary}${r.fix ? " / 直し方：" + r.fix : ""}。短く伝えてください）`);
};
function tellAI(text) {
  if (!state.session) return;
  try { state.session.sendRealtimeInput({ text }); } catch (e) { console.warn(e); }
}

// ---------- サーバーへの送信（合言葉つき） ----------
function getPasscode() { try { return localStorage.getItem("robo-navi-passcode") || ""; } catch { return ""; } }
function setPasscode(v) { try { localStorage.setItem("robo-navi-passcode", v); } catch {} }
async function api(path, body, retried = false) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-app-passcode": getPasscode() },
    body: JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && !retried) {
    const v = prompt("合言葉を入力してください");
    if (v) { setPasscode(v.trim()); return api(path, body, true); }
  }
  if (!res.ok) throw new Error(data.error || `エラー ${res.status}`);
  return data;
}

// ---------- 高画質チェック ----------
function capture(maxSide, quality, square) {
  const v = el.video, c = el.canvas;
  const vw = v.videoWidth, vh = v.videoHeight;
  if (!vw) return null;
  if (square) {
    // Live 用：768x768 に収める（余白は黒）
    c.width = c.height = maxSide;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, maxSide, maxSide);
    const sc = Math.min(maxSide / vw, maxSide / vh);
    const w = vw * sc, h = vh * sc;
    ctx.drawImage(v, (maxSide - w) / 2, (maxSide - h) / 2, w, h);
  } else {
    const sc = Math.min(1, maxSide / Math.max(vw, vh));
    c.width = Math.round(vw * sc); c.height = Math.round(vh * sc);
    c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
  }
  return c.toDataURL("image/jpeg", quality).split(",")[1];
}
async function runCheck() {
  if (state.checking) return { result: "unsure", summary: "いまチェック中です" };
  const img = capture(1600, 0.85, false);
  if (!img) return { result: "unsure", summary: "カメラの映像がありません" };
  state.checking = true; renderButtons();
  el.checkResult.hidden = false; el.checkResult.className = "check-result"; el.checkResult.textContent = "高画質の写真でチェック中…";
  try {
    const r = await api("/api/check", { guide: state.guide, stepIndex: state.step, imageBase64: img });
    showCheck(r);
    return r;
  } catch (e) {
    el.checkResult.className = "check-result ng";
    el.checkResult.textContent = "チェックできませんでした：" + e.message;
    return { result: "unsure", summary: "チェックに失敗しました" };
  } finally {
    state.checking = false; renderButtons();
  }
}
function showCheck(r) {
  const label = { ok: "✓ できています", ng: "✗ 直すところがあります", unsure: "？ 写真では判断できません" }[r.result] || r.result;
  el.checkResult.className = "check-result " + r.result;
  el.checkResult.innerHTML = "";
  const head = document.createElement("div"); head.className = "head"; head.textContent = `${label} — ${r.summary || ""}`;
  el.checkResult.appendChild(head);
  if (r.problems?.length) {
    const ul = document.createElement("ul");
    for (const p of r.problems) { const li = document.createElement("li"); li.textContent = p; ul.appendChild(li); }
    el.checkResult.appendChild(ul);
  }
  for (const [k, pre] of [["fix", "直し方："], ["retake_tip", "撮り直し方："]]) {
    if (r[k]) { const p = document.createElement("p"); p.className = "sub"; p.textContent = pre + r[k]; el.checkResult.appendChild(p); }
  }
  if (state.guide.steps[state.step].power && r.result === "ok") {
    const p = document.createElement("p"); p.className = "sub"; p.textContent = "⚡ 電源の前は、AIの結果に関係なく画面のチェック項目を自分の目で確認してください。";
    el.checkResult.appendChild(p);
  }
}

// ---------- AIからの関数呼び出し ----------
async function handleToolCall(toolCall) {
  const functionResponses = [];
  for (const fc of toolCall.functionCalls || []) {
    let result;
    try {
      if (fc.name === "next_step") result = moveTo(state.step + 1);
      else if (fc.name === "previous_step") result = moveTo(state.step - 1);
      else if (fc.name === "go_to_step") result = moveTo((fc.args?.step_number | 0) - 1);
      else if (fc.name === "check_current_step") result = await runCheck();
      else result = { status: "error", reason: "知らない関数です" };
    } catch (e) {
      result = { status: "error", reason: e.message };
    }
    log("sys", `［${fc.name}］${result.status || result.result || ""}`);
    functionResponses.push({ id: fc.id, name: fc.name, response: { result } });
  }
  state.session?.sendToolResponse({ functionResponses });
}

// ---------- 音声の再生（24kHz PCM） ----------
function playPcm(b64) {
  const out = state.audioOut;
  if (!out) return;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  const buf = out.ctx.createBuffer(1, pcm.length, 24000);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
  const src = out.ctx.createBufferSource();
  src.buffer = buf; src.connect(out.ctx.destination);
  const t = Math.max(out.ctx.currentTime + 0.02, out.next);
  src.start(t); out.next = t + buf.duration;
  out.sources.add(src); src.onended = () => out.sources.delete(src);
}
function stopPlayback() {
  const out = state.audioOut;
  if (!out) return;
  for (const s of out.sources) { try { s.stop(); } catch {} }
  out.sources.clear(); out.next = 0;
}

// ---------- Live からのメッセージ ----------
function onMessage(m) {
  if (m.toolCall) { handleToolCall(m.toolCall); return; }
  const sc = m.serverContent;
  if (!sc) return;
  if (sc.interrupted) { stopPlayback(); endLines(); }
  for (const part of sc.modelTurn?.parts || []) {
    if (part.inlineData?.data) playPcm(part.inlineData.data);
  }
  if (sc.inputTranscription?.text) log("you", sc.inputTranscription.text, true);
  if (sc.outputTranscription?.text) log("ai", sc.outputTranscription.text, true);
  if (sc.turnComplete) endLines();
}

// ---------- 開始・終了 ----------
async function listCameras() {
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
  const cur = el.cameraSelect.value;
  el.cameraSelect.innerHTML = "";
  devs.forEach((d, i) => { const o = document.createElement("option"); o.value = d.deviceId; o.textContent = d.label || `カメラ${i + 1}`; el.cameraSelect.appendChild(o); });
  if (cur) el.cameraSelect.value = cur;
}
el.cameraSelect.onchange = async () => {
  if (!state.stream) return;
  const old = state.stream.getVideoTracks()[0];
  const s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: el.cameraSelect.value }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
  const t = s.getVideoTracks()[0];
  state.stream.removeTrack(old); old.stop(); state.stream.addTrack(t);
  el.video.srcObject = state.stream;
};

async function connectLive() {
  setStatus("接続中…", "busy");
  const tk = await api("/api/token", { guide: state.guide });

  const ai = new GoogleGenAI({ apiKey: tk.token, httpOptions: { apiVersion: "v1alpha" } });
  state.session = await ai.live.connect({
    model: tk.model,
    config: { responseModalities: [Modality.AUDIO] },
    callbacks: {
      onopen: () => setStatus("接続中（話しかけてOK）", "on"),
      onmessage: onMessage,
      onerror: (e) => { log("sys", "エラー：" + (e.message || e)); },
      onclose: (e) => onLiveClose(e),
    },
  });
  setStatus("接続中（話しかけてOK）", "on");
}
async function onLiveClose(e) {
  state.session = null;
  if (state.closingByUser || !state.running) return;
  // 接続は10分ほどで切れることがあるので、自動でつなぎ直す
  if (state.reconnects >= 5) { setStatus("切断されました", "err"); log("sys", "接続が切れました。「おわる」→「はじめる」でつなぎ直してください。"); return; }
  state.reconnects++;
  log("sys", "接続が切れたので、つなぎ直します…" + (e?.reason ? `（${e.reason}）` : ""));
  try {
    await connectLive();
    tellAI(`（再接続しました。あいさつは不要です。今は手順${state.step + 1}「${state.guide.steps[state.step].title}」の途中です。「続きからどうぞ」とだけ言ってください）`);
  } catch (err) {
    setStatus("切断されました", "err"); log("sys", "つなぎ直せませんでした：" + err.message);
  }
}

el.startBtn.onclick = async () => {
  if (!state.guide) return alert("手順書を選んでください");
  el.startBtn.disabled = true;
  state.closingByUser = false; state.reconnects = 0;
  try {
    const camId = el.cameraSelect.value;
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: camId ? { deviceId: { exact: camId }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    el.video.srcObject = state.stream;
    await listCameras();

    // 音声の出力
    const outCtx = new AudioContext({ sampleRate: 24000 });
    state.audioOut = { ctx: outCtx, next: 0, sources: new Set() };

    // 音声の入力
    const inCtx = new AudioContext();
    await inCtx.audioWorklet.addModule("pcm-recorder.js");
    const src = inCtx.createMediaStreamSource(state.stream);
    const node = new AudioWorkletNode(inCtx, "pcm-recorder");
    src.connect(node);
    state.audioIn = { ctx: inCtx, node, src };

    state.running = true;
    await connectLive();

    node.port.onmessage = ({ data }) => {
      el.mic.style.width = Math.min(100, data.peak * 300) + "%";
      if (!state.session) return;
      const b = new Uint8Array(data.pcm); let s = "";
      for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      state.session.sendRealtimeInput({ audio: { data: btoa(s), mimeType: "audio/pcm;rate=16000" } });
    };

    // 映像：1秒に1枚、768x768
    state.frameTimer = setInterval(() => {
      if (!state.session) return;
      const img = capture(768, 0.7, true);
      if (img) state.session.sendRealtimeInput({ video: { data: img, mimeType: "image/jpeg" } });
    }, 1000);

    tellAI(`（開始しました。今は手順${state.step + 1}です）`);
    el.stopBtn.disabled = false;
    renderButtons();
  } catch (e) {
    log("sys", "開始できませんでした：" + e.message);
    setStatus("エラー", "err");
    await stop();
  }
};

async function stop() {
  state.closingByUser = true; state.running = false;
  clearInterval(state.frameTimer); state.frameTimer = null;
  try { state.session?.close(); } catch {}
  state.session = null;
  stopPlayback();
  try { await state.audioIn?.ctx.close(); } catch {}
  try { await state.audioOut?.ctx.close(); } catch {}
  state.audioIn = state.audioOut = null;
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null; el.video.srcObject = null;
  el.mic.style.width = "0";
  if (!el.status.classList.contains("err")) setStatus("未接続", "off");
  el.startBtn.disabled = false; el.stopBtn.disabled = true;
  renderButtons();
}
el.stopBtn.onclick = stop;

// ---------- 起動 ----------
navigator.mediaDevices?.enumerateDevices && listCameras().catch(() => {});
loadGuides();
