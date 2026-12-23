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
let renderFrame = null;

/* ---------------- State ---------------- */
const state = {
  screen: "menu",        // menu | lobby | placing | playing | over
  mode: "online",        // "online" | "cpu"
  gameCode: null,
  myPlayer: null,        // 1 or 2
  game: null,            // live Firestore doc data (or local game object in cpu mode)
  // local placement state
  myBoard: new Array(N * N).fill(0),
  placementIndex: 0,     // next ship to place
  orientation: "h",       // 'h' | 'v'
  hoverCell: null,
  // cpu opponent state
  cpuQueue: [],          // cells to probe after a hit (hunt/target strategy)
  cpuHits: [],           // current hit streak cells (for lining up shots)
  cpuBusy: false,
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
  cancelScheduledRender();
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
      <button id="btnCpu" class="full">🤖 Play vs Computer</button>
      <div id="menuError" class="error"></div>
    </div>`;
  document.getElementById("btnCreate").onclick = createGame;
  document.getElementById("btnJoinScreen").onclick = () => renderJoin();
  document.getElementById("btnCpu").onclick = () => {
    const name = document.getElementById("nameInput").value.trim() || "Player";
    startCpuGame(name);
  };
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
function cancelScheduledRender() {
  if (renderFrame === null) return;
  if (window.cancelAnimationFrame) window.cancelAnimationFrame(renderFrame);
  else if (window.clearTimeout) window.clearTimeout(renderFrame);
  renderFrame = null;
}

function scheduleRender() {
  cancelScheduledRender();
  const request = window.requestAnimationFrame
    ? callback => window.requestAnimationFrame(callback)
    : callback => setTimeout(callback, 0);
  renderFrame = request(() => {
    renderFrame = null;
    renderGame();
  });
}

function listen() {
  cancelScheduledRender();
  state.mode = "online";
  state.prevCounts = null;
  if (unsubscribe) unsubscribe();
  unsubscribe = gameRef().onSnapshot((snap) => {
    if (!snap.exists) { renderMenu(); return; }
    state.game = snap.data();
    scheduleRender();
  }, (e) => {
    app.innerHTML = `<div class="card"><div class="error">Connection error: ${e.message}</div></div>`;
  });
}

/* ============================================================
   ONE-PLAYER MODE vs COMPUTER (fully local, no Firestore)
   ============================================================ */

function startCpuGame(name) {
  state.mode = "cpu";
  state.gameCode = null;
  state.myPlayer = 1;
  state.myBoard = new Array(N * N).fill(0);
  state.placementIndex = 0;
  state.cpuQueue = [];
  state.cpuHits = [];
  state.prevCounts = null;
  state.cpuBusy = false;
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  localStorage.removeItem("bs_session");
  state.game = {
    status: "placing",
    p1name: name, p2name: "Computer",
    p1board: [], p2board: [],
    p1ready: false, p2ready: false,
    turn: 1, winner: 0,
    p1shots: [], p2shots: [],
  };
  renderGame();
}

// player confirms fleet in cpu mode
function submitCpuFleet() {
  const g = state.game;
  g.p1board = state.myBoard.slice();
  g.p1ready = true;
  g.p2board = randomBoard();
  g.p2ready = true;
  g.status = "playing";
  toast("The computer has placed its fleet. You fire first!");
  renderGame();
}

// resolve one shot against a board, returns shot record
function resolveShot(shooter, board, targetShots, r, c) {
  const idx = rc(r, c);
  const shipId = board[idx] || 0;
  const hit = shipId !== 0;
  let sunkName = null;
  if (hit) {
    const ship = SHIPS.find(s => s.id === shipId);
    const cells = shipCellsFor(board, shipId);
    const shotSet = new Set(targetShots.filter(s => s.hit).map(s => rc(s.r, s.c)));
    shotSet.add(idx);
    if (cells.every(ci => shotSet.has(ci))) sunkName = ship.name;
  }
  return { r, c, hit, sunk: sunkName, ts: Date.now() };
}

// player fires at the computer
function cpuFire(r, c) {
  const g = state.game;
  if (g.status !== "playing" || g.turn !== 1 || state.cpuBusy) return;
  if (g.p1shots.some(s => s.r === r && s.c === c)) { toast("You already fired there."); return; }

  const shot = resolveShot(1, g.p2board, g.p1shots, r, c);
  g.p1shots.push(shot);
  if (shot.sunk) toast(`💥 You sank their ${shot.sunk}!`);
  else if (shot.hit) toast("💥 Direct hit!");
  else toast("🌊 Splash - miss.");

  const oppShipCells = g.p2board.filter(v => v !== 0).length;
  if (g.p1shots.filter(s => s.hit).length >= oppShipCells) {
    g.winner = 1; g.status = "over";
    renderGame();
    return;
  }
  g.turn = 2;
  renderGame();
  state.cpuBusy = true;
  setTimeout(cpuTurn, 900 + Math.random() * 700);
}

// computer picks its next target: hunt/target strategy
function cpuTurn() {
  const g = state.game;
  state.cpuBusy = false;
  if (g.status !== "playing") return;

  const fired = new Set(g.p2shots.map(s => rc(s.r, s.c)));

  // prioritize the hunt queue (cells adjacent to known hits)
  let target = null;
  while (state.cpuQueue.length) {
    const i = state.cpuQueue.shift();
    if (!fired.has(i)) { target = i; break; }
  }
  // otherwise pick a random unfired cell (checkerboard pattern speeds up hunting)
  if (target === null) {
    const options = [];
    for (let i = 0; i < N * N; i++) {
      if (!fired.has(i) && (Math.floor(i / N) + i % N) % 2 === 0) options.push(i);
    }
    const pool = options.length ? options : [...Array(N * N).keys()].filter(i => !fired.has(i));
    target = pool[Math.floor(Math.random() * pool.length)];
  }

  const r = Math.floor(target / N), c = target % N;
  const shot = resolveShot(2, g.p1board, g.p2shots, r, c);
  g.p2shots.push(shot);

  if (shot.hit) {
    state.cpuHits.push(target);
    // queue orthogonal neighbors for follow-up shots
    const nbrs = [target - N, target + N, target - 1, target + 1];
    for (const nb of nbrs) {
      if (nb < 0 || nb >= N * N) continue;
      if (nb === target - 1 && target % N === 0) continue;   // wrap-around guards
      if (nb === target + 1 && target % N === N - 1) continue;
      if (!fired.has(nb)) state.cpuQueue.push(nb);
    }
    if (shot.sunk) {
      // clear queue entries belonging to the sunk ship's hits
      const sunkCells = new Set(shipCellsFor(g.p1board, g.p1board[target]));
      state.cpuHits = state.cpuHits.filter(h => !sunkCells.has(h));
      toast(`💥 The computer sank your ${shot.sunk}!`);
      if (state.cpuHits.length === 0) state.cpuQueue = [];
    } else {
      toast(`💥 The computer hit your ${coordName(r, c)}!`);
    }
  } else {
    toast(`🌊 The computer missed at ${coordName(r, c)}.`);
  }

  const myShipCells = g.p1board.filter(v => v !== 0).length;
  if (g.p2shots.filter(s => s.hit).length >= myShipCells) {
    g.winner = 2; g.status = "over";
    renderGame();
    return;
  }
  g.turn = 1;
  renderGame();
}

/* ============================================================
   GAME RENDERING
   ============================================================ */

function setHTMLIfChanged(element, html) {
  if (!element || element.__battleshipHTML === html) return;
  element.innerHTML = html;
  element.__battleshipHTML = html;
}

function renderGame() {
  cancelScheduledRender();
  clearPreview();
  const g = state.game;
  const me = state.myPlayer;
  const opp = me === 1 ? 2 : 1;
  const myName = me === 1 ? g.p1name : g.p2name;
  const oppName = me === 1 ? g.p2name : g.p1name;

  if (g.status === "over") {
    // Process the final shot before replacing the board with the result screen.
    spawnEffects();
    renderGameOver(g, me);
    return;
  }

  const boardPhase = g.status === "placing" && !(me === 1 ? g.p1ready : g.p2ready);
  const myTurn = g.status === "playing" && g.turn === me;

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
    rightPanel = `<div class="board-panel"><h3>Enemy waters</h3>
      <p class="placement-hint" style="max-width:320px">Opponent is still placing their fleet...</p></div>`;
  } else {
    // playing
    statusText = myTurn ? "Your turn - fire at the enemy grid!" : "Waiting for the opposing shot...";
    leftBoard = boardHTML(null, "mine", false);
    rightPanel = `<div class="board-panel enemy-panel${myTurn ? " active-turn" : ""}"><h3>Enemy waters</h3>${boardHTML(null, "enemy", myTurn)}</div><div class="side-column"></div>`;
  }

  const badgesHTML = `
        <div class="versus-pill">
          <span class="player-chip">${myName} <small>you</small></span>
          <span class="versus">${state.gameCode ? "vs" : "vs Computer"}</span>
          <span class="player-chip">${oppName || "Waiting..."}</span>
        </div>
        ${state.gameCode ? `<span class="badge code">Code: <b>${state.gameCode}</b></span>` : ""}
        <button id="btnEnd" class="secondary small header-button">${g.status === "waiting" ? "Cancel game" : "Surrender"}</button>`;

  if (!app.querySelector(".game-shell")) {
    app.innerHTML = `
    <div class="game-shell">
      <div class="topbar">
        <div class="topbar-brand">
          <h1>BATTLESHIP</h1>
          <span class="brand-tag">Naval command</span>
        </div>
        <div class="topbar-badges"></div>
      </div>
      <div class="status"></div>
      <div class="boards">
        <div class="board-panel your-panel">
          <h3>Your waters</h3>
          <div class="your-board-slot"></div>
          <div class="your-fleet-slot"></div>
        </div>
        <div class="right-panel-slot"></div>
      </div>
    </div>`;
  }

  setHTMLIfChanged(app.querySelector(".topbar-badges"), badgesHTML);
  const statusEl = app.querySelector(".status");
  if (statusEl) {
    const statusClass = `status${myTurn ? " your-turn" : ""}`;
    if (statusEl.className !== statusClass) statusEl.className = statusClass;
    setHTMLIfChanged(statusEl, statusText);
  }
  const yourPanel = app.querySelector(".your-panel");
  if (yourPanel) {
    const panelClass = `board-panel your-panel${boardPhase ? " active-turn" : ""}${g.status === "playing" && !myTurn ? " under-fire" : ""}`;
    if (yourPanel.className !== panelClass) yourPanel.className = panelClass;
  }
  setHTMLIfChanged(app.querySelector(".your-board-slot"), leftBoard);
  setHTMLIfChanged(app.querySelector(".your-fleet-slot"), fleetListHTML("mine"));
  setHTMLIfChanged(app.querySelector(".right-panel-slot"), rightPanel);

  const sideCol = app.querySelector(".side-column");
  if (sideCol) setHTMLIfChanged(sideCol, fleetListHTML("enemy") + historyHTML());

  if (boardPhase) attachPlacementHandlers();
  if (g.status === "playing") attachFireHandlers(g, me);
  document.getElementById("btnEnd").onclick = endGame;
  spawnEffects();
}

/* -------- hit / miss animations -------- */
function isShipAboutToSink(shot, boardData, shots) {
  if (!shot || !shot.hit || shot.sunk || !boardData || !boardData.length) return false;
  const shipId = boardData[rc(shot.r, shot.c)];
  if (!shipId) return false;
  const cells = shipCellsFor(boardData, shipId);
  const hitCells = new Set((shots || []).filter(s => s.hit).map(s => rc(s.r, s.c)));
  hitCells.add(rc(shot.r, shot.c));
  return cells.filter(ci => !hitCells.has(ci)).length === 1;
}

function playShotEffects(shot, boardData, shots) {
  BattleshipAudio.playShot(shot);
  if (isShipAboutToSink(shot, boardData, shots)) BattleshipAudio.playWarning();
}

function spawnEffects() {
  const g = state.game;
  const me = state.myPlayer;
  const myKey = me === 1 ? "p1shots" : "p2shots";
  const oppKey = me === 1 ? "p2shots" : "p1shots";
  const counts = { [myKey]: (g[myKey] || []).length, [oppKey]: (g[oppKey] || []).length };
  const prev = state.prevCounts;

  // first render of a session: just record, don't replay old shots
  if (!prev) { state.prevCounts = counts; return; }

  const wraps = app.querySelectorAll(".board-wrap");
  const myWrap = wraps[0];
  const enemyWrap = wraps[1];

  const myBoardData = me === 1 ? g.p1board : g.p2board;
  const enemyBoardData = me === 1 ? g.p2board : g.p1board;

  if (counts[oppKey] > prev[oppKey]) {
    const shots = g[oppKey] || [];
    for (let i = prev[oppKey]; i < counts[oppKey]; i++) {
      playShotEffects(shots[i], myBoardData, shots);
      spawnShotFX(myWrap, shots[i], "mine");
      if (shots[i].hit) shakeBoard(myWrap);
      if (shots[i].sunk) animateSink(myWrap, shots[i], myBoardData);
    }
  }
  if (counts[myKey] > prev[myKey]) {
    const shots = g[myKey] || [];
    for (let i = prev[myKey]; i < counts[myKey]; i++) {
      playShotEffects(shots[i], enemyBoardData, shots);
      spawnShotFX(enemyWrap, shots[i], "enemy");
      if (shots[i].sunk) animateSink(enemyWrap, shots[i], enemyBoardData);
    }
  }
  state.prevCounts = counts;
}

function animateSink(wrap, shot, boardData) {
  if (!wrap || !boardData || !boardData.length) return;
  const id = boardData[rc(shot.r, shot.c)];
  const art = wrap.querySelector(`.ship-art[data-ship="${id}"]`);
  if (art) {
    art.classList.add("animate");
    if (document.body.classList) {
      document.body.classList.remove("combat-shake");
      void document.body.offsetWidth;
      document.body.classList.add("combat-shake");
      setTimeout(() => document.body.classList.remove("combat-shake"), 420);
    }
  }
}

function spawnShotFX(wrap, shot, kind) {
  if (!wrap || !shot) return;
  const cell = wrap.querySelector(`.cell[data-i="${rc(shot.r, shot.c)}"]`);
  if (!cell) return;
  const wrapRect = wrap.getBoundingClientRect();
  const rect = cell.getBoundingClientRect();

  const fx = document.createElement("div");
  fx.className = `fx ${shot.hit ? "fx-hit" : "fx-miss"}`;
  fx.style.left = (rect.left - wrapRect.left + rect.width / 2) + "px";
  fx.style.top = (rect.top - wrapRect.top + rect.height / 2) + "px";
  fx.style.setProperty("--fx-size", rect.width + "px");
  wrap.appendChild(fx);
  setTimeout(() => fx.remove(), shot.hit ? 1100 : 900);
}

function shakeBoard(wrap) {
  const board = wrap.querySelector(".board");
  if (!board) return;
  board.classList.add("shake");
  setTimeout(() => board.classList.remove("shake"), 500);
}

/* -------- end / surrender / cancel -------- */
async function endGame() {
  const g = state.game;
  const me = state.myPlayer;
  const opp = me === 1 ? 2 : 1;

  if (state.mode === "cpu") {
    if (!confirm("Surrender this game? The computer wins.")) return;
    g.winner = 2;
    g.status = "over";
    renderGame();
    return;
  }

  if (g.status === "waiting") {
    // nobody has joined yet: just cancel and clean up the room
    if (!confirm("Cancel this game and return to the menu?")) return;
    localStorage.removeItem("bs_session");
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    await gameRef().delete().catch(() => {});
    renderMenu();
    return;
  }

  if (!confirm("Surrender this game? Your opponent will be declared the winner.")) return;
  await gameRef().update({ status: "over", winner: opp }).catch(() => {});
  // render happens automatically via the onSnapshot listener
}

/* -------- board HTML -------- */
function boardHTML(board, kind, interactive) {
  const g = state.game;
  const me = state.myPlayer;
  const opp = me === 1 ? 2 : 1;

  let cells = [];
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

      cells.push(`<div class="${cls}" data-i="${i}" ${title ? `title="${title}"` : ""}></div>`);
    }
  }

  // classic letter/number axis labels around the grid
  let html = `<div class="board" style="grid-template-columns:repeat(${N + 1},auto)"><div class="axis"></div>`;
  for (let c = 0; c < N; c++) html += `<div class="axis">${c + 1}</div>`;
  for (let r = 0; r < N; r++) {
    html += `<div class="axis">${String.fromCharCode(65 + r)}</div>`;
    for (let c = 0; c < N; c++) html += cells[r * N + c];
  }
  html += "</div>";
  // ship illustrations on top of the grid
  html += shipArtLayer(board, kind);
  const preview = kind === "mine" && interactive ? `<div class="ship-preview" hidden aria-hidden="true"></div>` : "";
  return `<div class="board-wrap">${html}${preview}</div>`;
}

/* -------- ship illustrations (local transparent WebP artwork) -------- */
const shipSVGCache = new Map();
const SHIP_ASSETS = {
  1: "assets/carrier.webp",
  2: "assets/battleship.webp",
  3: "assets/cruiser.webp",
  4: "assets/submarine.webp",
  5: "assets/destroyer.webp",
};

function shipSVG(ship, color, dark, vertical, accent = "#f2c14e") {
  const key = `${ship.id}|${vertical ? "v" : "h"}`;
  if (shipSVGCache.has(key)) return shipSVGCache.get(key);
  const length = ship.size * 100;
  const viewBox = vertical ? `0 0 100 ${length}` : `0 0 ${length} 100`;
  const image = `<image href="${SHIP_ASSETS[ship.id]}" x="0" y="0" width="100" height="${length}" preserveAspectRatio="none"/>`;
  const artwork = vertical
    ? image
    : `<g transform="translate(${length} 0) rotate(90)">${image}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${artwork}</svg>`;
  shipSVGCache.set(key, svg);
  return svg;
}

function shipSmokeHTML(ship, cells, shotMap, sunk, positionStyle) {
  const hits = cells.filter(ci => {
    const shot = shotMap.get(ci);
    return shot && shot.hit;
  }).length;
  if (!hits) return "";

  const level = Math.min(5, hits + (sunk ? 1 : 0));
  const count = Math.min(6, 2 + hits + (sunk ? 2 : 0));
  let particles = "";
  for (let i = 0; i < count; i++) {
    const left = 12 + ((i * 17 + ship.id * 7) % 76);
    const delay = (i * 0.19).toFixed(2);
    const duration = (2.1 + (i % 3) * 0.35).toFixed(2);
    const drift = (i % 2 ? 1 : -1) * (8 + i * 3);
    const size = 12 + (i % 3) * 5 + hits * 2;
    particles += `<span class="smoke-particle" style="left:${left}%;--delay:${delay}s;--duration:${duration}s;--drift:${drift}px;--smoke-size:${size}px"></span>`;
  }
  return `<div class="ship-smoke damage-${level}${sunk ? " wreck-smoke" : ""}" style="${positionStyle}" aria-hidden="true">${particles}</div>`;
}

function shipArtLayer(board, kind) {
  const g = state.game;
  const me = state.myPlayer;
  // which board data are we illustrating?
  let data, shotList;
  if (kind === "mine") {
    data = board && board.length ? board : (me === 1 ? g.p1board : g.p2board);
    shotList = me === 1 ? g.p2shots : g.p1shots; // shots fired at this board
  } else {
    // enemy waters: only reveal ships that are fully sunk
    data = me === 1 ? g.p2board : g.p1board;
    shotList = me === 1 ? g.p1shots : g.p2shots;
  }
  if (!data || !data.length) return "";

  const shotMap = new Map((shotList || []).map(s => [rc(s.r, s.c), s]));
  const pct = 100 / (N + 1); // one grid column including axis
  let html = "";

  for (const ship of SHIPS) {
    const cells = shipCellsFor(data, ship.id);
    if (!cells.length) continue;
    const sunk = cells.every(ci => { const s = shotMap.get(ci); return s && s.hit; });
    if (kind === "enemy" && !sunk) continue; // hidden until sunk

    const rs = cells.map(i => Math.floor(i / N));
    const cs = cells.map(i => i % N);
    const minR = Math.min(...rs), maxR = Math.max(...rs);
    const minC = Math.min(...cs), maxC = Math.max(...cs);
    const vertical = maxR > minR;
    const svg = shipSVG(ship, kind === "mine" ? "#a9bed2" : "#8d99ae", "#42556b", vertical, kind === "mine" ? "#f2c14e" : "#ff8a70");
    const positionStyle = `left:${(minC + 1) * pct}%;top:${(minR + 1) * pct}%;width:${(maxC - minC + 1) * pct}%;height:${(maxR - minR + 1) * pct}%;`;
    const smoke = (kind === "mine" || sunk) ? shipSmokeHTML(ship, cells, shotMap, sunk, positionStyle) : "";
    html += `<div class="ship-art${sunk ? " sunk wreck" : ""}${kind === "enemy" ? " enemy" : ""}" data-ship="${ship.id}" style="${positionStyle}">${svg}</div>${smoke}`;
  }
  return html;
}

function fleetListHTML(which) {
  const g = state.game;
  const me = state.myPlayer;
  const mine = which !== "enemy";
  const placingMine = mine && g.status === "placing" && !(me === 1 ? g.p1ready : g.p2ready);
  const board = mine
    ? (placingMine ? state.myBoard : (me === 1 ? g.p1board : g.p2board))
    : (me === 1 ? g.p2board : g.p1board);
  // shots to check: fired at that board
  const shots = mine ? (me === 1 ? g.p2shots : g.p1shots) : (me === 1 ? g.p1shots : g.p2shots);
  const shotMap = new Map((shots || []).map(s => [rc(s.r, s.c), s]));

  let items = "";
  for (const ship of SHIPS) {
    const cells = board && board.length ? shipCellsFor(board, ship.id) : [];
    const sunk = cells.length > 0 && cells.every(ci => { const s = shotMap.get(ci); return s && s.hit; });
    const ready = cells.length > 0 && !sunk;
    const status = sunk ? "SUNK" : ready ? "READY" : "PLACE";
    const shipLabel = `${ship.name} (${ship.size}) - ${status}`;
    const icon = shipSVG(ship, mine ? "#a9bed2" : "#8d99ae", "#42556b", false, mine ? "#f2c14e" : "#ff8a70");
    items += `<li class="${sunk ? "sunk" : ready ? "ready" : "pending"}" title="${shipLabel}" aria-label="${shipLabel}">
      <span class="fleet-ship-icon" aria-hidden="true">${icon}</span>
      <span class="fleet-ship-name">${ship.name}</span>
      <span class="fleet-status ${sunk ? "sunk fleet-sunk-label" : ready ? "ready" : "pending"}">${status}</span>
    </li>`;
  }
  const label = mine ? "Your fleet" : "Enemy fleet";
  return `<div class="fleet-panel ${mine ? "fleet-panel-mine" : "fleet-panel-enemy"}">
    <h4 class="fleet-label">${label}</h4><ul class="fleet">${items}</ul>
  </div>`;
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
  const placed = Math.min(state.placementIndex, SHIPS.length);
  const progress = Math.round((placed / SHIPS.length) * 100);
  return `<div class="board-panel placement-panel">
    <h3>Deploy your fleet</h3>
    <div class="placement-progress">
      <div class="progress-copy"><span>Fleet deployment</span><b>[${placed}/${SHIPS.length}]</b></div>
      <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="${SHIPS.length}" aria-valuenow="${placed}">
        <div class="progress-fill" style="width:${progress}%"></div>
      </div>
    </div>
    <p class="placement-hint">${done ? "All ships deployed. Ready for battle?" : `Next ship: <b>${ship.name}</b> (${ship.size} cells)`}</p>
    <div class="placement-controls">
      <button class="secondary" id="btnRotate">Rotate: ${state.orientation === "h" ? "Horizontal" : "Vertical"}</button>
      <button class="secondary" id="btnRandom">Random</button>
      <button class="secondary" id="btnClear">Clear</button>
    </div>
    ${done ? `<button id="btnReady" class="full ready-button">Start battle</button>` : `<p class="placement-tip">Click the grid to place. Rotate or randomize anytime.</p>`}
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
  const preview = app.querySelector(".ship-preview");
  if (preview) {
    preview.hidden = true;
    preview.innerHTML = "";
    preview.classList.remove("invalid");
  }
}

function showPreview(i) {
  clearPreview();
  if (i === null || state.placementIndex >= SHIPS.length) return;
  const pv = previewCells(i);
  pv.cells.forEach(ci => {
    const el = app.querySelector(`.board .cell[data-i="${ci}"]`);
    if (el) el.classList.add(pv.valid ? "placing" : "invalid");
  });

  const preview = app.querySelector(".ship-preview");
  if (!preview || !pv.cells.length) return;
  const ship = SHIPS[state.placementIndex];
  const rs = pv.cells.map(ci => Math.floor(ci / N));
  const cs = pv.cells.map(ci => ci % N);
  const minR = Math.min(...rs), maxR = Math.max(...rs);
  const minC = Math.min(...cs), maxC = Math.max(...cs);
  const pct = 100 / (N + 1);
  preview.hidden = false;
  preview.classList.toggle("invalid", !pv.valid);
  preview.style.left = `${(minC + 1) * pct}%`;
  preview.style.top = `${(minR + 1) * pct}%`;
  preview.style.width = `${(maxC - minC + 1) * pct}%`;
  preview.style.height = `${(maxR - minR + 1) * pct}%`;
  preview.innerHTML = shipSVG(ship, pv.valid ? "#70f0d0" : "#ff5a6e", "#42556b", state.orientation === "v", pv.valid ? "#5ff2d6" : "#ff5a6e");
}

function attachPlacementHandlers() {
  const boardEl = app.querySelector(".board");
  boardEl.querySelectorAll(".cell").forEach(cell => {
    const i = parseInt(cell.dataset.i);
    cell.onmouseenter = () => showPreview(i);
  });
  boardEl.onmouseleave = () => clearPreview();
  boardEl.querySelectorAll(".cell").forEach(cell => {
    cell.onclick = () => {
      const i = parseInt(cell.dataset.i);
      const pv = previewCells(i);
      if (!pv.valid) { toast("Ships can't overlap or leave the grid!"); return; }
      pv.cells.forEach(ci => state.myBoard[ci] = SHIPS[state.placementIndex].id);
      state.placementIndex++;
      clearPreview();
      renderGame();
    };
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
  if (state.mode === "cpu") return submitCpuFleet();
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
    cell.onclick = () => {
      const i = parseInt(cell.dataset.i);
      fireAt(Math.floor(i / N), i % N);
    };
  });
}

async function fireAt(r, c) {
  if (state.mode === "cpu") return cpuFire(r, c);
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
    if (state.mode === "cpu") { startCpuGame(g.winner === 1 ? (g.p1name || "Player") : (g.p1name || "Player")); return; }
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
