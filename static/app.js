const $ = (id) => document.getElementById(id);

const log = $("log");
const logEmpty = $("log-empty");
const form = $("chat-form");
const input = $("input");
const sendBtn = $("send");
const micBtn = $("mic-btn");
const stopBtn = $("stop-btn");
const orbHit = $("orb-hit");
const headphonesBtn = $("headphones-btn");
const transcriptBtn = $("transcript-btn");
const drawerClose = $("drawer-close");
const drawer = $("drawer");
const scrim = $("scrim");
const stateLabel = $("state-label");
const quipEl = $("quip");
const headline = $("headline");
const captionWho = headline.querySelector(".caption-who");
const captionText = headline.querySelector(".caption-text");
const orbMicLabel = $("orb-mic-label");
const connText = $("conn-text");
const timerEl = $("timer");
const toastEl = $("toast");

// ---------- Personality copy ----------

const LABELS = {
  idle: "Ready",
  listening: "Listening",
  thinking: "Processing",
  speaking: "Responding",
  offline: "Offline",
};

const INTRO = "Hi, I'm lemony. I roast because I care.";

const QUIPS = {
  idle: [
    "Oh. It's you again.",
    "Hello, human.",
    "Ready when you are. Unfortunately.",
    "I was having a lovely silence.",
  ],
  listening: [
    "Listening… against my better judgment.",
    "Go ahead, I'm all ears. Metaphorically.",
    "Take your time. I have literally nothing else.",
    "Speak clearly. I'm judging the grammar too.",
  ],
  thinking: [
    "Thinking. One of us has to.",
    "Processing your… question.",
    "Consulting my vast disappointment.",
    "Lowering my expectations to match yours.",
  ],
  speaking: [
    "Brace yourself.",
    "Wisdom incoming. Try to keep up.",
    "You asked for this.",
  ],
  offline: [
    "Lost the connection. Finally, some peace.",
    "Reconnecting. Not that I missed you.",
  ],
};

const GOODBYE_RE = /\b(good\s?bye|bye(\s?bye)?|see\s?you(\s?later)?|that'?s all|talk to you later)\b[\s.!]*$/i;

// ---------- Orb (loaded lazily so a CDN/WebGL failure never breaks the app) ----------

let orb = null;
let level = 0; // 0..1, mic level while listening, AI voice level while speaking

import("./orb.js")
  .then((m) => {
    orb = m.createOrb($("orb-canvas"), { getLevel: () => level, getSpectrum });
    orb.setState(document.body.dataset.state);
  })
  .catch((err) => console.warn("Orb failed to load:", err));

// ---------- Small UI helpers ----------

let toastTimer = null;
function toast(text, ms = 3200) {
  toastEl.textContent = text;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), ms);
}

// The big headline shows the greeting when nothing is happening, and doubles
// as live captions (what you said, then lemony's reply) during a conversation.
let captionTimer = null;
let swapTimer = null;

function renderHeadline(text, who) {
  headline.dataset.who = who;
  captionWho.textContent = who === "user" ? "You" : who === "ai" ? "lemony" : "";
  captionText.textContent = text.length > 200 ? "…" + text.slice(-200) : text;
}

function setHeadline(text, who) {
  clearTimeout(swapTimer);
  if (headline.dataset.who === who) {
    headline.classList.remove("swap");
    renderHeadline(text, who);
    return;
  }
  headline.classList.add("swap");
  swapTimer = setTimeout(() => {
    renderHeadline(text, who);
    headline.classList.remove("swap");
  }, 300);
}

function showCaption(text, who) {
  clearTimeout(captionTimer);
  setHeadline(text, who);
}

function hideCaptionSoon(ms = 5000) {
  clearTimeout(captionTimer);
  captionTimer = setTimeout(() => {
    setHeadline(INTRO, "greeting");
  }, ms);
}

function addMessage(role, text) {
  logEmpty?.remove();
  const wrap = document.createElement("div");
  wrap.className = `msg ${role}`;
  if (role !== "system") {
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = role === "user" ? "You" : "lemony";
    wrap.appendChild(who);
  }
  const body = document.createElement("div");
  body.className = "body";
  body.textContent = text;
  wrap.appendChild(body);
  log.appendChild(wrap);
  log.scrollTop = log.scrollHeight;
  if (role === "ai" && !document.body.classList.contains("drawer-open")) {
    transcriptBtn.classList.add("has-unread");
  }
  return body;
}

function setDrawer(open) {
  document.body.classList.toggle("drawer-open", open);
  drawer.setAttribute("aria-hidden", String(!open));
  transcriptBtn.setAttribute("aria-expanded", String(open));
  if (open) {
    transcriptBtn.classList.remove("has-unread");
    log.scrollTop = log.scrollHeight;
  }
}

transcriptBtn.addEventListener("click", () => setDrawer(!document.body.classList.contains("drawer-open")));
drawerClose.addEventListener("click", () => setDrawer(false));
scrim.addEventListener("click", () => setDrawer(false));

// ---------- Session timer ----------

let timerStart = 0;
let timerInterval = null;

function startTimer() {
  timerStart = Date.now();
  timerEl.hidden = false;
  timerEl.textContent = "00:00";
  clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    const s = Math.floor((Date.now() - timerStart) / 1000);
    timerEl.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }, 1000);
}

function stopTimer() {
  clearInterval(timerInterval);
  timerEl.hidden = true;
}

// ---------- Status ----------

let connected = false;
let currentState = "idle";
let quipState = null;
let quipIndex = -1;

function rotateQuip(force = false) {
  const list = QUIPS[quipState] || QUIPS.idle;
  let next = Math.floor(Math.random() * list.length);
  if (list.length > 1 && next === quipIndex) next = (next + 1) % list.length;
  quipIndex = next;
  if (force) {
    quipEl.textContent = list[next];
    return;
  }
  quipEl.classList.add("swap");
  setTimeout(() => {
    quipEl.textContent = list[next];
    quipEl.classList.remove("swap");
  }, 350);
}
setInterval(() => rotateQuip(), 6000);

function setStatus(state) {
  currentState = state;
  const shown = connected ? state : "offline";
  document.body.dataset.state = shown;
  stateLabel.textContent = LABELS[shown];
  orb?.setState(shown);
  stopBtn.disabled = !(shown === "thinking" || shown === "speaking");
  orbMicLabel.textContent = shown === "offline" ? "Connecting" : "Tap to talk";
  if (shown !== quipState) {
    quipState = shown;
    rotateQuip();
  }
}

function micOn() {
  return mediaRecorder && mediaRecorder.state === "recording";
}

// What to show when the AI is doing nothing
function restingStatus() {
  return micOn() ? "listening" : "idle";
}

let currentAiLine = null;
let currentAiText = "";
let mediaRecorder = null;
let micStream = null;
let micSourceNode = null;
let aiBusy = false;        // true while the AI is replying (typed chat is locked)
let endAfterReply = false; // user said goodbye: hang up once the reply finishes

function setAiBusy(value) {
  aiBusy = value;
  sendBtn.disabled = value || !connected;
}

// ---------- Echo control (so the AI doesn't hear itself) ----------
// Speaker mode (default): mute the mic track while the AI is talking.
// A muted track still produces audio frames, but they are silence, so
// Deepgram keeps the connection alive and hears nothing.
// Headphones mode: the mic stays open, so you can interrupt by voice.

const ECHO_TAIL_MS = 700; // Keep muted a bit after playback to skip room echo
let replyDone = true;     // false while the server is still generating a reply
let unmuteTimer = null;
let micMuted = false;

let headphones = localStorage.getItem("sass-headphones") === "1";
const speakerMode = () => !headphones;

function renderHeadphones() {
  headphonesBtn.setAttribute("aria-pressed", String(headphones));
}
renderHeadphones();

function setMicMuted(muted) {
  micMuted = muted;
  if (!micStream) return;
  micStream.getAudioTracks().forEach((t) => (t.enabled = !muted));
}

function aiIsTalking() {
  return isPlaying || audioQueue.length > 0;
}

function maybeUnmute() {
  if (!speakerMode()) return;
  if (aiIsTalking() || !replyDone) return; // Still more speech coming
  clearTimeout(unmuteTimer);
  unmuteTimer = setTimeout(() => setMicMuted(false), ECHO_TAIL_MS);
}

headphonesBtn.addEventListener("click", () => {
  headphones = !headphones;
  localStorage.setItem("sass-headphones", headphones ? "1" : "0");
  renderHeadphones();
  toast(headphones
    ? "Headphones mode: talk over me to interrupt. Rude, but allowed."
    : "Speaker mode: I mute the mic while I talk. Use Space to interrupt.");
  clearTimeout(unmuteTimer);
  if (!speakerMode()) setMicMuted(false);       // Headphones: always listening
  else if (aiIsTalking()) setMicMuted(true);    // Back to speakers mid-speech
});

// ---------- Audio playback (Web Audio API queue) ----------
// Each sentence arrives as its own MP3 clip. The queue makes sure
// clips play strictly one after another, never overlapping.

const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
const outAnalyser = audioCtx.createAnalyser();
outAnalyser.fftSize = 512;
outAnalyser.connect(audioCtx.destination);
const micAnalyser = audioCtx.createAnalyser();
micAnalyser.fftSize = 512;

const audioQueue = [];
let isPlaying = false;
let currentSource = null;
let playbackGen = 0; // Bumped on every interrupt, so stale callbacks can detect they are outdated

// Browsers block audio until the user interacts with the page.
function unlockAudio() {
  if (audioCtx.state === "suspended") audioCtx.resume();
}

function finishIfEnding() {
  if (!endAfterReply || !replyDone || aiIsTalking()) return;
  endAfterReply = false;
  if (micOn()) stopMic();
  toast("Conversation ended. Try not to miss me.");
}

async function playNext() {
  if (audioQueue.length === 0) {
    isPlaying = false;
    // Queue empty: either the reply is over, or we are waiting for the next sentence
    setStatus(replyDone ? restingStatus() : "thinking");
    if (replyDone) hideCaptionSoon();
    maybeUnmute();
    finishIfEnding();
    return;
  }
  isPlaying = true;
  const gen = playbackGen;
  const rawBytes = audioQueue.shift();
  try {
    const decoded = await audioCtx.decodeAudioData(rawBytes);
    if (gen !== playbackGen) return; // Interrupted while decoding

    const source = audioCtx.createBufferSource();
    source.buffer = decoded;
    source.connect(outAnalyser);
    currentSource = source;
    source.onended = () => {
      if (gen !== playbackGen) return; // Stale: playback was interrupted
      currentSource = null;
      playNext();
    };
    source.start();
    setStatus("speaking");
  } catch (err) {
    console.error("Audio playback error:", err);
    if (gen === playbackGen) playNext(); // Skip the broken clip
  }
}

function enqueueAudio(arrayBuffer) {
  if (speakerMode()) {
    clearTimeout(unmuteTimer);
    setMicMuted(true); // AI is about to talk: stop listening
  }
  audioQueue.push(arrayBuffer);
  if (!isPlaying) playNext();
}

function stopAudioPlayback() {
  playbackGen++;          // Invalidate any pending decode/onended callbacks
  audioQueue.length = 0;  // Drop queued sentences
  if (currentSource) {
    try { currentSource.stop(); } catch (_) {}
    currentSource = null;
  }
  isPlaying = false;
  replyDone = true;
  endAfterReply = false;

  clearTimeout(unmuteTimer);
  setMicMuted(false);     // Interrupted: listen again immediately

  if (currentAiLine) {    // Mark the cut-off reply in the transcript
    currentAiLine.textContent += " …";
    currentAiLine = null;
  }
  hideCaptionSoon(1500);
  setAiBusy(false);
  setStatus(restingStatus());
}

// User-side interrupt: stop locally right away, then tell the server
function interruptAi() {
  stopAudioPlayback();
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "interrupt" }));
  }
}

stopBtn.addEventListener("click", () => {
  unlockAudio();
  interruptAi();
});

// ---------- Audio level (drives the orb and the mic ring) ----------

const freqBuf = new Uint8Array(outAnalyser.frequencyBinCount);
function getSpectrum() {
  if (isPlaying) outAnalyser.getByteFrequencyData(freqBuf);
  else if (micOn() && !micMuted) micAnalyser.getByteFrequencyData(freqBuf);
  else return null;
  return freqBuf;
}

const levelBuf = new Uint8Array(512);
function rms(analyser) {
  analyser.getByteTimeDomainData(levelBuf);
  let sum = 0;
  for (let i = 0; i < levelBuf.length; i++) {
    const v = (levelBuf[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / levelBuf.length);
}

function tickLevel() {
  let target = 0;
  if (isPlaying) target = Math.min(1, rms(outAnalyser) * 3.2);
  else if (micOn() && !micMuted) target = Math.min(1, rms(micAnalyser) * 5);
  level += (target - level) * (target > level ? 0.45 : 0.08);
  document.documentElement.style.setProperty("--level", level.toFixed(3));
  requestAnimationFrame(tickLevel);
}
requestAnimationFrame(tickLevel);

// ---------- Microphone ----------

function stopMic(notifyServer = true) {
  clearTimeout(unmuteTimer);
  if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  if (micSourceNode) micSourceNode.disconnect();
  mediaRecorder = null;
  micStream = null;
  micSourceNode = null;

  if (notifyServer && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "mic_stop" }));
  }
  micBtn.setAttribute("aria-pressed", "false");
  micBtn.setAttribute("aria-label", "Start talking");
  orbHit.setAttribute("aria-label", "Tap to talk");
  stopTimer();
  if (!aiIsTalking() && replyDone) setStatus("idle");
}

let micStarting = false;
async function startMic() {
  if (micStarting) return; // Prevent double-starts while the permission prompt is open
  micStarting = true;
  micBtn.disabled = true;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error("Not connected to server");

    micSourceNode = audioCtx.createMediaStreamSource(micStream);
    micSourceNode.connect(micAnalyser);

    // If the AI is mid-speech when the mic starts, respect speaker mode
    if (speakerMode() && aiIsTalking()) setMicMuted(true);
    else micMuted = false;

    mediaRecorder = new MediaRecorder(micStream);
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0 && ws.readyState === WebSocket.OPEN) ws.send(e.data);
    };

    ws.send(JSON.stringify({ type: "mic_start" }));
    mediaRecorder.start(250); // ~250 ms audio chunks

    micBtn.setAttribute("aria-pressed", "true");
    micBtn.setAttribute("aria-label", "Stop talking");
    orbHit.setAttribute("aria-label", "Stop listening");
    startTimer();
    if (!aiIsTalking() && replyDone) setStatus("listening");
  } catch (err) {
    const denied = err.name === "NotAllowedError";
    toast(denied ? "Mic blocked. I can't roast what I can't hear." : `Mic error: ${err.message}`, 4500);
    addMessage("system", denied ? "Microphone permission denied." : `Mic error: ${err.message}`);
    stopMic(false);
  } finally {
    micBtn.disabled = false;
    micStarting = false;
  }
}

function toggleMic() {
  unlockAudio();
  if (!connected) {
    toast("Not connected yet. Patience, a virtue you lack.");
    return;
  }
  if (micOn()) stopMic();
  else startMic();
}

micBtn.addEventListener("click", toggleMic);
orbHit.addEventListener("click", () => {
  orb?.bump();
  toggleMic();
});

// ---------- WebSocket (auto-reconnects) ----------

const protocol = location.protocol === "https:" ? "wss" : "ws";
let ws = null;
let retries = 0;
let everConnected = false;

function setConnected(value) {
  connected = value;
  connText.textContent = value ? "System online" : retries ? "Reconnecting…" : "Connecting…";
  setAiBusy(aiBusy);
  setStatus(currentState);
}

function connect() {
  ws = new WebSocket(`${protocol}://${location.host}/ws`);
  ws.binaryType = "arraybuffer"; // Binary frames from the server = MP3 audio

  ws.onopen = () => {
    retries = 0;
    setConnected(true);
    if (!everConnected) addMessage("system", "Connected. Tap the orb and say something.");
    else {
      addMessage("system", "Reconnected. Fresh start, I've already forgotten you.");
      toast("Back online.");
    }
    everConnected = true;
  };

  ws.onclose = () => {
    if (connected) addMessage("system", "Disconnected from server.");
    stopAudioPlayback();
    stopMic(false);
    currentAiLine = null;
    setConnected(false);
    const delay = Math.min(8000, 1000 * 2 ** retries++);
    setTimeout(connect, delay);
  };

  ws.onmessage = handleMessage;
}

function handleMessage(event) {
  // Binary frame = one sentence of spoken audio
  if (event.data instanceof ArrayBuffer) {
    enqueueAudio(event.data);
    return;
  }

  const data = JSON.parse(event.data);

  if (data.type === "status") {
    // The server tells us when it starts working on a reply
    if (data.status === "thinking") setStatus("thinking");

  } else if (data.type === "transcript") {
    // Headphones mode: the user is talking over the AI, so stop it now
    // (the server also cancels its side). Needs 2+ words to avoid
    // reacting to coughs or noise.
    if (!speakerMode() && !data.final && aiIsTalking() &&
        data.text.trim().split(/\s+/).length >= 2) {
      interruptAi();
    }

    showCaption(data.text, "user");
    if (data.final) {
      addMessage("user", data.text);
      if (GOODBYE_RE.test(data.text.trim())) endAfterReply = true;
    }

  } else if (data.type === "token") {
    if (!currentAiLine) {
      currentAiLine = addMessage("ai", "");
      currentAiText = "";
      setAiBusy(true);
      replyDone = false;
    }
    currentAiLine.textContent += data.text;
    currentAiText += data.text;
    showCaption(currentAiText.trim(), "ai");
    log.scrollTop = log.scrollHeight;

  } else if (data.type === "done") {
    currentAiLine = null;
    setAiBusy(false);
    replyDone = true;
    if (!aiIsTalking()) {   // e.g. TTS failed, no audio to wait for
      setStatus(restingStatus());
      hideCaptionSoon();
    }
    maybeUnmute(); // Unmute once the last clip finishes playing
    finishIfEnding();

  } else if (data.type === "interrupt") {
    stopAudioPlayback();

  } else if (data.type === "error") {
    currentAiLine = null;
    addMessage("system", data.text);
    toast(data.text, 5000);
    setAiBusy(false);
    replyDone = true;
    stopMic(false);
    setStatus("idle");
  }
}

connect();

// ---------- Typed chat ----------

form.addEventListener("submit", (e) => {
  e.preventDefault();
  unlockAudio();
  const text = input.value.trim();
  if (!text || aiBusy || !ws || ws.readyState !== WebSocket.OPEN) return;
  addMessage("user", text);
  showCaption(text, "user");
  if (GOODBYE_RE.test(text)) endAfterReply = true;
  ws.send(text);
  input.value = "";
  setAiBusy(true);
  setStatus("thinking");
});

// ---------- Keyboard shortcuts ----------

document.addEventListener("keydown", (e) => {
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;

  if (e.key === "Escape") {
    if (document.body.classList.contains("drawer-open")) setDrawer(false);
    else if (typing) input.blur();
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.code === "Space") {
    e.preventDefault(); // Also stops a focused button from double-firing
    if (e.repeat) return;
    unlockAudio();
    if (aiIsTalking() || aiBusy) interruptAi();
    else toggleMic();
  } else if (e.key === "/") {
    e.preventDefault();
    input.focus();
  }
});

// Space activates a focused button on keyup; swallow it so the shortcut wins
document.addEventListener("keyup", (e) => {
  if (e.code === "Space" && e.target instanceof HTMLButtonElement) e.preventDefault();
});

renderHeadline(INTRO, "greeting");
setStatus("idle");
