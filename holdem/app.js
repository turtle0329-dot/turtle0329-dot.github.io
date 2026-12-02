/* 거북이 홀덤 - 화면과 온라인 연결
   방장 브라우저가 게임을 진행하고, 참가자는 PeerJS(P2P)로 방장에게 접속합니다. */
(function () {
  'use strict';
  const E = window.HoldemEngine;
  const PREFIX = 'turtle0329-holdem-v1-';
  const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const root = document.getElementById('app');

  const app = {
    role: null, peer: null, conn: null, conns: new Map(), game: null,
    myId: null, state: null, code: '', name: '', raiseTo: null,
    eq: { key: '', val: null }, turnEnd: 0, nextEnd: 0, gameTimer: null, attempt: 0,
  };

  // ---------- 도우미 ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat(2)) {
      if (k == null || k === false) continue;
      el.append(k.nodeType ? k : String(k));
    }
    return el;
  }
  const fmt = n => Number(n).toLocaleString('ko-KR');
  const isBetting = s => ['preflop', 'flop', 'turn', 'river'].includes(s.stage);

  function card(c, size) {
    const cls = 'card' + (size ? ' ' + size : '');
    if (!c) return h('div', { class: cls + ' empty' });
    if (c === '??') return h('div', { class: cls + ' back', 'aria-label': '뒤집힌 카드' });
    const r = c[0] === 'T' ? '10' : c[0];
    const red = c[1] === 'h' || c[1] === 'd';
    return h('div', { class: cls + (red ? ' red' : ''), 'aria-label': SUIT[c[1]] + r },
      h('span', { class: 'r' }, r), h('span', { class: 's' }, SUIT[c[1]]));
  }
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2500);
  }
  function loadName() { try { return localStorage.getItem('holdem-name') || ''; } catch (e) { return ''; } }
  function saveName(n) { try { localStorage.setItem('holdem-name', n); } catch (e) { /* 무시 */ } }
  function cleanName(n) { return String(n || '').replace(/\s+/g, ' ').trim().slice(0, 10) || '플레이어'; }
  function makeCode() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const a = new Uint32Array(4); crypto.getRandomValues(a);
    return Array.from(a, x => A[x % A.length]).join('');
  }
  function shareUrl() { return location.origin + location.pathname + '?room=' + app.code; }
  function copyLink() {
    const url = shareUrl();
    const fallback = () => window.prompt('이 링크를 복사해서 친구에게 보내세요', url);
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(() => toast('초대 링크를 복사했어요'), fallback);
    } else fallback();
  }

  // ---------- 족보표 ----------
  const RULES = [
    ['로열 플러시', '같은 무늬 10·J·Q·K·A', 'As Ks Qs Js Ts'],
    ['스트레이트 플러시', '같은 무늬로 숫자 연속 5장', '9h 8h 7h 6h 5h'],
    ['포카드', '같은 숫자 4장', 'Qs Qh Qd Qc 5s'],
    ['풀하우스', '트리플 + 원 페어', 'Jd Jh Js 4c 4d'],
    ['플러시', '같은 무늬 5장', 'Ad Jd 8d 6d 2d'],
    ['스트레이트', '숫자 연속 5장 (무늬 무관)', 'Tc 9d 8h 7s 6c'],
    ['트리플', '같은 숫자 3장', '7s 7h 7d Kc 2s'],
    ['투 페어', '페어 2개', 'As Ad 9c 9h 4s'],
    ['원 페어', '같은 숫자 2장', 'Ks Kh 8d 5c 2h'],
    ['하이 카드', '아무것도 없으면 높은 카드 순', 'Ah Jd 8c 5s 3h'],
  ];
  function openRules() {
    const close = () => m.remove();
    const m = h('div', { class: 'modal', onclick: e => { if (e.target === m) close(); } },
      h('div', { class: 'modal-box', role: 'dialog', 'aria-label': '족보표' },
        h('div', { class: 'modal-head' }, h('h2', null, '족보표'), h('button', { class: 'link', onclick: close }, '닫기')),
        h('p', { class: 'muted' }, '위에 있을수록 강해요. 내 카드 2장 + 바닥 카드 5장 중 가장 좋은 5장으로 겨룹니다.'),
        h('ol', { class: 'rules' }, RULES.map(([n, d, cs]) =>
          h('li', null, h('div', null, h('b', null, n), h('span', { class: 'muted' }, d)),
            h('div', { class: 'mini' }, cs.split(' ').map(c => card(c, 'sm'))))))));
    document.body.append(m);
  }

  // ---------- 로비 ----------
  function renderLobby(err) {
    app.state = null;
    const room = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    const nameIn = h('input', { id: 'name', maxlength: '10', placeholder: '닉네임 (최대 10자)', autocomplete: 'off' });
    nameIn.value = loadName();
    const codeIn = h('input', { id: 'code', maxlength: '4', placeholder: '방 코드 4자리', autocomplete: 'off', class: 'code-input' });
    codeIn.value = room;
    const go = mode => {
      const name = nameIn.value.trim();
      if (!name) { toast('닉네임을 입력하세요'); nameIn.focus(); return; }
      app.name = cleanName(name); saveName(app.name);
      if (typeof window.Peer !== 'function') {
        renderLobby('온라인 연결 모듈을 불러오지 못했습니다. 새로고침하거나 다른 네트워크에서 시도해 주세요.');
        return;
      }
      if (mode === 'host') return startHost();
      const code = codeIn.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length !== 4) { toast('방 코드 4자리를 입력하세요'); codeIn.focus(); return; }
      startJoin(code);
    };
    nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') go(room ? 'join' : 'host'); });
    codeIn.addEventListener('keydown', e => { if (e.key === 'Enter') go('join'); });

    root.replaceChildren(h('div', { class: 'lobby' },
      h('div', { class: 'logo', 'aria-hidden': 'true' }, '🐢'),
      h('h1', null, '거북이 홀덤'),
      h('p', { class: 'muted' }, '친구와 함께하는 텍사스 홀덤 · 가상 칩'),
      err ? h('p', { class: 'error' }, err) : null,
      h('label', { for: 'name' }, '닉네임'), nameIn,
      room
        ? [h('p', { class: 'invite' }, '초대받은 방 ', h('b', null, room)),
           h('button', { class: 'btn primary', onclick: () => go('join') }, '참가하기')]
        : [h('button', { class: 'btn primary', onclick: () => go('host') }, '방 만들기'),
           h('div', { class: 'divider' }, '또는 친구 방에 참가'),
           codeIn,
           h('button', { class: 'btn', onclick: () => go('join') }, '방 참가')],
      h('div', { class: 'links' },
        h('button', { class: 'link', onclick: openRules }, '족보표 보기'),
        h('a', { href: '/', class: 'link' }, '← 홈으로'))));
  }
  function renderStatus(msg) {
    root.replaceChildren(h('div', { class: 'lobby' },
      h('div', { class: 'logo', 'aria-hidden': 'true' }, '🐢'), h('p', { class: 'center' }, msg)));
  }

  // ---------- 방장 ----------
  function startHost() {
    const attempt = ++app.attempt;
    renderStatus('방을 만드는 중…');
    app.role = 'host'; app.myId = 'host'; app.code = makeCode();
    app.game = new E.Game(); app.conns.clear();
    const peer = new window.Peer(PREFIX + app.code, { debug: 0 });
    app.peer = peer;
    peer.on('open', () => {
      app.game.addPlayer('host', app.name);
      broadcast();
      if (!app.gameTimer) app.gameTimer = setInterval(() => { if (app.game && app.game.tick(Date.now())) broadcast(); }, 500);
    });
    peer.on('connection', conn => {
      conn.on('data', m => onHostMsg(conn, m));
      conn.on('close', () => {
        if (app.conns.delete(conn.peer)) { app.game.removePlayer(conn.peer); broadcast(); }
      });
      conn.on('error', () => {});
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) { /* 무시 */ } });
    peer.on('error', e => {
      if (attempt !== app.attempt) return;
      if (e.type === 'unavailable-id' && !app.state) { peer.destroy(); startHost(); return; }
      if (!app.state) renderLobby('방을 만들지 못했습니다 (' + e.type + '). 이 네트워크에서 연결이 막혀 있을 수 있어요.');
    });
    setTimeout(() => {
      if (attempt === app.attempt && !app.state) {
        try { peer.destroy(); } catch (e) { /* 무시 */ }
        renderLobby('연결 서버에 접속하지 못했습니다. 이 네트워크에서 연결이 막혀 있을 수 있어요.');
      }
    }, 20000);
  }
  function onHostMsg(conn, m) {
    if (!m || typeof m !== 'object') return;
    const g = app.game;
    if (m.t === 'join') {
      const err = g.addPlayer(conn.peer, cleanName(m.name));
      if (err) {
        try { conn.send({ t: 'error', msg: err, fatal: true }); } catch (e) { /* 무시 */ }
        setTimeout(() => conn.close(), 500);
        return;
      }
      app.conns.set(conn.peer, conn);
      broadcast();
      return;
    }
    if (!app.conns.has(conn.peer)) return;
    let err = null;
    if (m.t === 'act') err = g.act(conn.peer, String(m.action), m.amount);
    else if (m.t === 'rebuy') err = g.rebuy(conn.peer);
    if (err) { try { conn.send({ t: 'error', msg: err }); } catch (e) { /* 무시 */ } }
    broadcast();
  }
  function broadcast() {
    const g = app.game;
    for (const [id, c] of app.conns) {
      if (c.open) { try { c.send({ t: 'state', s: g.view(id) }); } catch (e) { /* 무시 */ } }
    }
    onState(g.view('host'));
  }
  function hostStart() {
    const err = app.game.startHand();
    if (err) toast(err);
    broadcast();
  }

  // ---------- 참가자 ----------
  function startJoin(code) {
    const attempt = ++app.attempt;
    renderStatus('방에 접속하는 중…');
    app.role = 'guest'; app.code = code;
    const peer = new window.Peer(undefined, { debug: 0 });
    app.peer = peer;
    let ended = false;
    const fail = msg => {
      if (ended || attempt !== app.attempt) return;
      ended = true;
      try { peer.destroy(); } catch (e) { /* 무시 */ }
      renderLobby(msg);
    };
    peer.on('open', id => {
      app.myId = id;
      const conn = peer.connect(PREFIX + code, { reliable: true });
      app.conn = conn;
      conn.on('open', () => conn.send({ t: 'join', name: app.name }));
      conn.on('data', m => {
        if (!m || ended) return;
        if (m.t === 'state') onState(m.s);
        else if (m.t === 'error') { if (m.fatal) fail(m.msg); else toast(m.msg); }
      });
      conn.on('close', () => fail('방장과 연결이 끊겼습니다. 방장이 창을 닫았거나 네트워크가 끊겼을 수 있어요.'));
    });
    peer.on('error', e => fail(e.type === 'peer-unavailable'
      ? '방을 찾을 수 없습니다. 코드를 확인하고, 방장이 게임 창을 열어 두었는지 확인해 주세요.'
      : '연결 오류 (' + e.type + ')'));
    setTimeout(() => { if (!app.state) fail('연결 시간이 초과됐습니다. 이 네트워크에서 P2P 연결이 막혀 있을 수 있어요.'); }, 20000);
  }

  function send(action, amount) {
    if (app.role === 'host') {
      const err = app.game.act('host', action, amount);
      if (err) toast(err);
      broadcast();
    } else if (app.conn && app.conn.open) {
      app.conn.send({ t: 'act', action, amount });
    }
  }
  function rebuy() {
    if (app.role === 'host') { const err = app.game.rebuy('host'); if (err) toast(err); broadcast(); }
    else if (app.conn && app.conn.open) app.conn.send({ t: 'rebuy' });
  }

  // ---------- 화면 ----------
  function onState(s) {
    const prev = app.state;
    app.state = s;
    app.turnEnd = s.turnLeft != null ? Date.now() + s.turnLeft : 0;
    app.nextEnd = s.nextIn != null ? Date.now() + s.nextIn : 0;
    if (!prev || prev.turn !== s.turn || prev.handNo !== s.handNo || prev.stage !== s.stage) app.raiseTo = null;
    render();
  }

  function render() {
    const s = app.state;
    const me = s.players[s.me];
    const isHost = app.role === 'host';
    root.replaceChildren(h('div', { class: 'game' },
      h('div', { class: 'top' },
        h('a', { href: '/', class: 'brand' }, '🐢 거북이 홀덤'),
        h('button', { class: 'chip-btn', onclick: copyLink }, '방 ', h('b', null, app.code), ' · 초대 링크')),
      isHost ? h('p', { class: 'host-note' }, '방장입니다. 이 창을 닫으면 모두의 게임이 끝나요.') : null,
      s.stage === 'waiting' ? renderWaiting(s, me, isHost) : renderTable(s, me, isHost),
      h('div', { class: 'foot' },
        h('button', { class: 'link', onclick: openRules }, '족보표'),
        ` · 블라인드 ${s.sb}/${s.bb} · 시작 칩 ${fmt(E.START_CHIPS)}`)));
    updateTimers();
  }

  function renderWaiting(s, me, isHost) {
    const n = s.players.filter(p => p.connected).length;
    const ready = s.players.filter(p => p.connected && p.chips > 0).length;
    return h('section', { class: 'panel' },
      h('h2', null, '대기실'),
      h('p', { class: 'muted' }, '친구에게 초대 링크를 보내세요. 2~8명이 함께할 수 있어요.'),
      h('div', { class: 'share' }, h('div', { class: 'code-big' }, app.code),
        h('button', { class: 'btn', onclick: copyLink }, '초대 링크 복사')),
      h('ul', { class: 'plist' }, s.players.filter(p => p.connected).map(p => {
        const i = s.players.indexOf(p);
        return h('li', null, h('span', null, p.name),
          i === 0 ? h('span', { class: 'tag' }, '방장') : null,
          i === s.me ? h('span', { class: 'tag' }, '나') : null,
          h('span', { class: 'muted', style: 'margin-left:auto' }, '🪙 ' + fmt(p.chips)));
      })),
      me && me.chips === 0 ? h('button', { class: 'btn', onclick: rebuy }, `칩 다시 받기 (${fmt(E.START_CHIPS)})`) : null,
      isHost
        ? h('button', { class: 'btn primary', disabled: ready < 2, onclick: hostStart },
            ready < 2 ? `친구를 기다리는 중… (${n}명)` : `게임 시작 (${n}명)`)
        : h('p', { class: 'muted center' }, '방장이 게임을 시작하기를 기다리는 중…'));
  }

  function renderTable(s, me, isHost) {
    return h('div', null,
      h('div', { class: 'felt' },
        h('div', { class: 'board' }, [0, 1, 2, 3, 4].map(i => card(s.board[i]))),
        h('div', { class: 'pot' }, '팟 ', h('b', null, fmt(s.pot))),
        s.stage === 'showdown' ? renderResult(s, isHost) : null),
      h('div', { class: 'seats' }, s.players.map((p, i) => (p.connected || p.inHand) ? seat(s, p, i) : null)),
      me ? renderMe(s, me) : null,
      h('div', { class: 'log' }, s.log.slice().reverse().map(l => h('div', null, l))));
  }

  function seat(s, p, i) {
    const cls = ['seat'];
    if (i === s.turn) cls.push('turn');
    if (i === s.me) cls.push('me');
    if (p.inHand && p.folded) cls.push('folded');
    if (!p.inHand) cls.push('out');
    if (!p.connected) cls.push('gone');
    const status = !p.connected ? '퇴장' : !p.inHand ? (p.chips === 0 ? '파산' : '다음 판부터') : (p.allIn ? '올인' : p.lastAction);
    return h('div', { class: cls.join(' ') },
      h('div', { class: 'seat-top' },
        h('span', { class: 'pname' }, p.name),
        i === s.me ? h('span', { class: 'tag' }, '나') : null,
        i === s.dealer ? h('span', { class: 'badge d' }, 'D') : null,
        i === s.sbI ? h('span', { class: 'badge' }, 'SB') : null,
        i === s.bbI ? h('span', { class: 'badge' }, 'BB') : null),
      h('div', { class: 'seat-mid' },
        h('span', null, '🪙 ' + fmt(p.chips)),
        p.bet > 0 ? h('span', { class: 'bet' }, fmt(p.bet)) : null),
      h('div', { class: 'seat-bot' },
        h('span', { class: 'act' }, status || ''),
        i === s.me ? null : h('div', { class: 'mini' }, p.hole.map(c => card(c, 'sm')))),
      p.handName ? h('div', { class: 'hname' }, p.handName) : null,
      i === s.turn ? h('div', { class: 'timer-bar' }, h('span', { class: 'timer-fill' })) : null);
  }

  function renderResult(s, isHost) {
    const r = s.result;
    if (!r) return null;
    return h('div', { class: 'result' },
      r.winners.map(w => h('div', null, '🏆 ', h('b', null, w.name), ` +${fmt(w.amount)}`,
        w.hand ? h('span', { class: 'muted' }, ' · ' + w.hand) : null,
        r.fold ? h('span', { class: 'muted' }, ' · 모두 폴드') : null)),
      h('div', { class: 'next' },
        h('span', { id: 'next-count' }, ''),
        isHost ? h('button', { class: 'btn small', onclick: () => { app.game.nextAt = 0; if (app.game.tick(Date.now())) broadcast(); } }, '바로 다음 판') : null));
  }

  function eqText() { return app.eq.val == null ? '계산 중…' : Math.round(app.eq.val * 100) + '%'; }
  function helper(s, me) {
    if (!me.hole.length) return null;
    const hand = E.evaluate(me.hole.concat(s.board));
    const opps = s.players.filter((p, i) => i !== s.me && p.inHand && !p.folded).length;
    const live = me.inHand && !me.folded && s.stage !== 'showdown' && opps > 0;
    if (live) {
      const key = me.hole.join() + '|' + s.board.join() + '|' + opps;
      if (app.eq.key !== key) {
        app.eq = { key, val: null };
        setTimeout(() => {
          if (app.eq.key !== key) return;
          app.eq.val = E.equity(me.hole, s.board, opps, 1500);
          const el = document.getElementById('eq');
          if (el) el.textContent = eqText();
        }, 30);
      }
    }
    return [
      h('div', { class: 'hand-name' }, me.folded ? '폴드함' : hand.name),
      live ? h('div', { class: 'eq' }, '예상 승률 ', h('b', { id: 'eq' }, eqText()), h('span', { class: 'muted' }, ` · 상대 ${opps}명`)) : null,
    ];
  }

  function renderMe(s, me) {
    const parts = [];
    parts.push(h('div', { class: 'my-cards' },
      me.hole.length
        ? [me.hole.map(c => card(c, 'lg')), h('div', { class: 'helper' }, helper(s, me))]
        : h('p', { class: 'muted' }, me.chips === 0 ? '칩이 모두 떨어졌어요' : '다음 판부터 참여해요')));
    if (isBetting(s) && s.turn === s.me) parts.push(actions(s, me));
    else if (isBetting(s) && s.turn >= 0) {
      parts.push(h('div', { class: 'waiting-turn' }, h('b', null, s.players[s.turn].name), '님 차례 · ', h('span', { id: 'turn-count' }, '')));
    }
    if (me.chips === 0 && !(me.inHand && isBetting(s))) {
      parts.push(h('button', { class: 'btn', onclick: rebuy }, `칩 다시 받기 (${fmt(E.START_CHIPS)})`));
    }
    return h('section', { class: 'me-panel' }, parts);
  }

  function actions(s, me) {
    const toCall = Math.max(0, s.currentBet - me.bet);
    const maxTo = me.bet + me.chips;
    const othersCan = s.players.some((p, i) => i !== s.me && p.inHand && !p.folded && !p.allIn);
    const canRaise = othersCan && maxTo > s.currentBet && me.chips > toCall;
    const minTo = Math.min(maxTo, s.currentBet + s.minRaise);

    const parts = [
      h('div', { class: 'your-turn' }, '내 차례 · ', h('span', { id: 'turn-count' }, '')),
      h('div', { class: 'act-row' },
        h('button', { class: 'btn fold', onclick: () => send('fold') }, '폴드'),
        toCall > 0
          ? h('button', { class: 'btn call', onclick: () => send('call') }, me.chips <= toCall ? `올인 콜 ${fmt(me.chips)}` : `콜 ${fmt(toCall)}`)
          : h('button', { class: 'btn call', onclick: () => send('check') }, '체크')),
    ];
    if (canRaise) {
      if (app.raiseTo == null) app.raiseTo = minTo;
      const word = s.currentBet === 0 ? '벳' : '레이즈';
      const val = h('span', null, '');
      const slider = h('input', { type: 'range', min: String(minTo), max: String(maxTo), step: '1', class: 'slider', 'aria-label': '베팅 금액' });
      const setTo = v => {
        v = Math.round(v);
        if (v < maxTo) v = Math.max(minTo, Math.round(v / s.sb) * s.sb);
        app.raiseTo = Math.max(minTo, Math.min(maxTo, v));
        slider.value = String(app.raiseTo);
        val.textContent = app.raiseTo === maxTo ? `올인 ${fmt(maxTo)}` : `${word} ${fmt(app.raiseTo)}`;
      };
      slider.addEventListener('input', () => setTo(Number(slider.value)));
      const potAfter = s.pot + toCall;
      const q = (t, v) => h('button', { class: 'btn small', onclick: () => setTo(v) }, t);
      parts.push(h('div', { class: 'raise' },
        h('div', { class: 'quick' },
          q('최소', minTo), q('½팟', s.currentBet + potAfter / 2), q('팟', s.currentBet + potAfter), q('올인', maxTo)),
        slider,
        h('button', { class: 'btn primary', onclick: () => send('raise', app.raiseTo) }, val)));
      setTo(app.raiseTo);
    }
    return h('div', { class: 'actions' }, parts);
  }

  function updateTimers() {
    if (!app.state) return;
    const now = Date.now();
    const tc = document.getElementById('turn-count');
    if (tc) tc.textContent = app.turnEnd ? Math.ceil(Math.max(0, app.turnEnd - now) / 1000) + '초' : '';
    const fill = document.querySelector('.timer-fill');
    if (fill && app.turnEnd) fill.style.width = Math.max(0, (app.turnEnd - now) / E.TURN_MS * 100) + '%';
    const nc = document.getElementById('next-count');
    if (nc) nc.textContent = app.nextEnd ? Math.ceil(Math.max(0, app.nextEnd - now) / 1000) + '초 후 다음 판' : '';
  }

  window.addEventListener('beforeunload', e => {
    if (app.role === 'host' && app.conns.size) { e.preventDefault(); e.returnValue = ''; }
  });
  setInterval(updateTimers, 250);
  renderLobby();
})();
