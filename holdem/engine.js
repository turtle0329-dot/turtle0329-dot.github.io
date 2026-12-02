/* 거북이 홀덤 - 게임 규칙 엔진 (브라우저·Node 공용) */
(function (global) {
  'use strict';

  const RANKS = '23456789TJQKA';
  const SUITS = 'shdc';
  const HAND_NAMES = ['하이 카드', '원 페어', '투 페어', '트리플', '스트레이트', '플러시',
    '풀하우스', '포카드', '스트레이트 플러시', '로열 플러시'];
  const SB = 10, BB = 20, START_CHIPS = 1000, MAX_PLAYERS = 8;
  const TURN_MS = 40000;   // 한 사람당 생각할 시간
  const NEXT_MS = 7000;    // 결과 확인 후 다음 판까지

  // ---------- 카드 ----------
  function newDeck() {
    const d = [];
    for (const s of SUITS) for (const r of RANKS) d.push(r + s);
    return d;
  }
  function secureInt(n) {
    const c = global.crypto;
    if (c && c.getRandomValues) { const a = new Uint32Array(1); c.getRandomValues(a); return a[0] % n; }
    return Math.floor(Math.random() * n);
  }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) { const j = secureInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const rv = c => RANKS.indexOf(c[0]) + 2;

  // ---------- 족보 판정 (2~7장) ----------
  function straightHigh(vals) {
    const set = new Set(vals);
    if (set.has(14)) set.add(1);
    for (let hi = 14; hi >= 5; hi--) {
      let ok = true;
      for (let k = 0; k < 5; k++) if (!set.has(hi - k)) { ok = false; break; }
      if (ok) return hi;
    }
    return 0;
  }
  function kickers(cnt, exclude, n) {
    const out = [];
    for (let v = 14; v >= 2 && out.length < n; v--) if (cnt[v] && !exclude.includes(v)) out.push(v);
    return out;
  }
  function mk(cat, vals) {
    let score = cat;
    for (let i = 0; i < 5; i++) score = score * 15 + (vals[i] || 0);
    const name = cat === 8 && vals[0] === 14 ? HAND_NAMES[9] : HAND_NAMES[cat];
    return { cat, score, name };
  }
  function evaluate(cards) {
    const cnt = new Array(15).fill(0);
    const bySuit = { s: [], h: [], d: [], c: [] };
    for (const c of cards) { const v = rv(c); cnt[v]++; bySuit[c[1]].push(v); }

    let flush = null;
    for (const s of SUITS) if (bySuit[s].length >= 5) flush = bySuit[s].slice().sort((a, b) => b - a);
    if (flush) { const sh = straightHigh(flush); if (sh) return mk(8, [sh]); }

    const trips = [], pairs = [];
    let quad = 0;
    for (let v = 14; v >= 2; v--) {
      if (cnt[v] === 4) quad = quad || v;
      else if (cnt[v] === 3) trips.push(v);
      else if (cnt[v] === 2) pairs.push(v);
    }
    if (quad) return mk(7, [quad, ...kickers(cnt, [quad], 1)]);
    if (trips.length && (trips.length > 1 || pairs.length)) {
      return mk(6, [trips[0], Math.max(trips[1] || 0, pairs[0] || 0)]);
    }
    if (flush) return mk(5, flush.slice(0, 5));
    const uniq = [];
    for (let v = 14; v >= 2; v--) if (cnt[v]) uniq.push(v);
    const sh = straightHigh(uniq);
    if (sh) return mk(4, [sh]);
    if (trips.length) return mk(3, [trips[0], ...kickers(cnt, [trips[0]], 2)]);
    if (pairs.length >= 2) return mk(2, [pairs[0], pairs[1], ...kickers(cnt, [pairs[0], pairs[1]], 1)]);
    if (pairs.length === 1) return mk(1, [pairs[0], ...kickers(cnt, [pairs[0]], 3)]);
    return mk(0, uniq.slice(0, 5));
  }

  // ---------- 예상 승률 (몬테카를로) ----------
  function equity(hole, board, opponents, iters) {
    if (opponents < 1) return 1;
    const known = new Set(hole.concat(board));
    const rest = newDeck().filter(c => !known.has(c));
    const needBoard = 5 - board.length;
    const need = needBoard + opponents * 2;
    let win = 0;
    for (let it = 0; it < iters; it++) {
      for (let i = 0; i < need; i++) {
        const j = i + Math.floor(Math.random() * (rest.length - i));
        const t = rest[i]; rest[i] = rest[j]; rest[j] = t;
      }
      const b = board.concat(rest.slice(0, needBoard));
      const mine = evaluate(hole.concat(b)).score;
      let k = needBoard, lose = false, tie = 0;
      for (let o = 0; o < opponents; o++) {
        const s = evaluate([rest[k], rest[k + 1]].concat(b)).score; k += 2;
        if (s > mine) { lose = true; break; }
        if (s === mine) tie++;
      }
      if (!lose) win += 1 / (tie + 1);
    }
    return win / iters;
  }

  // ---------- 게임 진행 (방장 브라우저에서만 실행) ----------
  const BETTING = ['preflop', 'flop', 'turn', 'river'];

  class Game {
    constructor() {
      this.players = [];
      this.dealer = -1; this.sbI = -1; this.bbI = -1;
      this.stage = 'waiting';
      this.board = []; this.deck = [];
      this.turn = -1; this.turnDeadline = 0;
      this.currentBet = 0; this.minRaise = BB;
      this.sb = SB; this.bb = BB;
      this.handNo = 0; this.result = null; this.nextAt = null;
      this.log = [];
    }
    addLog(m) { this.log.push(m); if (this.log.length > 40) this.log.shift(); }
    isBetting() { return BETTING.includes(this.stage); }
    canAct(p) { return p.inHand && !p.folded && !p.allIn; }
    pot() { return this.players.reduce((s, p) => s + p.total, 0); }
    find(id) { return this.players.findIndex(p => p.id === id); }
    nextIdx(from, pred) {
      const n = this.players.length;
      for (let i = 1; i <= n; i++) {
        const k = (((from + i) % n) + n) % n;
        if (pred(this.players[k])) return k;
      }
      return -1;
    }

    addPlayer(id, name) {
      const i = this.find(id);
      if (i >= 0) { this.players[i].connected = true; return null; }
      if (this.players.filter(p => p.connected).length >= MAX_PLAYERS) return `방이 가득 찼습니다 (최대 ${MAX_PLAYERS}명)`;
      const base = name || '플레이어';
      let nm = base, k = 2;
      while (this.players.some(p => p.connected && p.name === nm)) nm = base + k++;
      this.players.push({
        id, name: nm, chips: START_CHIPS, hole: [], bet: 0, total: 0,
        folded: true, allIn: false, inHand: false, needs: false,
        connected: true, lastAction: '', hand: null,
      });
      this.addLog(`${nm} 입장`);
      return null;
    }
    removePlayer(id) {
      const i = this.find(id);
      if (i < 0) return;
      const p = this.players[i];
      p.connected = false;
      this.addLog(`${p.name} 퇴장`);
      if (this.isBetting() && p.inHand && !p.folded) {
        if (this.turn === i) { this.act(id, 'fold'); return; }
        p.folded = true; p.needs = false; p.lastAction = '퇴장';
        this.afterAction(true);
      } else if (this.stage === 'waiting') this.purge();
    }
    purge() {
      let shift = 0;
      this.players.forEach((p, i) => { if (!p.connected && i <= this.dealer) shift++; });
      this.dealer -= shift;
      this.players = this.players.filter(p => p.connected);
    }
    canStart() { return this.players.filter(p => p.connected && p.chips > 0).length >= 2; }
    rebuy(id) {
      const p = this.players[this.find(id)];
      if (!p || p.chips > 0 || (p.inHand && this.isBetting())) return '지금은 칩을 받을 수 없습니다';
      p.chips = START_CHIPS;
      this.addLog(`${p.name} 칩 충전`);
      return null;
    }

    startHand() {
      this.purge();
      if (!this.canStart()) return '칩이 있는 플레이어가 2명 이상 필요합니다';
      this.handNo++; this.result = null; this.nextAt = null;
      this.board = []; this.deck = shuffle(newDeck());
      for (const p of this.players) {
        p.hole = []; p.bet = 0; p.total = 0; p.allIn = false;
        p.inHand = p.chips > 0; p.folded = !p.inHand; p.needs = false;
        p.lastAction = ''; p.hand = null;
      }
      const inHand = p => p.inHand;
      this.dealer = this.nextIdx(this.dealer, inHand);
      const headsUp = this.players.filter(inHand).length === 2;
      this.sbI = headsUp ? this.dealer : this.nextIdx(this.dealer, inHand);
      this.bbI = this.nextIdx(this.sbI, inHand);
      const n = this.players.length;
      for (let r = 0; r < 2; r++) {
        for (let k = 1; k <= n; k++) {
          const p = this.players[(this.dealer + k) % n];
          if (p.inHand) p.hole.push(this.deck.pop());
        }
      }
      this.blind(this.sbI, this.sb, 'SB');
      this.blind(this.bbI, this.bb, 'BB');
      this.currentBet = this.bb; this.minRaise = this.bb;
      this.stage = 'preflop';
      for (const p of this.players) if (this.canAct(p)) p.needs = true;
      this.addLog(`— ${this.handNo}번째 판 —`);
      this.turn = this.bbI;
      this.afterAction(false);
      return null;
    }
    blind(i, amt, label) {
      const p = this.players[i];
      this.put(p, Math.min(amt, p.chips));
      p.lastAction = label;
    }
    put(p, a) { p.chips -= a; p.bet += a; p.total += a; if (p.chips === 0) p.allIn = true; }

    act(id, action, amount) {
      if (!this.isBetting()) return '지금은 행동할 수 없습니다';
      const i = this.find(id);
      if (i < 0 || i !== this.turn) return '내 차례가 아닙니다';
      const p = this.players[i];
      const toCall = this.currentBet - p.bet;
      if (action === 'allin') {
        if (p.bet + p.chips > this.currentBet) { action = 'raise'; amount = p.bet + p.chips; } else action = 'call';
      }
      if (action === 'fold') {
        p.folded = true; p.lastAction = '폴드';
      } else if (action === 'check') {
        if (toCall > 0) return '체크할 수 없습니다. 콜 또는 폴드하세요';
        p.lastAction = '체크';
      } else if (action === 'call') {
        if (toCall <= 0) return '콜할 금액이 없습니다';
        this.put(p, Math.min(toCall, p.chips));
        p.lastAction = p.allIn ? '올인' : '콜';
      } else if (action === 'raise') {
        const maxTo = p.bet + p.chips;
        let to = Math.floor(Number(amount));
        if (!Number.isFinite(to)) return '금액이 올바르지 않습니다';
        to = Math.min(to, maxTo);
        if (to <= this.currentBet) return '현재 베팅보다 많아야 합니다';
        const minTo = this.currentBet + this.minRaise;
        if (to < minTo && to < maxTo) return `최소 ${minTo}까지 올려야 합니다`;
        const word = this.currentBet === 0 ? '벳' : '레이즈';
        const size = to - this.currentBet;
        this.put(p, to - p.bet);
        if (size >= this.minRaise) this.minRaise = size;
        this.currentBet = to;
        for (const q of this.players) if (q !== p && this.canAct(q)) q.needs = true;
        p.lastAction = p.allIn ? '올인' : `${word} ${to}`;
      } else return '알 수 없는 행동입니다';
      p.needs = false;
      this.addLog(`${p.name}: ${p.lastAction}`);
      this.afterAction(false);
      return null;
    }

    afterAction(keepTurn) {
      const live = this.players.filter(p => p.inHand && !p.folded);
      if (live.length === 1) return this.winByFold(live[0]);
      const needs = p => this.canAct(p) && p.needs;
      if (this.players.some(needs)) {
        if (!(keepTurn && this.turn >= 0 && needs(this.players[this.turn]))) this.turn = this.nextIdx(this.turn, needs);
        this.turnDeadline = Date.now() + TURN_MS;
        return;
      }
      // 이번 베팅 라운드 종료
      for (const p of this.players) p.bet = 0;
      this.currentBet = 0; this.minRaise = this.bb;
      if (this.stage === 'river') return this.showdown();
      if (this.players.filter(p => this.canAct(p)).length <= 1) {
        while (this.board.length < 5) this.board.push(this.deck.pop());
        return this.showdown();
      }
      this.stage = { preflop: 'flop', flop: 'turn', turn: 'river' }[this.stage];
      const n = this.stage === 'flop' ? 3 : 1;
      for (let k = 0; k < n; k++) this.board.push(this.deck.pop());
      for (const p of this.players) if (this.canAct(p)) { p.needs = true; p.lastAction = ''; }
      this.turn = this.dealer;
      this.afterAction(false);
    }

    winByFold(w) {
      const pot = this.pot();
      w.chips += pot;
      const net = pot - w.total;
      this.result = { fold: true, reveal: false, winners: [{ name: w.name, amount: net, hand: null }] };
      this.addLog(`${w.name} +${net} (모두 폴드)`);
      this.finish();
    }
    showdown() {
      const contenders = this.players.filter(p => p.inHand && !p.folded);
      for (const p of contenders) p.hand = evaluate(p.hole.concat(this.board));
      const n = this.players.length;
      const order = p => (this.players.indexOf(p) - this.dealer - 1 + n * 2) % n;
      const levels = [...new Set(this.players.map(p => p.total).filter(t => t > 0))].sort((a, b) => a - b);
      const got = new Map();
      let prev = 0, carry = 0;
      for (const L of levels) {
        const contributors = this.players.filter(p => p.total > prev).length;
        let amt = carry; carry = 0;
        for (const p of this.players) amt += Math.max(0, Math.min(p.total, L) - prev);
        prev = L;
        const elig = contenders.filter(p => p.total >= L);
        if (!elig.length) { carry = amt; continue; }
        const best = Math.max(...elig.map(p => p.hand.score));
        const ws = elig.filter(p => p.hand.score === best).sort((a, b) => order(a) - order(b));
        const share = Math.floor(amt / ws.length);
        let rem = amt - share * ws.length;
        for (const w of ws) {
          const g = share + (rem > 0 ? 1 : 0); rem--;
          w.chips += g;
          got.set(w, (got.get(w) || 0) + g);
        }
        if (contributors === 1) for (const w of ws) got.set(w, got.get(w) - amt); // 아무도 받지 않은 베팅은 반환
      }
      if (carry > 0) {
        const w = contenders.reduce((a, b) => (b.total > a.total ? b : a));
        w.chips += carry;
        got.set(w, (got.get(w) || 0) + carry);
      }
      const winners = [...got].filter(([, a]) => a > 0).map(([p, a]) => ({ name: p.name, amount: a, hand: p.hand.name }));
      this.result = { fold: false, reveal: true, winners };
      for (const w of winners) this.addLog(`${w.name} +${w.amount} (${w.hand})`);
      this.finish();
    }
    finish() {
      for (const p of this.players) p.bet = 0;
      this.stage = 'showdown';
      this.turn = -1;
      this.nextAt = Date.now() + NEXT_MS;
    }

    tick(now) {
      if (this.isBetting() && this.turn >= 0 && now > this.turnDeadline) {
        const p = this.players[this.turn];
        this.addLog(`${p.name} 시간 초과`);
        this.act(p.id, this.currentBet - p.bet > 0 ? 'fold' : 'check');
        return true;
      }
      if (this.stage === 'showdown' && this.nextAt !== null && now >= this.nextAt) {
        this.nextAt = null;
        if (this.startHand()) {
          this.stage = 'waiting'; this.result = null; this.board = [];
          for (const p of this.players) { p.inHand = false; p.hole = []; p.total = 0; p.bet = 0; p.lastAction = ''; }
        }
        return true;
      }
      return false;
    }

    // 각 플레이어에게 보낼 화면 정보 (남의 카드는 가림)
    view(forId) {
      const now = Date.now();
      const reveal = this.stage === 'showdown' && this.result && this.result.reveal;
      return {
        stage: this.stage, handNo: this.handNo, board: this.board.slice(),
        dealer: this.dealer, sbI: this.sbI, bbI: this.bbI, turn: this.turn,
        currentBet: this.currentBet, minRaise: this.minRaise, sb: this.sb, bb: this.bb,
        pot: this.pot(),
        turnLeft: this.isBetting() && this.turn >= 0 ? Math.max(0, this.turnDeadline - now) : null,
        nextIn: this.nextAt !== null ? Math.max(0, this.nextAt - now) : null,
        result: this.result, log: this.log.slice(-6),
        me: this.find(forId),
        players: this.players.map(p => {
          const show = p.id === forId || (reveal && p.inHand && !p.folded);
          return {
            name: p.name, chips: p.chips, bet: p.bet, folded: p.folded, allIn: p.allIn,
            inHand: p.inHand, connected: p.connected, lastAction: p.lastAction,
            hole: p.inHand ? (show ? p.hole.slice() : p.hole.map(() => '??')) : [],
            handName: reveal && p.hand && p.inHand && !p.folded ? p.hand.name : null,
          };
        }),
      };
    }
  }

  const api = { RANKS, SUITS, HAND_NAMES, SB, BB, START_CHIPS, MAX_PLAYERS, TURN_MS, newDeck, shuffle, evaluate, equity, Game };
  global.HoldemEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
