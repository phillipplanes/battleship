/* ============================================================
   Battleship Online - two-device multiplayer via Firebase
   ============================================================ */

const SHIPS = [
  { id: 1, name: "Carrier",    size: 5 },
  { id: 2, name: "Battleship",  size: 4 },
  { id: 3, name: "Cruiser",    size: 3 },
  { id: 4, name: "Submarine",  size: 3 },
  { id: 5, name: "Destroyer",  size: 2 },
];
const N = 10; // grid size

const app = document.getElementById("app");
let unsubscribe = null;

/* ---------------- State ---------------- */
const state = {
  screen: "menu",        // menu | lobby | placing | playing | over
  gameCode: null,
  myPlayer: null,        // 1 or 2
  game: null,            // live Firestore doc data
  // local placement state
  myBoard: new Array(N * N).fill(0),
  placementIndex: 0,     // next ship to place
  orientation: "h",       // 'h' | 'v'
  hoverCell: null,
};

/* ---------------- Helpers ---------------- */
const rc = (r, c) => r * N + c;
const coordName = (r, c) => String.fromCharCode(65 + r) + (c + 1);

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function storeSession(code, player, name) {
  localStorage.setItem("bs_session", JSON.stringify({ code, player, name }));
}
function loadSession() {
  try { return JSON.parse(localStorage.getItem("bs_session")); } catch { return null; }
}

function shipCellsFor(board, shipId) {
  const cells = [];
  for (let i = 0; i < board.length; i++) if (board[i] === shipId) cells.push(i);
  return cells;
}

function randomBoard() {
  const board = new Array(N * N).fill(0);
  for (const ship of SHIPS) {
    let placed = false;
    while (!placed) {
      const horiz = Math.random() < 0.5;
      const r = Math.floor(Math.random() * N);
      const c = Math.floor(Math.random() * (horiz ? N - ship.size + 1 : N));
      const cells = [];
      let ok = true;
      for (let i = 0; i < ship.size; i++) {
        const idx = horiz ? rc(r, c + i) : rc(r + i, c);
        if (board[idx] !== 0) { ok = false; break; }
        cells.push(idx);
      }
      if (ok) { cells.forEach(i => board[i] = ship.id); placed = true; }
    }
  }
  return board;
}

/* ---------------- Firestore refs ---------------- */
const db = firebase.firestore();
const gamesRef = db.collection("games");
const gameRef = () => gamesRef.doc(state.gameCode);

/* ============================================================
   SCREENS
   ============================================================ */

function renderMenu() {
  state.screen = "menu";
  app.innerHTML = `
    <h1>⚓ BATTLESHIP</h1>
    <p class="subtitle">Play a friend from their own device</p>
    <div class="card">
      <label>Your name</label>
      <input type="text" id="nameInput" maxlength="20" placeholder="Admiral...">
      <div class="menu-row">
        <button id="btnCreate">Create Game</button>
        <button id="btnJoinScreen" class="secondary">Join Game</button>
      </div>
      <div id="menuError" class="error"></div>
    </div>`;
  document.getElementById("btnCreate").onclick = createGame;
  document.getElementById("btnJoinScreen").onclick = () => renderJoin();
}

async function createGame() {
  const name = document.getElementById("nameInput").value.trim() || "Player 1";
  const code = makeCode();
  await gamesRef.doc(code).set({
    status: "waiting",
    p1name: name, p2name: "",
    p1board: [], p2board: [],
    p1ready: false, p2ready: false,
    turn: 1, winner: 0,
    p1shots: [], p2shots: [],
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
  });
  state.gameCode = code;
  state.myPlayer = 1;
  storeSession(code, 1, name);
  listen();
}

function renderJoin() {
  app.innerHTML = `
    <h1>⚓ BATTLESHIP</h1>
    <div class="card">
      <label>Your name</label>
      <input type="text" id="nameInput" maxlength="20" placeholder="Captain...">
      <label>Game code</label>
      <input type="text" id="codeInput" maxlength="5" placeholder="e.g. K7XP2" style="text-transform:uppercase">
      <button id="btnJoin" class="full">Join</button>
      <button id="btnBack" class="secondary full" style="margin-top:10px">Back</button>
      <div id="joinError" class="error"></div>
    </div>`;
  document.getElementById("btnJoin").onclick = joinGame;
  document.getElementById("btnBack").onclick = renderMenu;
}

async function joinGame() {
  const err = document.getElementById("joinError");
  err.textContent = "";
  const name = document.getElementById("nameInput").value.trim() || "Player 2";
  const code = document.getElementById("codeInput").value.trim().toUpperCase();
  if (code.length < 4) { err.textContent = "Enter the game code."; return; }

  const ref = gamesRef.doc(code);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw "Game not found. Check the code.";
    const data = snap.data();
    if (data.p2name) {
      // game already full: allow rejoin if this is player 1 or 2 returning
      return { full: true, data };
    }
    tx.update(ref, { p2name: name, status: "placing" });
    return { full: false };
  }).catch(e => ({ error: String(e) }));

  if (result.error) { err.textContent = result.error; return; }
  state.gameCode = code;
  state.myPlayer = 2;
  storeSession(code, 2, name);
  listen();
}

/* ---------------- Live listener ---------------- */
function listen() {
  if (unsubscribe) unsubscribe();
  unsubscribe = gameRef().onSnapshot((snap) => {
    if (!snap.exists) { renderMenu(); return; }
    state.game = snap.data();
    renderGame();
  }, (e) => {
    app.innerHTML = `<div class="card"><div class="error">Connection error: ${e.message}</div></div>`;
  });
}

/* ============================================================
   GAME RENDERING
   ============================================================ */

function renderGame() {
  const g = state.game;
  const me = state.myPlayer;
  const opp = me === 1 ? 2 : 1;
  const myName = me === 1 ? g.p1name : g.p2name;
  const oppName = me === 1 ? g.p2name : g.p1name;

  if (g.status === "over") return renderGameOver(g, me);

  const boardPhase = g.status === "placing" && !(me === 1 ? g.p1ready : g.p2ready);

  // determine screen content
  let statusText, leftBoard, rightPanel;

  if (g.status === "waiting") {
    statusText = "Waiting for your opponent to join...";
    leftBoard = boardHTML(null, "mine", false);
    rightPanel = waitingPanelHTML();
  } else if (boardPhase) {
    statusText = `${myName}, place your fleet!`;
    leftBoard = boardHTML(state.myBoard, "mine", true);
    rightPanel = placementPanelHTML();
  } else if (g.status === "placing") {
    statusText = "Fleet ready. Waiting for opponent to place their ships...";
    leftBoard = boardHTML(null, "mine", false);
    rightPanel = `<div class="board-panel"><h3>${oppName || "Opponent"}</h3>
      <p class="placement-hint" style="max-width:320px">Opponent is still placing their fleet...</p></div>`;
  } else {
    // playing
    const myTurn = g.turn === me;
    statusText = myTurn ? "🎯 Your turn - fire at the enemy grid!" : "Waiting for opponent's shot...";
    leftBoard = boardHTML(null, "mine", false);
    rightPanel = boardHTML(null, "enemy", myTurn);
  }

  app.innerHTML = `
    <div class="topbar">
      <span class="badge">${myName} (you)</span>
      <span class="badge code">Code: <b>${state.gameCode}</b></span>
      <span class="badge">${oppName || "Waiting..."}</span>
    </div>
    <div class="status">${statusText}</div>
    <div class="boards">
      <div class="board-panel">
        <h3>Your waters</h3>
        ${leftBoard}
        ${fleetListHTML()}
      </div>
      <div class="board-panel">
        ${rightPanel}
      </div>
    </div>
    ${historyHTML()}
  `;

  if (boardPhase) attachPlacementHandlers();
  if (g.status === "playing") attachFireHandlers(g, me);
}

/* -------- board HTML -------- */
function boardHTML(board, kind, interactive) {
  const g = state.game;
  const me = state.myPlayer;
  const opp = me === 1 ? 2 : 1;

  let cells = "";
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const i = rc(r, c);
      const alt = (r + c) % 2 === 0 ? " alt" : "";
      let cls = `cell${alt}`;
      let style = "";
      let title = "";

      if (kind === "mine") {
        const myBoard = board || (me === 1 ? g.p1board : g.p2board);
        const oppShots = me === 1 ? g.p2shots : g.p1shots; // shots fired AT me
        const shotMap = new Map(oppShots.map(s => [rc(s.r, s.c), s]));
        const shipId = myBoard[i] || 0;
        const shot = shotMap.get(i);
        if (shot) {
          if (shot.hit) { cls += shot.sunk ? " sunk" : " hit"; title = shot.sunk ? `${shot.sunk} sunk!` : "Hit"; }
          else { cls += " miss"; title = "Miss"; }
        } else if (shipId) cls += " ship";
        // note: placement hover preview is applied directly to the DOM by
        // attachPlacementHandlers(), not by re-rendering (avoids render loops)
      } else {
        // enemy board: show my shots
        const myShots = me === 1 ? g.p1shots : g.p2shots;
        const shotMap = new Map(myShots.map(s => [rc(s.r, s.c), s]));
        const shot = shotMap.get(i);
        if (shot) {
          if (shot.hit) { cls += shot.sunk ? " sunk" : " hit"; title = shot.sunk ? `${shot.sunk} sunk!` : "Hit"; }
          else { cls += " miss"; title = "Miss"; }
        } else if (interactive) cls += " enemy";
      }

      cells += `<div class="${cls}" data-i="${i}" ${title ? `title="${title}"` : ""}></div>`;
    }
  }
  const panelTitle = kind === "mine" ? "" : `<h3>Enemy waters</h3>`;
  return `${panelTitle}<div class="board" style="grid-template-columns:repeat(${N},auto)">${cells}</div>`;
}

function fleetListHTML() {
  const g = state.game;
  const me = state.myPlayer;
  const opp = me === 1 ? 2 : 1;
  const oppBoard = me === 1 ? g.p2board : g.p1board;
  const myShots = me === 1 ? g.p1shots : g.p2shots; // shots I fired at opp
  const shotMap = new Map(myShots.map(s => [rc(s.r, s.c), s]));

  let items = "";
  for (const ship of SHIPS) {
    let sunk = false;
    if (oppBoard && oppBoard.length) {
      const cells = shipCellsFor(oppBoard, ship.id);
      sunk = cells.length > 0 && cells.every(ci => { const s = shotMap.get(ci); return s && s.hit; });
    }
    items += `<li class="${sunk ? "sunk" : ""}">${ship.name} (${ship.size})${sunk ? " - SUNK ☠" : ""}</li>`;
  }
  return `<ul class="fleet">${items}</ul>`;
}

function historyHTML() {
  const g = state.game;
  const all = [
    ...(g.p1shots || []).map(s => ({ ...s, by: g.p1name || "Player 1", byMe: state.myPlayer === 1 })),
    ...(g.p2shots || []).map(s => ({ ...s, by: g.p2name || "Player 2", byMe: state.myPlayer === 2 })),
  ].sort((a, b) => a.ts - b.ts).slice(-30).reverse();

  if (!all.length) return "";
  const rows = all.map(s => `
    <li>${s.byMe ? "You" : s.by} fired at <b>${coordName(s.r, s.c)}</b> -
      <span class="${s.hit ? "hit" : "miss"}">${s.hit ? "HIT" : "miss"}${s.sunk ? ` - ${s.sunk} sunk! ☠` : ""}</span></li>`).join("");
  return `<div class="history"><h4>Shot history</h4><ul>${rows}</ul></div>`;
}

function waitingPanelHTML() {
  return `<div class="board-panel">
    <h3>Enemy waters</h3>
    <div class="card" style="max-width:340px">
      <p>Share this code with your friend:</p>
      <h2 style="letter-spacing:6px;color:var(--gold);margin:12px 0">${state.gameCode}</h2>
      <p class="placement-hint">The game starts as soon as they join.</p>
    </div>
  </div>`;
}

function placementPanelHTML() {
  const ship = SHIPS[state.placementIndex];
  const done = state.placementIndex >= SHIPS.length;
  return `<div class="board-panel">
    <h3>Place your fleet</h3>
    <p class="placement-hint">${done ? "All ships placed!" : `Now placing: <b>${ship.name}</b> (${ship.size} cells)`}</p>
    <div class="placement-controls">
      <button class="secondary" id="btnRotate">Rotate: ${state.orientation === "h" ? "Horizontal" : "Vertical"}</button>
      <button class="secondary" id="btnRandom">Random</button>
      <button class="secondary" id="btnClear">Clear</button>
    </div>
    ${done ? `<button id="btnReady" style="width:100%">⚓ Fleet ready - Battle!</button>` : ""}
  </div>`;
}

/* -------- placement handlers -------- */
function previewCells(i) {
  const ship = SHIPS[state.placementIndex];
  if (!ship) return { cells: [], valid: false };
  const r = Math.floor(i / N), c = i % N;
  const cells = [];
  let valid = true;
  for (let k = 0; k < ship.size; k++) {
    const rr = state.orientation === "h" ? r : r + k;
    const cc = state.orientation === "h" ? c + k : c;
    if (rr >= N || cc >= N) { valid = false; continue; }
    const idx = rc(rr, cc);
    if (state.myBoard[idx] !== 0) valid = false;
    cells.push(idx);
  }
  return { cells, valid };
}

function clearPreview() {
  app.querySelectorAll(".cell.placing, .cell.invalid").forEach(el => {
    el.classList.remove("placing", "invalid");
  });
}

function showPreview(i) {
  clearPreview();
  if (i === null || state.placementIndex >= SHIPS.length) return;
  const pv = previewCells(i);
  pv.cells.forEach(ci => {
    const el = app.querySelector(`.board .cell[data-i="${ci}"]`);
    if (el) el.classList.add(pv.valid ? "placing" : "invalid");
  });
}

function attachPlacementHandlers() {
  const boardEl = app.querySelector(".board");
  boardEl.querySelectorAll(".cell").forEach(cell => {
    const i = parseInt(cell.dataset.i);
    cell.addEventListener("mouseenter", () => showPreview(i));
  });
  boardEl.addEventListener("mouseleave", () => clearPreview());
  boardEl.querySelectorAll(".cell").forEach(cell => {
    cell.addEventListener("click", () => {
      const i = parseInt(cell.dataset.i);
      const pv = previewCells(i);
      if (!pv.valid) { toast("Ships can't overlap or leave the grid!"); return; }
      pv.cells.forEach(ci => state.myBoard[ci] = SHIPS[state.placementIndex].id);
      state.placementIndex++;
      clearPreview();
      renderGame();
    });
  });
  const rotate = document.getElementById("btnRotate");
  if (rotate) rotate.onclick = () => { state.orientation = state.orientation === "h" ? "v" : "h"; renderGame(); };
  const rand = document.getElementById("btnRandom");
  if (rand) rand.onclick = () => { state.myBoard = randomBoard(); state.placementIndex = SHIPS.length; renderGame(); };
  const clear = document.getElementById("btnClear");
  if (clear) clear.onclick = () => { state.myBoard = new Array(N * N).fill(0); state.placementIndex = 0; renderGame(); };
  const ready = document.getElementById("btnReady");
  if (ready) ready.onclick = submitFleet;
}

async function submitFleet() {
  const me = state.myPlayer;
  const g = state.game;
  const update = me === 1
    ? { p1board: state.myBoard, p1ready: true }
    : { p2board: state.myBoard, p2ready: true };
  await gameRef().update(update);
  // if both ready, flip to playing
  const bothReady = (me === 1 ? true : g.p1ready) && (me === 2 ? true : g.p2ready);
  if (g.p1ready && me === 2 || g.p2ready && me === 1) {
    await gameRef().update({ status: "playing" });
  }
}

/* -------- firing -------- */
function attachFireHandlers(g, me) {
  app.querySelectorAll(".cell.enemy").forEach(cell => {
    cell.addEventListener("click", () => {
      const i = parseInt(cell.dataset.i);
      fireAt(Math.floor(i / N), i % N);
    });
  });
}

async function fireAt(r, c) {
  const me = state.myPlayer;
  const ref = gameRef();
  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw "Game not found.";
      const g = snap.data();
      if (g.status !== "playing") throw "Game is not active.";
      if (g.turn !== me) throw "Not your turn!";

      const myShots = me === 1 ? [...(g.p1shots || [])] : [...(g.p2shots || [])];
      if (myShots.some(s => s.r === r && s.c === c)) throw "You already fired there.";

      const oppBoard = me === 1 ? g.p2board : g.p1board;
      const idx = rc(r, c);
      const shipId = (oppBoard || [])[idx] || 0;
      const hit = shipId !== 0;

      let sunkName = null;
      if (hit) {
        const ship = SHIPS.find(s => s.id === shipId);
        const cells = shipCellsFor(oppBoard, shipId);
        const shotSet = new Set(myShots.filter(s => s.hit).map(s => rc(s.r, s.c)));
        shotSet.add(idx);
        if (cells.every(ci => shotSet.has(ci))) sunkName = ship.name;
      }

      const shot = { r, c, hit, sunk: sunkName, ts: Date.now() };
      myShots.push(shot);

      // check win: all opponent ship cells hit
      const oppShipCells = oppBoard.filter(v => v !== 0).length;
      const totalHits = myShots.filter(s => s.hit).length;
      const winner = totalHits >= oppShipCells ? me : 0;

      const update = {};
      if (me === 1) update.p1shots = myShots; else update.p2shots = myShots;
      update.turn = me === 1 ? 2 : 1;
      if (winner) { update.winner = winner; update.status = "over"; }
      tx.update(ref, update);

      return { hit, sunkName };
    });

    if (result.sunkName) toast(`💥 You sank their ${result.sunkName}!`);
    else if (result.hit) toast("💥 Direct hit!");
    else toast("🌊 Splash - miss.");
  } catch (e) {
    toast(String(e));
  }
}

/* -------- game over -------- */
function renderGameOver(g, me) {
  const won = g.winner === me;
  const opp = me === 1 ? g.p2name : g.p1name;
  const meName = me === 1 ? g.p1name : g.p2name;
  app.innerHTML = `
    <div class="modal-overlay">
      <div class="modal">
        <h1 style="font-size:2.4rem">${won ? "🏆 Victory!" : "💀 Defeat"}</h1>
        <p>${won ? `You sank ${opp}'s entire fleet, ${meName}!` : `${opp} sank your entire fleet.`}</p>
        <div style="margin-top:18px">${boardHTML(null, "mine", false)}</div>
        <button id="btnAgain" style="margin-top:20px">Play again</button>
      </div>
    </div>`;
  document.getElementById("btnAgain").onclick = async () => {
    localStorage.removeItem("bs_session");
    if (unsubscribe) unsubscribe();
    await gameRef().delete().catch(() => {});
    renderMenu();
  };
}

/* -------- toast -------- */
function toast(msg) {
  document.querySelectorAll(".toast").forEach(t => t.remove());
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

/* ---------------- Boot: resume session if possible ---------------- */
(async function boot() {
  const session = loadSession();
  if (session && session.code) {
    const snap = await gamesRef.doc(session.code).get().catch(() => null);
    if (snap && snap.exists) {
      const g = snap.data();
      if ((session.player === 1 && g.p1name) || (session.player === 2 && g.p2name)) {
        state.gameCode = session.code;
        state.myPlayer = session.player;
        listen();
        return;
      }
    }
    localStorage.removeItem("bs_session");
  }
  renderMenu();
})();
