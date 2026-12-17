/* Four in a Row by PewPlay — original PewPlay game, revised.
   Rules and computer kept from the original: 7 columns by 6 rows,
   red moves first, discs fall to the lowest free space, four in a
   row across, down or diagonally wins, a full rack is a draw. The
   computer is the original minimax with alpha-beta pruning
   (Easy depth 2 and sometimes a random disc, Medium depth 4,
   Hard depth 7) and the original window scoring. Against the
   computer the first move alternates from game to game, as before,
   unless you pick a side. Zero-bar HUD: mode panel top-left, session-wins scoreboard top-centre,
   red fullscreen top-right, mini ping bottom-left online only.
   Shell rebuilt on the common PewPlay UI:
   vs Computer (Easy/Medium/Hard), 2 players on one device and
   Online (common lobby, host arbitrates). Four in a Row is
   turn-based, so there is no pewplay-net.js / latency rule 4a and
   no lag-test: the rack is public, the guest sends only the column
   it wants to play and the host validates turn and column, then
   broadcasts the moves. Red discs carry a round dot and yellow
   discs a square, so colour is never the only cue. */
(function () {
  'use strict';
  var GAME_ID = 'four-in-a-row';
  var C = 7, R = 6;
  var LEVELS = ['Easy', 'Medium', 'Hard'];
  var DEPTH = [2, 4, 7];            // original search depths
  var MARKS = ['', '●', '■'];       // shape per colour, besides the disc
  var ORDER = [3, 2, 4, 1, 5, 0, 6];
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  /* old save keys/formats kept: four-in-a-row:mode (0 vs Computer,
     1 = 2 players), :level (0 Easy, 1 Medium, 2 Hard),
     :stats-<level> ({w,l,d} vs Computer), :muted (JSON).
     New: :color (0 alternate, 1 red, 2 yellow), :played. */
  function store(k, v) {
    try {
      if (v === undefined) {
        var raw = localStorage.getItem(GAME_ID + ':' + k);
        return raw === null ? null : JSON.parse(raw);
      }
      localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) { return null; }
  }
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- sound (WebAudio, from code) ---------- */
  var muted = store('muted') === true;
  var AC = null;
  function audio() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
    if (AC && AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, vol, slide) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
    g.gain.setValueAtTime(vol || 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur);
  }
  function noise(dur, vol, freq) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var n = Math.floor(ac.sampleRate * dur), buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = ac.createBufferSource(); src.buffer = buf;
    var f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 2000;
    var g = ac.createGain(); g.gain.value = vol || 0.05;
    src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
  }
  function sClick() { tone(660, 0.07, 'triangle', 0.04); }
  function sDrop(c) { tone(c === 1 ? 520 : 440, 0.06, 'triangle', 0.08); }
  function sLand(r) { tone(200 + r * 30, 0.05, 'sine', 0.1); noise(0.04, 0.06, 2600); }
  function sBad() { tone(160, 0.08, 'square', 0.04); }
  function sWin() { [392, 523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { tone(f, 0.2, 'triangle', 0.07); }, i * 110); }); }
  function sLose() { tone(330, 0.28, 'triangle', 0.06, 196); }

  /* ---------- DOM ---------- */
  function $(id) { return document.getElementById(id); }
  var startEl = $('start'), stageEl = $('stage'), hudEl = $('hud'), overlayEl = $('overlay');
  var resultEl = $('result'), hintEl = $('hint'), recordEl = $('record'), boardEl = $('board');
  var hoverRow = $('hover-row');
  var hudTurn = $('hud-turn'), hudScore = $('hud-score'), hudLeft = $('hud-left');
  var hudModeName = $('hud-mode-name'), pingEl = $('ping'), pingMs = $('ping-ms');
  var undoBtn = $('btn-undo'), hintBtn = $('btn-hint');

  /* ---------- state ---------- */
  var mode = 'cpu';                 // cpu | duo | online
  var level = clamp(store('level') === null ? 1 : store('level'), 0, 2);
  var colorChoice = clamp(store('color') === null ? 0 : store('color'), 0, 2);
  var humanColor = 1;               // vs Computer
  var playing = false, paused = false, panelOpen = false, counted = false;
  var sessionWins = { 1: 0, 2: 0 }, winCounted = false;   // scoreboard, this sitting
  var hintCol = -1, hoverCol = 3, cpuToken = 0, fallingUntil = 0;
  var msgOverride = '', msgUntil = 0;
  function say(text) {
    msgOverride = text; msgUntil = performance.now() + 2500;
    resultEl.textContent = text;
  }
  var room = null, mySlot = 0, redSlot = 0;
  var stateSeq = 0, appliedSeq = 0, localLock = false;
  var againMe = false, againPeer = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;
  var timers = [];
  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }

  var S = null;   // authoritative state (cpu / duo / online host)
  var G = null;   // guest snapshot view (online guest)

  function myColor() {
    if (mode === 'cpu') return humanColor;
    if (mode === 'online') return mySlot === redSlot ? 1 : 2;
    return 0;
  }
  function nameOf(c) {
    if (mode === 'duo') return c === 1 ? 'Red' : 'Yellow';
    return c === myColor() ? 'You' : mode === 'cpu' ? 'Computer' : 'Rival';
  }
  function isYou(c) { return mode !== 'duo' && c === myColor(); }
  function verb(c, third, second) { return isYou(c) ? second : third; }

  function emptyBoard() {
    var a = [];
    for (var r = 0; r < R; r++) { a.push([]); for (var c = 0; c < C; c++) a[r].push(0); }
    return a;
  }
  function resetGame() {
    S = {
      board: emptyBoard(), moves: [], turn: 1,
      phase: 'play', winner: 0, winLine: null, last: null
    };
  }
  function view() {
    if (mode === 'online' && mySlot === 1) return G;
    return S;
  }
  function viewBoard(v) {
    if (v.board) return v.board;
    var b = emptyBoard(), heights = [0, 0, 0, 0, 0, 0, 0];
    (v.moves || []).forEach(function (m) {
      var r = R - 1 - heights[m[0]]++;
      if (r >= 0) b[r][m[0]] = m[1];
    });
    return b;
  }
  function dropRow(b, c) { for (var r = R - 1; r >= 0; r--) if (!b[r][c]) return r; return -1; }
  function myTurn() {
    var v = view();
    if (!playing || !v || v.phase !== 'play' || panelOpen || localLock) return false;
    if (performance.now() < fallingUntil) return false;
    if (mode === 'duo') return true;
    return v.turn === myColor();
  }

  /* ---------- rules (original) ---------- */
  function findWin(b, r, c) {
    var p = b[r][c], dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
    for (var d = 0; d < dirs.length; d++) {
      var dr = dirs[d][0], dc = dirs[d][1], line = [[r, c]];
      for (var s = -1; s <= 1; s += 2) {
        var rr = r + dr * s, cc = c + dc * s;
        while (rr >= 0 && rr < R && cc >= 0 && cc < C && b[rr][cc] === p) {
          line.push([rr, cc]); rr += dr * s; cc += dc * s;
        }
      }
      if (line.length >= 4) return line;
    }
    return null;
  }
  function applyMove(col, c) {
    if (!S || S.phase !== 'play' || S.turn !== col) return false;
    if (typeof c !== 'number' || c < 0 || c >= C || Math.floor(c) !== c) return false;
    var r = dropRow(S.board, c);
    if (r < 0) return false;
    S.board[r][c] = col;
    S.moves.push([c, col]);
    S.last = { r: r, c: c, p: col };
    hintCol = -1; hoverCol = c; msgUntil = 0;
    fallingUntil = performance.now() + (reduced ? 0 : 400);
    sDrop(col);
    after(reduced ? 0 : 0.3, function () { sLand(r); });
    after(reduced ? 0.01 : 0.6, function () { render(); });  // unlock HUD/hint after the fall
    var line = findWin(S.board, r, c);
    if (line || S.moves.length === R * C) {
      S.phase = 'end';
      S.winner = line ? col : -1;
      if (line && !winCounted) { winCounted = true; sessionWins[col]++; }
      S.winLine = line;
      if (mode === 'cpu' && !counted) {
        counted = true;
        var st = store('stats-' + level) || { w: 0, l: 0, d: 0 };
        if (S.winner === -1) st.d++;
        else if (S.winner === humanColor) st.w++;
        else st.l++;
        store('stats-' + level, st); updateRecord();
      }
      if (mode === 'online') broadcast();
      render();
      after(reduced ? 0.4 : 1.1, gameOverPanel);
      return true;
    }
    S.turn = 3 - col;
    if (mode === 'online') broadcast();
    render();
    if (mode === 'cpu') maybeCpu();
    return true;
  }
  function undo() {
    if (mode === 'online' || !S || S.phase !== 'play' || !S.moves.length) return;
    if (performance.now() < fallingUntil) return;
    var back;
    if (mode === 'duo') back = 1;
    else {
      if (S.turn !== humanColor) return;               // computer is thinking
      if (S.moves.length <= (humanColor === 2 ? 1 : 0)) return;
      back = 2;
    }
    cpuToken++;
    for (var k = 0; k < back && S.moves.length; k++) {
      var m = S.moves.pop();
      S.board[dropRow(S.board, m[0]) + 1][m[0]] = 0;
    }
    S.turn = S.moves.length % 2 === 0 ? 1 : 2;
    S.last = null;
    if (S.moves.length) {
      var b = emptyBoard(), heights = [0, 0, 0, 0, 0, 0, 0], last = null;
      S.moves.forEach(function (mv) {
        var rr = R - 1 - heights[mv[0]]++;
        b[rr][mv[0]] = mv[1]; last = { r: rr, c: mv[0], p: mv[1] };
      });
      S.last = last;
    }
    hintCol = -1;
    tone(420, 0.08, 'sine', 0.08, 300);
    render();
    say('Undone. ' + MARKS[S.turn] + ' ' + nameOf(S.turn) +
      verb(S.turn, ' plays', ' play') + ' next.');
  }

  /* ---------- computer player (original logic) ----------
     Minimax with alpha-beta pruning over the original window
     scoring (four, three with a space, two, centre column).
     Easy searches 2 deep and drops a random disc 35% of the time,
     Medium 4 deep, Hard 7 deep. */
  function scoreWindow(w, p) {
    var o = 3 - p, mine = 0, theirs = 0, empty = 0, i;
    for (i = 0; i < 4; i++) {
      if (w[i] === p) mine++; else if (w[i] === o) theirs++; else empty++;
    }
    if (mine === 4) return 100000;
    if (mine === 3 && empty === 1) return 50;
    if (mine === 2 && empty === 2) return 8;
    if (theirs === 3 && empty === 1) return -60;
    if (theirs === 2 && empty === 2) return -6;
    return 0;
  }
  function evaluate(b, p) {
    var s = 0, r, c;
    for (r = 0; r < R; r++) if (b[r][3] === p) s += 6; else if (b[r][3] === 3 - p) s -= 6;
    for (r = 0; r < R; r++) for (c = 0; c < C; c++) {
      if (c + 3 < C) s += scoreWindow([b[r][c], b[r][c + 1], b[r][c + 2], b[r][c + 3]], p);
      if (r + 3 < R) s += scoreWindow([b[r][c], b[r + 1][c], b[r + 2][c], b[r + 3][c]], p);
      if (r + 3 < R && c + 3 < C) s += scoreWindow([b[r][c], b[r + 1][c + 1], b[r + 2][c + 2], b[r + 3][c + 3]], p);
      if (r + 3 < R && c - 3 >= 0) s += scoreWindow([b[r][c], b[r + 1][c - 1], b[r + 2][c - 2], b[r + 3][c - 3]], p);
    }
    return s;
  }
  function minimax(b, depth, alpha, beta, maxing, p, filled) {
    if (depth === 0 || filled === R * C) return evaluate(b, p);
    var best = maxing ? -Infinity : Infinity, who = maxing ? p : 3 - p, i, c, r, v;
    for (i = 0; i < ORDER.length; i++) {
      c = ORDER[i]; r = dropRow(b, c);
      if (r < 0) continue;
      b[r][c] = who;
      v = findWin(b, r, c) ? (maxing ? 1e6 + depth : -1e6 - depth)
        : minimax(b, depth - 1, alpha, beta, !maxing, p, filled + 1);
      b[r][c] = 0;
      if (maxing) { best = Math.max(best, v); alpha = Math.max(alpha, v); }
      else { best = Math.min(best, v); beta = Math.min(beta, v); }
      if (beta <= alpha) break;
    }
    return best;
  }
  function pickColumn(board, moves, p, lvl) {
    var b = board.map(function (row) { return row.slice(); });
    var valid = ORDER.filter(function (c) { return dropRow(b, c) >= 0; });
    if (lvl === 0 && Math.random() < 0.35) {
      return { c: valid[Math.floor(Math.random() * valid.length)], v: 0 };
    }
    var bestC = valid[0], bestV = -Infinity;
    valid.forEach(function (c) {
      var r = dropRow(b, c);
      b[r][c] = p;
      var v = findWin(b, r, c) ? 1e7
        : minimax(b, DEPTH[lvl] - 1, -Infinity, Infinity, false, p, moves + 1) +
          Math.random() * (lvl === 2 ? 0.5 : 4);
      b[r][c] = 0;
      if (v > bestV) { bestV = v; bestC = c; }
    });
    return { c: bestC, v: bestV };
  }
  function maybeCpu() {
    if (mode !== 'cpu' || !playing || !S || S.phase !== 'play' || S.turn === humanColor) return;
    var token = ++cpuToken;
    var wait = Math.max(reduced ? 0.25 : 0.45,
      (fallingUntil - performance.now()) / 1000 + 0.15);
    after(wait, function () {
      if (token !== cpuToken || mode !== 'cpu' || !playing || !S ||
          S.phase !== 'play' || S.turn === humanColor) return;
      applyMove(S.turn, pickColumn(S.board, S.moves.length, S.turn, level).c);
    });
  }

  /* ---------- text ---------- */
  function lastText() {
    var v = view(); if (!v) return '';
    if (!v.last) {
      return MARKS[v.turn] + ' ' + nameOf(v.turn) + verb(v.turn, ' drops', ' drop') + ' the first disc.';
    }
    var L = v.last;
    var s = MARKS[L.p] + ' ' + nameOf(L.p) + verb(L.p, ' drops', ' drop') +
      ' in column ' + (L.c + 1) + '.';
    if (v.phase === 'end') {
      s += v.winner === -1 ? ' Rack full — a draw.'
        : ' Four in a row — ' + nameOf(v.winner) + verb(v.winner, ' wins!', ' win!');
    } else {
      s += ' ' + MARKS[v.turn] + ' ' + nameOf(v.turn) + ' to play.';
    }
    return s;
  }

  /* ---------- rendering (DOM rack: every column is a real button) ---------- */
  function render() {
    var v = view(); if (!v) return;
    var board = viewBoard(v);
    var focusCol = null;
    if (boardEl.contains(document.activeElement) && document.activeElement.dataset) {
      focusCol = document.activeElement.dataset.c;
    }
    boardEl.innerHTML = '';
    var winSet = {};
    (v.winLine || []).forEach(function (cell) { winSet[cell[0] + '-' + cell[1]] = true; });
    var ghostRow = myTurn() ? dropRow(board, hoverCol) : -1;
    for (var c = 0; c < C; c++) {
      (function (c) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.c = c;
        btn.className = 'col' + (hintCol === c ? ' hinting' : '');
        var filled = 0;
        for (var r = 0; r < R; r++) if (board[r][c]) filled++;
        btn.setAttribute('aria-label', filled === R
          ? 'Column ' + (c + 1) + ' is full'
          : 'Drop a disc in column ' + (c + 1) + ' (' + filled + ' of 6 discs)');
        if (filled === R) btn.setAttribute('aria-disabled', 'true');
        for (var r2 = 0; r2 < R; r2++) {
          var cell = document.createElement('span');
          var p = board[r2][c];
          var isLast = v.last && v.last.r === r2 && v.last.c === c;
          cell.className = 'cell' + (isLast ? ' last' : '') +
            (winSet[r2 + '-' + c] ? ' win' : '');
          if (p) {
            var disc = document.createElement('span');
            disc.className = 'disc p' + p + (isLast && !reduced ? ' falling' : '');
            if (isLast) disc.style.setProperty('--fall', r2 + 1);
            cell.appendChild(disc);
          } else if (r2 === ghostRow && c === hoverCol) {
            var ghost = document.createElement('span');
            ghost.className = 'disc ghost p' + v.turn;
            cell.appendChild(ghost);
          }
          btn.appendChild(cell);
        }
        btn.addEventListener('click', function (ev) {
          if (ev.detail > 0) ev.currentTarget.blur();
          humanMove(c);
        });
        btn.addEventListener('pointerenter', function () { setHover(c); });
        btn.addEventListener('focus', function () { setHover(c); });
        boardEl.appendChild(btn);
      })(c);
    }
    if (focusCol !== null && focusCol !== undefined) {
      var again = boardEl.querySelector('[data-c="' + focusCol + '"]');
      if (again) again.focus({ preventScroll: true });
    }
    /* hover disc above the chosen column */
    hoverRow.innerHTML = '';
    if (v.phase === 'play' && (myTurn() || mode === 'duo')) {
      var hd = document.createElement('span');
      hd.className = 'disc p' + v.turn;
      hd.style.left = ((hoverCol + 0.5) * 100 / C) + '%';
      hoverRow.appendChild(hd);
    }
    var reds = 0, yellows = 0;
    v.moves.forEach(function (m) { if (m[1] === 1) reds++; else yellows++; });
    hudModeName.textContent = mode === 'cpu' ? 'vs Computer · ' + LEVELS[level]
      : mode === 'duo' ? '2 players' : 'Online';
    $('sb-name-1').textContent = nameOf(1);
    $('sb-name-2').textContent = nameOf(2);
    $('sb-score-1').textContent = sessionWins[1];
    $('sb-score-2').textContent = sessionWins[2];
    $('sb-side-1').classList.toggle('turn', v.phase === 'play' && v.turn === 1);
    $('sb-side-2').classList.toggle('turn', v.phase === 'play' && v.turn === 2);
    hudTurn.textContent = v.phase !== 'play' ? 'Game over'
      : MARKS[v.turn] + ' ' + nameOf(v.turn) + (myTurn() && mode !== 'duo' ? ' — your turn' : ' to play');
    hudScore.textContent = '● ' + reds + ' · ■ ' + yellows + ' discs';
    hudLeft.textContent = 'Move ' + (v.moves.length + (v.phase === 'play' ? 1 : 0)) +
      (mode === 'cpu' ? ' · ' + LEVELS[level] + ' · you are ' + (humanColor === 1 ? 'red' : 'yellow')
        : mode === 'online' ? ' · you are ' + (myColor() === 1 ? 'red' : 'yellow') : '');
    hintEl.textContent = v.phase !== 'play' ? ''
      : myTurn() ? 'Tap a column. Four in a row wins.'
      : mode === 'cpu' ? 'Computer is thinking…'
      : 'Waiting for your rival…';
    resultEl.textContent = performance.now() < msgUntil ? msgOverride : lastText();
    undoBtn.disabled = mode === 'online' || !S || S.phase !== 'play' || !S.moves.length ||
      (mode === 'cpu' && (S.turn !== humanColor || S.moves.length <= (humanColor === 2 ? 1 : 0)));
    hintBtn.disabled = !myTurn();
  }
  function setHover(c) {
    if (hoverCol === c || !playing) return;
    hoverCol = c;
    render();
  }

  /* ---------- human input ---------- */
  function humanMove(c) {
    var v = view(); if (!v || v.phase !== 'play') return;
    hoverCol = c;
    if (dropRow(viewBoard(v), c) < 0) {
      sBad(); render();
      say('Column ' + (c + 1) + ' is full — pick another column.');
      return;
    }
    if (!myTurn()) {
      say(mode === 'cpu' ? 'Wait for the Computer to play.' : 'Wait for your rival to play.');
      sBad(); return;
    }
    if (mode === 'online' && mySlot === 1) {
      localLock = true; hintCol = -1; render();
      var m = { k: 'move', c: c };
      if (!room.sendDirect(m, { reliable: true })) room.send('move', m);
      return;
    }
    applyMove(mode === 'duo' ? S.turn : myColor(), c);
  }
  undoBtn.addEventListener('click', function (ev) { ev.currentTarget.blur(); undo(); });
  hintBtn.addEventListener('click', function (ev) {
    ev.currentTarget.blur();
    var v = view();
    if (!v || v.phase !== 'play' || !myTurn()) return;
    var board = viewBoard(v), p = v.turn, other = 3 - p;
    var pick = pickColumn(board, v.moves.length, p, 2);
    hintCol = pick.c; hoverCol = pick.c;
    var r = dropRow(board, pick.c), why;
    board[r][pick.c] = p;
    var wins = !!findWin(board, r, pick.c);
    board[r][pick.c] = 0;
    var blocks = false;
    if (!wins) {
      board[r][pick.c] = other;
      blocks = !!findWin(board, r, pick.c);
      board[r][pick.c] = 0;
    }
    why = wins ? ' — it completes four in a row.'
      : blocks ? ' — it blocks a four before it lands.'
      : pick.c === 3 ? ' — the middle column joins the most lines.'
      : ' — it builds the strongest line.';
    sClick(); render();
    say('Hint: drop in column ' + (pick.c + 1) + why);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (e.key === 'Escape' && fsElement()) return;   // Esc leaves fullscreen, no pause
      if (panelOpen && paused) { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if ((e.key === 'z' || e.key === 'Z') && playing && !panelOpen) { undo(); return; }
    if (!playing || panelOpen) return;
    if (e.key >= '1' && e.key <= '7') { humanMove(+e.key - 1); return; }
    if ((e.key === ' ' || e.key === 'Enter') &&
        !/BUTTON/.test(document.activeElement.tagName)) {
      humanMove(hoverCol); e.preventDefault(); return;
    }
    var left = e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A';
    var right = e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D';
    if (!left && !right && e.key !== 'ArrowDown') return;
    if (e.key === 'ArrowDown') { humanMove(hoverCol); e.preventDefault(); return; }
    if (left || right) {
      var nc = clamp(hoverCol + (left ? -1 : 1), 0, C - 1);
      setHover(nc); sClick();
      var btn = boardEl.querySelector('[data-c="' + nc + '"]');
      if (btn && boardEl.contains(document.activeElement)) btn.focus({ preventScroll: true });
      e.preventDefault();
    }
  });

  /* ---------- panels / game over ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, text, primary, pf, secondary, sf) {
    $('ov-title').textContent = eyebrow;
    $('ov-name').textContent = title;
    $('ov-text').textContent = text;
    var p = $('ov-primary'), s = $('ov-secondary');
    p.textContent = primary; s.textContent = secondary;
    primaryFn = pf; secondaryFn = sf;
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() { overlayEl.classList.add('hidden'); panelOpen = false; paused = false; }
  $('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  $('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function gameOverPanel() {
    var v = view();
    if (!v || v.phase !== 'end' || panelOpen) return;
    var w = v.winner;
    var youWon = mode === 'duo' || w < 0 ? null : isYou(w);
    if (youWon) sWin(); else if (youWon === false) sLose(); else sClick();
    var stText = '';
    if (mode === 'cpu') {
      var st = store('stats-' + level) || { w: 0, l: 0, d: 0 };
      stText = '\n' + LEVELS[level] + ': ' + st.w + (st.w === 1 ? ' win' : ' wins') + ' · ' +
        st.l + (st.l === 1 ? ' loss' : ' losses') + ' · ' +
        st.d + (st.d === 1 ? ' draw' : ' draws') + '.';
    }
    showPanel(Math.ceil(v.moves.length / 2) + ' moves',
      w < 0 ? 'A draw!' : mode === 'duo' ? nameOf(w) + ' wins!' : youWon ? 'You win!' : nameOf(w) + ' wins',
      (w < 0 ? 'The rack is full with no line of four.'
        : MARKS[w] + ' ' + nameOf(w) + verb(w, ' makes', ' make') + ' four in a row.') + stText +
        (mode === 'online' ? '\nPlay again if your rival agrees too — colours swap.' : ''),
      'Play again', function () {
        hidePanel();
        if (mode === 'online') requestRematch();
        else startLocal(mode, true);
      },
      'Main menu', openMenu);
  }

  /* ---------- online: host arbitrates (turn-based) ---------- */
  function snapshot() {
    return {
      seq: ++stateSeq, moves: S.moves, turn: S.turn, redSlot: redSlot,
      phase: S.phase, winner: S.winner, winLine: S.winLine, last: S.last
    };
  }
  function broadcast() { if (room) room.replaceState(snapshot()); }
  /* Firebase RTDB deletes null and empty arrays/objects and stores arrays
     as numeric-key objects, so a relayed snapshot can arrive without
     moves/winLine/last: rebuild them on receipt (indices preserved). */
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      var a = [];
      Object.keys(v).forEach(function (k) { a[+k] = v[k]; });
      for (var i = 0; i < a.length; i++) if (a[i] === undefined) a[i] = null;
      return a;
    }
    return [];
  }
  function normalizeSnapshot(snap) {
    snap.moves = asArray(snap.moves).map(function (m) { return asArray(m); });
    snap.winLine = snap.winLine ? asArray(snap.winLine).map(function (c) { return asArray(c); }) : null;
    snap.last = snap.last && typeof snap.last === 'object' ? snap.last : null;
    snap.turn = snap.turn === 2 ? 2 : 1;
    snap.redSlot = snap.redSlot === 1 ? 1 : 0;
    snap.phase = snap.phase === 'end' ? 'end' : 'play';
    snap.winner = typeof snap.winner === 'number' ? snap.winner : 0;
    return snap;
  }
  function hostReceive(m) {
    if (!room || !room.isHost || !S) return;
    if (m.k === 'move') applyMove(redSlot === 1 ? 1 : 2, m.c);  // guest colour; validates turn and column
    else if (m.k === 'again') { againPeer = true; checkRematch(); }
  }
  function applySnapshot(snap) {
    if (!snap || snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }  // host is authoritative
    var wasEnd = G && G.phase === 'end';
    snap = normalizeSnapshot(snap);
    appliedSeq = snap.seq; G = snap; redSlot = snap.redSlot;
    localLock = false; hintCol = -1; msgUntil = 0;
    if (snap.last) {
      hoverCol = snap.last.c;
      fallingUntil = performance.now() + (reduced ? 0 : 400);
      sDrop(snap.last.p);
      after(reduced ? 0.01 : 0.6, function () { render(); });
    }
    if (snap.phase === 'play' && panelOpen) hidePanel();   // rematch started
    if (snap.phase === 'play') { againMe = false; againPeer = false; winCounted = false; }
    if (snap.phase === 'end' && snap.winner > 0 && !winCounted) {
      winCounted = true; sessionWins[snap.winner]++;
    }
    render();
    if (snap.phase === 'end' && !wasEnd) after(reduced ? 0.4 : 1.1, gameOverPanel);
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Game over', 'Rematch?', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave game', openMenu);
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel(); counted = false; winCounted = false; timers = []; hintCol = -1; hoverCol = 3;
    redSlot = 1 - redSlot;               // colours swap, red still first
    resetGame();
    broadcast(); render();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; counted = false; winCounted = false;
    sessionWins = { 1: 0, 2: 0 };
    localLock = false; hintCol = -1; hoverCol = 3;
    againMe = false; againPeer = false; timers = [];
    stateSeq = 0; appliedSeq = 0; G = null; waitingShown = false;
    redSlot = 0;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudEl.classList.remove('hidden');
    hidePanel();
    hudModeName.textContent = 'Online';
    hudTurn.textContent = 'Stacking the discs…';
    if (r.isHost) {
      resetGame();
      broadcast(); render();
    } else {
      resultEl.textContent = 'Stacking the discs…';
    }
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    function onMsg(m) {
      if (!m || m.mine) return;
      lastPeerSeen = performance.now();
      var d = m.d || m;
      if (!d.k && m.type) d = { k: m.type, c: d.c };
      hostReceive(d);
    }
    r.on('event', onMsg);
    r.on('direct-message', onMsg);
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', 'Game over', text, 'Main menu', openMenu, 'Main menu', openMenu);
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- screens ---------- */
  function startLocal(m, keepScore) {
    leaveOnline();
    mode = m; playing = true; paused = false; counted = false; winCounted = false; timers = [];
    if (!keepScore) sessionWins = { 1: 0, 2: 0 };
    hintCol = -1; hoverCol = 3; cpuToken++;
    var played = store('played') || 0;
    if (m === 'cpu') {
      humanColor = colorChoice ? colorChoice : (played % 2 === 0 ? 1 : 2);
      store('mode', 0); store('level', level);
    } else {
      store('mode', 1);
    }
    store('played', played + 1);
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudEl.classList.remove('hidden');
    hidePanel();
    resetGame();
    render();
    if (m === 'cpu') maybeCpu();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false; hintCol = -1; timers = []; cpuToken++;
    hidePanel();
    stageEl.classList.add('hidden'); hudEl.classList.add('hidden');
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function pauseGame() {
    if (!playing || panelOpen) return;
    var v = view(); if (!v || v.phase !== 'play') return;
    if (mode === 'online') {
      showPanel('Paused', 'Four in a Row', 'Online games keep going — your rival can still play.',
        'Resume', hidePanel, 'Leave game', openMenu);
    } else {
      paused = true;
      showPanel('Paused', 'Four in a Row', hudScore.textContent + ' · ' + hudLeft.textContent + '.',
        'Resume', hidePanel, 'Main menu', openMenu);
    }
  }
  function updateRecord() {
    var st = store('stats-' + level) || { w: 0, l: 0, d: 0 };
    var played = store('played') || 0;
    recordEl.textContent = (st.w || st.l || st.d || played)
      ? LEVELS[level] + ': ' + st.w + (st.w === 1 ? ' win' : ' wins') + ' · ' +
        st.l + (st.l === 1 ? ' loss' : ' losses') + ' · ' +
        st.d + (st.d === 1 ? ' draw' : ' draws') +
        (played ? ' · ' + played + (played === 1 ? ' game' : ' games') + ' played' : '')
      : '';
  }

  function segGroup(selector, attr, current, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      var val = +b.dataset[attr];
      b.setAttribute('aria-pressed', String(val === current));
      b.classList.toggle('on', val === current);
      b.addEventListener('click', function () {
        apply(val); sClick();
        document.querySelectorAll(selector).forEach(function (x) {
          var xv = +x.dataset[attr];
          x.classList.toggle('on', xv === val);
          x.setAttribute('aria-pressed', String(xv === val));
        });
        b.blur();
      });
    });
  }
  segGroup('.seg-btn.lvl', 'level', level, function (v) {
    level = v; store('level', v); updateRecord();
  });
  segGroup('.seg-btn.col', 'color', colorChoice, function (v) { colorChoice = v; store('color', v); });
  $('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  $('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  $('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Four in a Row', onReady: startOnline, onCancel: openMenu });
  });
  $('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  var soundBtn = $('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  });
  syncSound(); updateRecord();

  /* fullscreen: red button inside the game, also in the menu.
     iPhone Safari has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });

  /* mini ping bottom-left, online only; relay shown honestly */
  var pingAt = 0;
  function syncPing(now) {
    if (!playing || mode !== 'online' || !room) { pingEl.classList.add('hidden'); return; }
    pingEl.classList.remove('hidden');
    if (now - pingAt < 2000 || !room.netStats) return;
    pingAt = now;
    try {
      room.netStats().then(function (st) {
        if (!playing || mode !== 'online') return;
        if (st && st.rtt != null) {
          pingMs.textContent = st.rtt + ' ms';
          pingEl.className = st.rtt <= 100 ? '' : st.rtt <= 200 ? 'warn' : 'bad';
        } else {
          pingMs.textContent = 'relay';
          pingEl.className = 'warn';
        }
      }).catch(function () { /* keep last reading */ });
    } catch (err) { /* keep last reading */ }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- main loop: timers + online heartbeat ---------- */
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    syncPing(now);
    var dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 'online')) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
    }
    if (mode === 'online' && room && playing) {
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} }
      var v = view();
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && v && v.phase === 'play') { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && v && v.phase === 'play' && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu);
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
  }
  resetGame();
  playing = false;
  requestAnimationFrame(frame);
})();
