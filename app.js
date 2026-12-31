/* =====================================================================
   블라인드 차트 훈련기 - 핵심 엔진 (app.js)
   - 차트 렌더링 (종목 -> 거래량/거래대금 -> 블라인드 지수)
   - 일봉/주봉 전환, 로그 스케일, 전체 장기 축소
   - 키움증권 스타일 작도(이동·크기조절·선택삭제)
   - 매매 엔진 (평단 손실률·지정 주가·손실금액 손절, 전량 매도 후 재진입)
   - R배수/기댓값 통계, 20판 검증 챌린지, 시총·기간 필터, 게임 사운드
   ===================================================================== */
(() => {
  const KEYS = {
    ACCOUNT:   'blind_chart_v2_account',
    ROUND:     'blind_chart_v2_round',
    SUSPENDED: 'blind_chart_v2_suspended',
    HISTORY:   'blind_chart_v2_history',
    SETTINGS:  'blind_chart_v2_settings',
    UI:        'blind_chart_v2_ui',
    CHALLENGE: 'blind_chart_v3_challenge',
    CHALLENGE_ARCHIVE: 'blind_chart_v3_challenge_archive',
    MIGR_V3:   'blind_chart_v3_defaults_applied',
  };

  const BUST_THRESHOLD = 10000;
  const MA_CONFIG = [
    { p: 5, color: '#22c55e', on: true },
    { p: 20, color: '#f97316', on: true },
    { p: 60, color: '#eab308', on: true },
    { p: 120, color: '#a855f7', on: true },
    { p: 240, color: '#94a3b8', on: false },
  ];
  const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  const DIV5_RATIOS = [0, 0.25, 0.5, 0.75, 1];
  const TOOL_LABELS = {
    hline: '수평선', measure: '등락직선', rect: '네모',
    div5: '5등분선', fib: '피보나치', divN: 'N등분선'
  };

  let manifest = null;
  let stockData = null;
  let indexMaps = { KOSPI: null, KOSDAQ: null };
  let viewSeries = null;

  let settings = loadJSON(KEYS.SETTINGS, {
    defaultSeed: 10000000,
    minFutureBars: 120,
    maxLossPct: 10,
    maxLossAmt: 0,
    feePct: 0.2,
    filter: { minCapEok: '', maxCapEok: '', dateFrom: '', dateTo: '' },
  });
  if (!settings.filter) settings.filter = { minCapEok: '', maxCapEok: '', dateFrom: '', dateTo: '' };

  let uiPrefs = loadJSON(KEYS.UI, {
    sideOpen: false,
    sideTab: 'session',
    magnet: false,
    divN: 6,
    subMode: 'tv',
    histFilter: 'all',
    timeframe: 'D',
    logScale: true,
    showIndex: true,
    soundOn: true,
    fullscreen: false,
  });

  // One-time default migration for existing users
  if (localStorage.getItem(KEYS.MIGR_V3) !== '1') {
    settings.maxLossPct = 10;
    settings.feePct = 0.2;
    uiPrefs.timeframe = 'D';
    uiPrefs.logScale = true;
    uiPrefs.showIndex = true;
    uiPrefs.magnet = false;
    uiPrefs.sideOpen = false;
    localStorage.setItem(KEYS.MIGR_V3, '1');
  }

  let account = loadJSON(KEYS.ACCOUNT, createFreshAccount(settings.defaultSeed));
  let allHistory = loadAllHistory();
  let challenge = loadRawJSON(KEYS.CHALLENGE, null);
  if (challenge && !challenge.id) challenge.id = challenge.startedAt ? Date.parse(challenge.startedAt) || Date.now() : Date.now();
  let challengeArchive = loadChallengeArchive();
  let round = null;
  let suspendedRound = loadRawJSON(KEYS.SUSPENDED, null);
  const uiSyncHooks = [];

  let viewCount = window.innerWidth < 680 ? 55 : 100;
  let viewEnd = 0;
  let inspectViewIdx = null;
  let activeTool = 'none';
  let pendingPt = null;
  let selectedDrawId = null;
  let lastLayout = null;

  const canvas = document.getElementById('chartCanvas');
  const ctx = canvas.getContext('2d');
  const chartWrap = document.getElementById('chartWrap');

  // ---------- Web Audio SFX ----------
  const SFX = (() => {
    let ac = null;
    function getCtx() {
      if (!uiPrefs.soundOn) return null;
      try {
        if (!ac) {
          const Ctx = window.AudioContext || window.webkitAudioContext;
          if (!Ctx) return null;
          ac = new Ctx();
        }
        if (ac.state === 'suspended') ac.resume();
        return ac;
      } catch { return null; }
    }
    function tone(freq, dur, type = 'sine', vol = 0.08, delay = 0, endFreq = null) {
      const c = getCtx();
      if (!c) return;
      const t = c.currentTime + delay;
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(c.destination);
      osc.start(t);
      osc.stop(t + dur + 0.01);
    }
    return {
      step()       { tone(740, 0.032, 'triangle', 0.05, 0, 520); },
      skip5()      { tone(620, 0.025, 'triangle', 0.045, 0); tone(760, 0.025, 'triangle', 0.045, 0.04); tone(920, 0.03, 'triangle', 0.05, 0.08); },
      buy()        { tone(523.25, 0.08, 'triangle', 0.09, 0); tone(783.99, 0.13, 'triangle', 0.1, 0.06); },
      sellProfit() { tone(659.25, 0.07, 'sine', 0.08, 0); tone(783.99, 0.07, 'sine', 0.09, 0.055); tone(1046.5, 0.16, 'sine', 0.1, 0.11); },
      sellLoss()   { tone(392, 0.1, 'triangle', 0.08, 0); tone(311.13, 0.16, 'triangle', 0.08, 0.08); },
      order()      { tone(880, 0.055, 'sine', 0.06, 0, 1020); },
      draw()       { tone(1180, 0.024, 'sine', 0.045, 0); },
      reveal()     { tone(587.33, 0.08, 'sine', 0.07, 0); tone(880, 0.12, 'sine', 0.07, 0.07); },
      win()        { tone(523.25, 0.09, 'triangle', 0.1, 0); tone(659.25, 0.09, 'triangle', 0.1, 0.08); tone(783.99, 0.09, 'triangle', 0.1, 0.16); tone(1046.5, 0.28, 'triangle', 0.12, 0.24); },
      lose()       { tone(440, 0.12, 'triangle', 0.09, 0); tone(392, 0.12, 'triangle', 0.09, 0.11); tone(329.63, 0.24, 'triangle', 0.1, 0.22); },
      bust()       { tone(220, 0.22, 'sawtooth', 0.07, 0, 140); tone(146.83, 0.35, 'sawtooth', 0.08, 0.18, 92); },
    };
  })();

  // ---------- Storage Helpers ----------
  function createFreshAccount(seed) {
    return {
      sessionId: Date.now(),
      initialSeed: seed,
      balance: seed,
      roundNo: 1,
      sessionRealizedPnl: 0,
      sessionWins: 0,
      sessionLosses: 0,
      sessionPasses: 0,
      sessionRounds: [],
      recentCodes: [],
      isBust: false,
    };
  }
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
    } catch { return fallback; }
  }
  function loadRawJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  }
  function loadAllHistory() {
    try {
      const raw = localStorage.getItem(KEYS.HISTORY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return [];
  }
  function loadChallengeArchive() {
    try {
      const raw = localStorage.getItem(KEYS.CHALLENGE_ARCHIVE);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    // Fallback recovery: reconstruct past 20-trade sets from allHistory if archive was not yet created
    try {
      const groups = new Map();
      for (const h of allHistory) {
        if (!h.challengeLabel) continue;
        const sid = h.sessionId || h.challengeLabel;
        if (challenge && challenge.active && account && sid === account.sessionId) continue;
        if (!groups.has(sid)) groups.set(sid, []);
        groups.get(sid).push(h);
      }
      const recovered = [];
      for (const [sid, list] of groups.entries()) {
        const traded = list.filter(x => x.result === 'win' || x.result === 'lose');
        if (!traded.length) continue;
        const chrono = [...list].reverse();
        const firstTraded = chrono.find(x => x.result !== 'pass') || chrono[0];
        const lastTraded = [...chrono].reverse().find(x => x.result !== 'pass') || chrono[chrono.length - 1];
        const initSeed = firstTraded?.endBalance != null
          ? Math.max(100000, firstTraded.endBalance - (firstTraded.pnl || 0))
          : (settings.defaultSeed || 10000000);
        const finalBal = lastTraded?.endBalance != null
          ? lastTraded.endBalance
          : Math.max(0, initSeed + traded.reduce((s, x) => s + (x.pnl || 0), 0));
        recovered.push({
          id: typeof sid === 'number' ? sid : Date.now() + recovered.length,
          label: list[0].challengeLabel || '20판 전략 검증',
          target: 20,
          initialSeed: initSeed,
          finalBalance: finalBal,
          isBust: finalBal < BUST_THRESHOLD,
          finished: traded.length >= 20 || finalBal < BUST_THRESHOLD,
          startedAt: (chrono[0]?.period || '').slice(0, 10) || '',
          endedAt: (lastTraded?.period || '').split('~').pop()?.trim() || '',
          completed: traded.length,
          passes: list.filter(x => x.result === 'pass').length,
          rounds: list.map(r => JSON.parse(JSON.stringify(r))),
        });
      }
      return recovered;
    } catch {}
    return [];
  }
  function archiveChallengeSnapshot(chObj, finalBal, isBustFlag = false) {
    if (!chObj || !Array.isArray(chObj.rounds)) return;
    const tradedCount = chObj.rounds.filter(r => r.result === 'win' || r.result === 'lose').length;
    if (tradedCount === 0 && chObj.rounds.length === 0) return;
    const cid = chObj.id || Date.now();
    chObj.id = cid;
    const snap = {
      id: cid,
      label: chObj.label || '20판 전략 검증',
      target: chObj.target || 20,
      initialSeed: chObj.initialSeed || settings.defaultSeed,
      finalBalance: Math.max(0, Math.round(finalBal ?? account.balance)),
      isBust: Boolean(isBustFlag),
      finished: Boolean(chObj.finished || isBustFlag || tradedCount >= (chObj.target || 20)),
      startedAt: chObj.startedAt || new Date().toISOString().slice(0, 10),
      endedAt: new Date().toISOString().slice(0, 10),
      completed: tradedCount,
      passes: chObj.passes || chObj.rounds.filter(r => r.result === 'pass').length,
      rounds: chObj.rounds.map(r => JSON.parse(JSON.stringify(r))),
    };
    const existIdx = challengeArchive.findIndex(x => x.id === cid);
    if (existIdx >= 0) challengeArchive[existIdx] = snap;
    else challengeArchive.unshift(snap);
  }
  function saveAll() {
    try {
      localStorage.setItem(KEYS.ACCOUNT, JSON.stringify(account));
      if (round && !round.isHistoryReview) localStorage.setItem(KEYS.ROUND, JSON.stringify(round));
      if (suspendedRound) localStorage.setItem(KEYS.SUSPENDED, JSON.stringify(suspendedRound));
      else localStorage.removeItem(KEYS.SUSPENDED);
      if (challenge) localStorage.setItem(KEYS.CHALLENGE, JSON.stringify(challenge));
      else localStorage.removeItem(KEYS.CHALLENGE);
      localStorage.setItem(KEYS.CHALLENGE_ARCHIVE, JSON.stringify(challengeArchive));
      localStorage.setItem(KEYS.HISTORY, JSON.stringify(allHistory));
      localStorage.setItem(KEYS.SETTINGS, JSON.stringify(settings));
      localStorage.setItem(KEYS.UI, JSON.stringify(uiPrefs));
    } catch (e) { console.warn('Save warning:', e); }
  }

  function syncViewportHeight() {
    const h = window.visualViewport ? Math.round(window.visualViewport.height) : window.innerHeight;
    document.documentElement.style.setProperty('--app-h', h + 'px');
    requestAnimationFrame(resizeCanvas);
  }

  // ---------- Formatters ----------
  function fmtWon(n) {
    const sign = n < 0 ? '-' : '';
    return sign + Math.abs(Math.round(n)).toLocaleString('ko-KR') + '원';
  }
  function fmtShortWon(n) {
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(Math.round(n));
    if (abs >= 1e8) return sign + (abs / 1e8).toFixed(2) + '억';
    if (abs >= 1e4) return sign + Math.round(abs / 1e4).toLocaleString('ko-KR') + '만';
    return sign + abs.toLocaleString('ko-KR') + '원';
  }
  function fmtNum(n) { return Math.round(n).toLocaleString('ko-KR'); }
  function fmtIdxVal(n) { return Number(n).toFixed(1); }
  function fmtR(r) { return `${r >= 0 ? '+' : ''}${Number(r).toFixed(2)}R`; }
  function fmtTV(v) {
    if (!v || v <= 0) return '0원';
    if (v >= 1e12) return (v / 1e12).toFixed(2) + '조';
    if (v >= 1e10) return Math.round(v / 1e8).toLocaleString('ko-KR') + '억';
    if (v >= 1e8) return (v / 1e8).toFixed(1) + '억';
    if (v >= 1e4) return Math.round(v / 1e4).toLocaleString('ko-KR') + '만';
    return v.toLocaleString('ko-KR') + '원';
  }
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.display = 'none'; }, 2500);
  }
  function openModal(id) { document.getElementById(id).classList.add('open'); }
  function closeModal(id) { document.getElementById(id).classList.remove('open'); }

  // ---------- R-Multiple & Expectancy Analytics Engine ----------
  function getEntryR(h) {
    if (typeof h.rMultiple === 'number' && isFinite(h.rMultiple)) return h.rMultiple;
    const baseRiskPct = settings.maxLossPct > 0 ? settings.maxLossPct : 10;
    return Number(((h.pct || 0) / baseRiskPct).toFixed(2));
  }

  function computePerformanceStats(list, startSeedRef = null) {
    const traded = list.filter(h => h.result === 'win' || h.result === 'lose');
    const passes = list.filter(h => h.result === 'pass').length;
    const wins = traded.filter(h => h.result === 'win');
    const losses = traded.filter(h => h.result === 'lose');

    const totalTraded = traded.length;
    const winRate = totalTraded ? wins.length / totalTraded : 0;

    const avgWinR = wins.length ? wins.reduce((s, h) => s + Math.max(0, getEntryR(h)), 0) / wins.length : 0;
    const avgLossRAbs = losses.length ? losses.reduce((s, h) => s + Math.abs(Math.min(0, getEntryR(h))), 0) / losses.length : 0;
    const totalR = traded.reduce((s, h) => s + getEntryR(h), 0);

    const payoffRatio = avgLossRAbs > 0 ? (avgWinR / avgLossRAbs) : (avgWinR > 0 ? Infinity : 0);
    const expectancyR = totalTraded ? (winRate * avgWinR) - ((1 - winRate) * avgLossRAbs) : 0;

    const totalPnl = traded.reduce((s, h) => s + (h.pnl || 0), 0);
    const avgPnl = totalTraded ? totalPnl / totalTraded : 0;
    const grossWin = wins.reduce((s, h) => s + Math.max(0, h.pnl || 0), 0);
    const grossLoss = losses.reduce((s, h) => s + Math.abs(Math.min(0, h.pnl || 0)), 0);
    const profitFactor = grossLoss > 0 ? (grossWin / grossLoss) : (grossWin > 0 ? Infinity : 0);

    const chrono = [...traded].reverse();
    let maxLoseStreak = 0, curLoseStreak = 0;
    let equity = startSeedRef || (chrono[0]?.endBalance ? Math.max(1, chrono[0].endBalance - (chrono[0].pnl || 0)) : 10000000);
    let peak = equity;
    let mddPct = 0;

    for (const h of chrono) {
      if (h.result === 'lose') {
        curLoseStreak += 1;
        if (curLoseStreak > maxLoseStreak) maxLoseStreak = curLoseStreak;
      } else {
        curLoseStreak = 0;
      }
      if (startSeedRef !== null) {
        equity = h.endBalance != null ? h.endBalance : (equity + (h.pnl || 0));
      } else {
        equity += (h.pnl || 0);
      }
      if (equity > peak) peak = equity;
      if (peak > 0) {
        const dd = ((peak - equity) / peak) * 100;
        if (dd > mddPct) mddPct = dd;
      }
    }

    return {
      wins: wins.length,
      losses: losses.length,
      passes,
      totalTraded,
      winRatePct: winRate * 100,
      avgWinR,
      avgLossRAbs,
      totalR,
      payoffRatio,
      expectancyR,
      totalPnl,
      avgPnl,
      profitFactor,
      maxLoseStreak,
      mddPct,
    };
  }

  // ---------- 20-Trade Verification Challenge Mode ----------
  function isChallengeActive() { return Boolean(challenge && challenge.active); }

  function openChallengeModal() {
    const setupEl = document.getElementById('chSetupView');
    const repEl = document.getElementById('chReportView');
    if (isChallengeActive()) {
      renderChallengeReportView();
      setupEl.style.display = 'none';
      repEl.style.display = 'flex';
    } else {
      document.getElementById('chModalTitle').textContent = '20판 검증 챌린지 모드';
      document.getElementById('chSeedInput').value = settings.defaultSeed;
      document.getElementById('chLabelInput').value = '';
      document.querySelectorAll('#chSeedPresets .pct-btn').forEach(b => {
        b.classList.toggle('active', Number(b.dataset.cseed) === settings.defaultSeed);
      });
      setupEl.style.display = 'flex';
      repEl.style.display = 'none';
    }
    openModal('challengeModal');
  }

  async function startChallengeMode(seed, label) {
    if (isChallengeActive() && challenge.rounds && challenge.rounds.length > 0) {
      archiveChallengeSnapshot(challenge, account.balance, account.isBust);
    }
    const prevAccount = isChallengeActive() && challenge.prevAccount
      ? challenge.prevAccount
      : JSON.parse(JSON.stringify(account));
    const prevRound = isChallengeActive() && challenge.prevRound
      ? challenge.prevRound
      : (round && !round.isHistoryReview ? JSON.parse(JSON.stringify(round)) : suspendedRound);

    challenge = {
      id: Date.now(),
      active: true,
      finished: false,
      target: 20,
      label: label.trim() || '20판 전략 검증',
      initialSeed: seed,
      startedAt: new Date().toISOString().slice(0, 10),
      completed: 0,
      passes: 0,
      rounds: [],
      prevAccount,
      prevRound,
    };

    account = createFreshAccount(seed);
    suspendedRound = null;
    localStorage.removeItem(KEYS.ROUND);
    saveAll();
    closeModal('challengeModal');
    await startNewRandomRound();
    showToast(`20판 챌린지 시작: ${challenge.label}`);
  }

  async function exitChallengeToNormal() {
    if (!isChallengeActive()) return;
    if (!challenge.finished && !confirm('진행 중인 20판 챌린지를 종료하고 기존 일반 모드로 복귀할까요?')) return;
    if (challenge.rounds && challenge.rounds.length > 0) {
      archiveChallengeSnapshot(challenge, account.balance, account.isBust);
    }

    const restoreAcc = challenge.prevAccount || createFreshAccount(settings.defaultSeed);
    const restoreRnd = challenge.prevRound || null;
    challenge = null;
    account = restoreAcc;
    suspendedRound = null;
    localStorage.removeItem(KEYS.ROUND);
    saveAll();
    closeModal('challengeModal');

    if (restoreRnd && restoreRnd.code) {
      const ok = await loadStockByCode(restoreRnd.code, restoreRnd);
      if (ok) { showToast('일반 모드 계좌로 복귀했습니다.'); return; }
    }
    await startNewRandomRound();
  }

  function renderChallengeReportView() {
    if (!challenge) return;
    const st = computePerformanceStats(challenge.rounds, challenge.initialSeed);
    const totalRetPct = challenge.initialSeed > 0 ? ((account.balance - challenge.initialSeed) / challenge.initialSeed) * 100 : 0;

    document.getElementById('chModalTitle').textContent = `20판 챌린지 — ${challenge.label}`;
    const banner = document.getElementById('chBanner');
    if (challenge.finished || account.isBust) {
      banner.className = 'result-banner ' + (account.isBust ? 'lose' : (totalRetPct >= 0 ? 'win' : 'lose'));
      banner.textContent = account.isBust
        ? `챌린지 조기 종료 · 계좌 깡통 (${challenge.completed}/${challenge.target}판)`
        : `20판 검증 완료! 최종 ${totalRetPct >= 0 ? '+' : ''}${totalRetPct.toFixed(2)}%`;
    } else {
      banner.className = 'result-banner ch';
      banner.textContent = `검증 진행 중: ${challenge.completed} / ${challenge.target}판 완료`;
    }

    const pfStr = st.profitFactor === Infinity ? '∞' : st.profitFactor.toFixed(2);
    const payStr = st.payoffRatio === Infinity ? '∞' : st.payoffRatio.toFixed(2);

    document.getElementById('chMetrics').innerHTML = `
      <div class="metric-card"><span>R 기댓값 (판당)</span><b class="${st.expectancyR >= 0 ? 'pos-up' : 'pos-down'}">${fmtR(st.expectancyR)}</b></div>
      <div class="metric-card"><span>손익비 (수익R / 손실R)</span><b>${payStr} (${st.avgWinR.toFixed(2)} / ${st.avgLossRAbs.toFixed(2)})</b></div>
      <div class="metric-card"><span>승률 (승 / 패)</span><b>${st.winRatePct.toFixed(1)}% (${st.wins}승 ${st.losses}패)</b></div>
      <div class="metric-card"><span>최대 낙폭 (MDD) / 연패</span><b class="pos-down">-${st.mddPct.toFixed(1)}% / ${st.maxLoseStreak}연패</b></div>
    `;

    document.getElementById('chDetails').innerHTML = `
      <div class="kv-row"><span>초기 시드 → 현재 잔고</span><b class="${totalRetPct >= 0 ? 'pos-up' : 'pos-down'}">${fmtShortWon(challenge.initialSeed)} → ${fmtShortWon(account.balance)} (${totalRetPct >= 0 ? '+' : ''}${totalRetPct.toFixed(1)}%)</b></div>
      <div class="kv-row"><span>누적 R 합계 / 프로핏 팩터</span><b>${fmtR(st.totalR)} / PF ${pfStr}</b></div>
      <div class="kv-row"><span>판당 평균 손익 / 관망 패스</span><b>${st.avgPnl >= 0 ? '+' : ''}${fmtWon(st.avgPnl)} / 패스 ${challenge.passes}회</b></div>
    `;

    const listEl = document.getElementById('chRoundList');
    if (!challenge.rounds.length) {
      listEl.innerHTML = '<div style="font-size:11.5px; color:var(--muted);">아직 완료된 종목이 없습니다.</div>';
    } else {
      listEl.innerHTML = challenge.rounds.map((r, i) => {
        const tag = r.result === 'win' ? '승' : r.result === 'lose' ? '패' : '패스';
        const cls = r.result === 'win' ? 'pos-up' : r.result === 'lose' ? 'pos-down' : '';
        const rStr = r.result === 'pass' ? '관망' : `<span class="r-pill">${fmtR(getEntryR(r))}</span>`;
        return `
          <div class="history-card" style="padding:7px; flex-direction:row; justify-content:space-between; align-items:center; cursor:pointer;" data-ch-view="${r.id}">
            <div><b>${challenge.rounds.length - i}. ${r.name}</b> <span class="${cls}">[${tag}]</span> ${rStr}<div style="font-size:10.5px; color:var(--muted)">${r.period}</div></div>
            <div style="text-align:right;"><b class="${cls}">${r.result === 'pass' ? '-' : (r.pnl >= 0 ? '+' : '') + fmtShortWon(r.pnl)}</b><div style="font-size:10px; color:#38bdf8;">복기↗</div></div>
          </div>`;
      }).join('');
      listEl.querySelectorAll('[data-ch-view]').forEach(el => {
        el.onclick = () => {
          const entry = challenge.rounds.find(x => x.id === Number(el.dataset.chView));
          if (entry) { closeModal('challengeModal'); openHistoryChartReview(entry); }
        };
      });
    }
  }

  // ---------- Week Grouping & View Series ----------
  function getWeekKey(dateStr) {
    const parts = dateStr.split('-');
    const dt = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
    const day = dt.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    dt.setUTCDate(dt.getUTCDate() + diff);
    return dt.toISOString().slice(0, 10);
  }

  function computeSeriesMAs(candles) {
    const ma = {};
    for (const cfg of MA_CONFIG) {
      const p = cfg.p;
      const arr = new Array(candles.length).fill(null);
      let sum = 0;
      for (let i = 0; i < candles.length; i++) {
        sum += candles[i][4];
        if (i >= p) sum -= candles[i - p][4];
        if (i >= p - 1) arr[i] = sum / p;
      }
      ma[p] = arr;
    }
    return ma;
  }

  function rebuildViewSeries() {
    if (!stockData || !round) { viewSeries = null; return; }
    const daily = stockData.candles;
    const maxD = Math.min(daily.length - 1, round.currentIdx);
    const marketKey = round.market && round.market.includes('KOSDAQ') ? 'KOSDAQ' : 'KOSPI';
    const idxMap = indexMaps[marketKey];

    if (uiPrefs.timeframe === 'D') {
      const candles = daily.slice(0, maxD + 1);
      const dailyToView = new Array(maxD + 1);
      const viewToDaily = new Array(maxD + 1);
      const indexCandles = new Array(maxD + 1).fill(null);

      for (let i = 0; i <= maxD; i++) {
        dailyToView[i] = i;
        viewToDaily[i] = i;
        if (idxMap) indexCandles[i] = idxMap[candles[i][0]] || null;
      }
      viewSeries = { candles, ma: computeSeriesMAs(candles), indexCandles, dailyToView, viewToDaily, marketKey };
    } else {
      const wCandles = [];
      const wIndex = [];
      const dailyToView = new Array(maxD + 1);
      const viewToDaily = [];
      let curWk = null, curBar = null, curIdxBar = null;

      for (let i = 0; i <= maxD; i++) {
        const b = daily[i];
        const wk = getWeekKey(b[0]);
        const ib = idxMap ? idxMap[b[0]] : null;

        if (wk !== curWk) {
          if (curBar) {
            wCandles.push(curBar);
            wIndex.push(curIdxBar);
            viewToDaily.push(i - 1);
          }
          curWk = wk;
          curBar = [b[0], b[1], b[2], b[3], b[4], b[5], b[6]];
          curIdxBar = ib ? [ib[0], ib[1], ib[2], ib[3], ib[4], ib[5]] : null;
        } else {
          curBar[0] = b[0];
          if (b[2] > curBar[2]) curBar[2] = b[2];
          if (b[3] < curBar[3]) curBar[3] = b[3];
          curBar[4] = b[4];
          curBar[5] += b[5];
          curBar[6] += b[6];
          if (ib) {
            if (!curIdxBar) curIdxBar = [ib[0], ib[1], ib[2], ib[3], ib[4], ib[5]];
            else {
              curIdxBar[0] = ib[0];
              if (ib[2] > curIdxBar[2]) curIdxBar[2] = ib[2];
              if (ib[3] < curIdxBar[3]) curIdxBar[3] = ib[3];
              curIdxBar[4] = ib[4];
              curIdxBar[5] += ib[5];
            }
          }
        }
        dailyToView[i] = wCandles.length;
      }
      if (curBar) {
        wCandles.push(curBar);
        wIndex.push(curIdxBar);
        viewToDaily.push(maxD);
      }
      viewSeries = { candles: wCandles, ma: computeSeriesMAs(wCandles), indexCandles: wIndex, dailyToView, viewToDaily, marketKey };
    }
  }

  function dailyToViewIdx(dIdx) {
    if (!viewSeries) return 0;
    const clamped = Math.max(0, Math.min(viewSeries.dailyToView.length - 1, dIdx));
    return viewSeries.dailyToView[clamped] ?? 0;
  }
  function viewToDailyIdx(vIdx) {
    if (!viewSeries) return 0;
    const clamped = Math.max(0, Math.min(viewSeries.viewToDaily.length - 1, vIdx));
    return viewSeries.viewToDaily[clamped] ?? 0;
  }

  // ---------- Index Data Preload ----------
  async function preloadIndices() {
    const jobs = [['KOSPI', './data/KS11.json'], ['KOSDAQ', './data/KQ11.json']];
    await Promise.all(jobs.map(async ([key, url]) => {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (data && Array.isArray(data.candles)) {
          const map = Object.create(null);
          for (const c of data.candles) map[c[0]] = c;
          indexMaps[key] = map;
        }
      } catch {}
    }));
    if (stockData && round) {
      rebuildViewSeries();
      updateInspectBar();
      drawChart();
    }
  }

  // ---------- Stock Filter ----------
  function isFilterActive(f = settings.filter) {
    if (!f) return false;
    return Boolean(f.minCapEok || f.maxCapEok || f.dateFrom || f.dateTo);
  }

  function getFilteredStockPool(f = settings.filter, minFutureOverride = null) {
    if (!manifest || !manifest.stocks) return [];
    const minCap = f && f.minCapEok !== '' && f.minCapEok != null ? Number(f.minCapEok) * 1e8 : null;
    const maxCap = f && f.maxCapEok !== '' && f.maxCapEok != null ? Number(f.maxCapEok) * 1e8 : null;
    const dateFrom = (f && f.dateFrom) ? f.dateFrom : '';
    const dateTo = (f && f.dateTo) ? f.dateTo : '';
    const minFuture = Math.max(30, Number(minFutureOverride ?? settings.minFutureBars) || 120);

    return manifest.stocks.filter(s => {
      if (minCap !== null && !isNaN(minCap) && s.marcap < minCap) return false;
      if (maxCap !== null && !isNaN(maxCap) && s.marcap > maxCap) return false;
      if (dateFrom && s.to < dateFrom) return false;
      if (dateTo && s.from > dateTo) return false;
      if (!dateFrom && !dateTo) {
        const minS = Math.max(s.startIdx2018 ?? 60, 60);
        if ((s.bars - minS) < minFuture) return false;
      } else if (s.bars < 80) return false;
      return true;
    });
  }

  function pickStartIndexForStock(data) {
    const candles = data.candles;
    const total = candles.length;
    const minFuture = Math.max(30, Number(settings.minFutureBars) || 120);
    const f = settings.filter || {};

    let lowIdx = Math.max(data.startIdx2018 ?? 60, 60);
    if (f.dateFrom) {
      const found = candles.findIndex(c => c[0] >= f.dateFrom);
      if (found === -1) return null;
      lowIdx = Math.max(20, found);
    }

    let highIdx = total - minFuture;
    if (f.dateTo) {
      let lastTo = -1;
      for (let i = total - 1; i >= 0; i--) {
        if (candles[i][0] <= f.dateTo) { lastTo = i; break; }
      }
      if (lastTo === -1) return null;
      highIdx = Math.min(highIdx, lastTo);
    }

    if (lowIdx > highIdx) return null;
    return lowIdx + Math.floor(Math.random() * (highIdx - lowIdx + 1));
  }

  // ---------- App Init & Loading ----------
  async function initApp() {
    try {
      renderMAToggles();
      applySidePanelUI();
      document.getElementById('divNCount').value = String(uiPrefs.divN || 6);
      updateToolbarToggleUI();
      bindUI();
      syncViewportHeight();

      preloadIndices();

      const res = await fetch('./data/manifest.json', { cache: 'no-store' });
      if (!res.ok) throw new Error('manifest HTTP ' + res.status);
      manifest = await res.json();
      if (!manifest.stocks || !manifest.stocks.length) throw new Error('종목 데이터 없음');

      if (suspendedRound && suspendedRound.code) {
        const restore = suspendedRound;
        suspendedRound = null;
        const ok = await loadStockByCode(restore.code, restore);
        if (ok) return;
      }

      const savedRaw = localStorage.getItem(KEYS.ROUND);
      if (savedRaw) {
        try {
          const saved = JSON.parse(savedRaw);
          if (saved && saved.code && !saved.isHistoryReview) {
            const ok = await loadStockByCode(saved.code, saved);
            if (ok) {
              if (account.isBust && round.status !== 'playing') openNewGameModal(true);
              return;
            }
          }
        } catch {
          localStorage.removeItem(KEYS.ROUND);
        }
      }
      await startNewRandomRound();
    } catch (e) {
      console.error('Init error:', e);
      document.getElementById('stockTitle').textContent = '로딩 실패: ' + (e.message || '서버 확인');
      openModal('helpModal');
    }
  }

  async function loadStockByCode(code, restoreRound = null, customStartIdx = null) {
    try {
      const res = await fetch(`./data/stocks/${code}.json`, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      loadStockPayload(data, restoreRound, customStartIdx);
      return true;
    } catch {
      showToast('종목 데이터 로드 실패: ' + code);
      return false;
    }
  }

  function loadStockPayload(data, restoreRound = null, customStartIdx = null) {
    stockData = data;
    pendingPt = null;
    selectedDrawId = null;
    setActiveTool('none');

    if (restoreRound && restoreRound.code === data.code) {
      round = {
        drawings: [],
        stopPrice: 0,
        notes: { target: '', buy: '', sell: '', question: '' },
        ...restoreRound,
      };
      if (!round.notes) round.notes = { target: '', buy: '', sell: '', question: '' };
      round.currentIdx = Math.min(data.candles.length - 1, Math.max(0, round.currentIdx));
    } else {
      const total = data.candles.length;
      const fallbackStart = Math.min(total - 1, Math.max(data.startIdx2018 ?? 60, 60));
      const startIdx = customStartIdx !== null ? customStartIdx : fallbackStart;

      round = {
        roundNo: account.roundNo,
        code: data.code,
        name: data.name,
        market: data.market,
        startIdx,
        currentIdx: startIdx,
        startBalance: account.balance,
        riskAmt: null,
        stopPrice: 0,
        notes: { target: '', buy: '', sell: '', question: '' },
        cash: account.balance,
        qty: 0,
        avgPrice: 0,
        realizedPnl: 0,
        hasEntered: false,
        status: 'playing',
        isHistoryReview: false,
        endReason: '',
        endIdx: null,
        pendingOrders: [],
        trades: [],
        drawings: [],
      };
    }

    rebuildViewSeries();
    const lastV = viewSeries.candles.length - 1;
    inspectViewIdx = lastV;
    viewCount = Math.min(Math.max(30, viewCount), Math.max(60, lastV + 10));
    viewEnd = lastV + Math.max(2, Math.round(viewCount * 0.05));

    saveAll();
    updateUI();
    syncViewportHeight();

    if (!round.isHistoryReview && round.status === 'playing' && round.cash < stockData.candles[round.currentIdx][4]) {
      if (account.balance < BUST_THRESHOLD) {
        account.isBust = true;
        saveAll();
        if (isChallengeActive()) { challenge.finished = true; saveAll(); openChallengeModal(); }
        else openNewGameModal(true);
      } else {
        showToast('현재 잔고로 1주 매수가 어렵습니다. 공개·패스하거나 새 게임을 시작하세요.');
      }
    }
  }

  async function startNewRandomRound() {
    if (round && round.isHistoryReview) suspendedRound = null;
    if (isChallengeActive() && challenge.finished) {
      openChallengeModal();
      return;
    }
    if (account.isBust || account.balance < BUST_THRESHOLD) {
      account.isBust = true;
      saveAll();
      if (isChallengeActive()) { challenge.finished = true; saveAll(); openChallengeModal(); }
      else openNewGameModal(true);
      return;
    }
    if (!manifest || !manifest.stocks.length) { openModal('helpModal'); return; }

    const eligible = getFilteredStockPool();
    if (!eligible.length) {
      showToast('설정한 필터 조건에 맞는 종목이 없습니다. 설정·필터를 완화해 주세요.');
      openSettingsModal();
      return;
    }

    const pool = eligible.filter(s => !account.recentCodes.includes(s.code));
    const candidates = (pool.length ? pool : eligible).slice();

    for (let attempt = 0; attempt < Math.min(15, candidates.length); attempt++) {
      const idx = Math.floor(Math.random() * candidates.length);
      const pick = candidates.splice(idx, 1)[0];
      try {
        const res = await fetch(`./data/stocks/${pick.code}.json`, { cache: 'no-store' });
        if (!res.ok) continue;
        const data = await res.json();
        const startIdx = pickStartIndexForStock(data);
        if (startIdx !== null) {
          account.recentCodes = [pick.code, ...account.recentCodes].slice(0, Math.min(25, Math.floor(eligible.length / 2)));
          loadStockPayload(data, null, startIdx);
          SFX.reveal();
          const prefix = isChallengeActive() ? `[20판 ${challenge.completed + 1}/20]` : `#${account.roundNo}`;
          showToast(`${prefix} 새 블라인드 종목 시작 (잔고 ${fmtShortWon(account.balance)})`);
          return;
        }
      } catch {}
    }

    showToast('선택한 기간·잔여봉 조건을 만족하는 구간을 찾지 못했습니다.');
    openSettingsModal();
  }

  // ---------- History Chart Review & Return ----------
  async function openHistoryChartReview(entry) {
    if (!entry || !entry.code) return;
    const ok = confirm(
      `[${entry.name} (${entry.code})] 차트를 복기하시겠습니까?\n` +
      `기간: ${entry.period}\n\n` +
      `※ 현재 진행 중이던 차트는 임시 보관되며 상단 버튼으로 언제든 돌아올 수 있습니다.`
    );
    if (!ok) return;

    if (round && !round.isHistoryReview) {
      suspendedRound = JSON.parse(JSON.stringify(round));
    }

    try {
      const res = await fetch(`./data/stocks/${entry.code}.json`, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const candles = data.candles;
      const parts = (entry.period || '').split('~').map(s => s.trim());
      let sIdx = entry.startIdx;
      let eIdx = entry.endIdx;
      if (sIdx == null || sIdx >= candles.length) {
        sIdx = parts[0] ? candles.findIndex(c => c[0] >= parts[0]) : (data.startIdx2018 ?? 60);
        if (sIdx < 0) sIdx = Math.min(candles.length - 1, data.startIdx2018 ?? 60);
      }
      if (eIdx == null || eIdx >= candles.length) {
        eIdx = parts[1] ? candles.findIndex(c => c[0] >= parts[1]) : sIdx;
        if (eIdx < 0) eIdx = sIdx;
      }

      const resolvedTrades = (entry.trades || []).map(t => {
        let tIdx = t.idx;
        if (tIdx == null && t.date) {
          tIdx = candles.findIndex(c => c[0] >= t.date);
          if (tIdx < 0) tIdx = sIdx;
        }
        return { ...t, idx: tIdx ?? sIdx };
      });

      const reviewRound = {
        roundNo: entry.roundNo || 0,
        code: data.code,
        name: data.name,
        market: data.market,
        startIdx: sIdx,
        currentIdx: Math.max(sIdx, Math.min(candles.length - 1, eIdx)),
        startBalance: account.balance,
        riskAmt: entry.riskAmt || null,
        stopPrice: entry.stopPrice || 0,
        notes: entry.notes ? { target: '', buy: '', sell: '', question: '', ...entry.notes } : { target: '', buy: '', sell: '', question: '' },
        historyId: entry.id,
        cash: account.balance,
        qty: 0,
        avgPrice: 0,
        realizedPnl: entry.pnl || 0,
        hasEntered: resolvedTrades.length > 0,
        status: entry.result === 'pass' ? 'passed' : entry.result,
        isHistoryReview: true,
        endReason: entry.reason || '히스토리 복기',
        endIdx: eIdx,
        pendingOrders: [],
        trades: resolvedTrades,
        drawings: [],
      };

      closeModal('statsModal');
      loadStockPayload(data, reviewRound);
      SFX.reveal();
      showToast(`복기 모드: ${data.name} — 이후 1봉/+5봉으로 흐름 확인 가능`);
    } catch {
      showToast('해당 종목의 차트 데이터를 불러오지 못했습니다.');
    }
  }

  async function returnToSuspendedRound() {
    if (!suspendedRound) { await startNewRandomRound(); return; }
    const restore = suspendedRound;
    suspendedRound = null;
    const ok = await loadStockByCode(restore.code, restore);
    if (ok) { SFX.order(); showToast('진행 중이던 차트로 복귀했습니다.'); }
  }

  // ---------- Trading & Advanced Stop-Loss Engine ----------
  function currentDailyBar() { return stockData.candles[round.currentIdx]; }

  function calcEffectiveMaxLossAmt() {
    const limits = [];
    if (settings.maxLossPct > 0) limits.push(round.startBalance * (settings.maxLossPct / 100));
    if (settings.maxLossAmt > 0) limits.push(settings.maxLossAmt);
    return limits.length ? Math.min(...limits) : 0;
  }

  function calcAutoStopInfo() {
    if (!round || round.qty <= 0 || round.isHistoryReview) return null;
    const candidates = [];

    // 1) 지정 주가 자동 손절: 잔량 무관하게 지정가 이하 도달 시 보유 전량 청산
    if (round.stopPrice && round.stopPrice > 0) {
      candidates.push({
        price: Math.round(round.stopPrice),
        reason: `지정 주가(${fmtNum(round.stopPrice)}원) 자동 손절`,
        label: '주가손절',
        axisLabel: '주가손절',
        kind: 'stopPrice',
      });
    }

    // 2) 자동 손절 손실률: 보유 수량(부분 익절 후 잔량 포함)과 무관하게 매수평단 대비 -N% 도달 시 보유 전량 청산
    if (settings.maxLossPct > 0) {
      const pctPrice = Math.max(1, Math.floor(round.avgPrice * (1 - settings.maxLossPct / 100)));
      candidates.push({
        price: pctPrice,
        reason: `매수평단 대비 -${settings.maxLossPct}% 자동 손절 (보유 전량)`,
        label: `손절(-${settings.maxLossPct}%)`,
        axisLabel: `손절-${settings.maxLossPct}%`,
        kind: 'pct',
      });
    }

    // 3) 자동 손절 금액: 라운드 전체 누적 손실(실현+평가) 기준 전량 청산
    if (settings.maxLossAmt > 0) {
      const remainingRoom = settings.maxLossAmt + round.realizedPnl;
      const amtPrice = remainingRoom <= 0
        ? Math.ceil(round.avgPrice * 2)
        : Math.max(1, Math.floor(round.avgPrice - remainingRoom / round.qty));
      candidates.push({
        price: amtPrice,
        reason: `최대 손실금액(${fmtShortWon(settings.maxLossAmt)}) 한도 도달`,
        label: '금액한도',
        axisLabel: '금액한도',
        kind: 'amt',
      });
    }

    if (!candidates.length) return null;
    candidates.sort((a, b) => b.price - a.price);
    return candidates[0];
  }

  function executeBuy(price, cashPct, reason, memo = '') {
    if (round.status !== 'playing' || round.isHistoryReview) return false;
    const budget = round.cash * (cashPct / 100);
    const qty = Math.floor(budget / price);
    if (qty <= 0) { showToast('매수 가능한 현금이 부족합니다.'); return false; }
    const cost = qty * price;
    const prevCost = round.qty * round.avgPrice;
    round.qty += qty;
    round.avgPrice = (prevCost + cost) / round.qty;
    round.cash -= cost;
    if (!round.hasEntered) {
      let effRisk = calcEffectiveMaxLossAmt();
      if (round.stopPrice > 0 && round.stopPrice < price) {
        const priceRisk = (price - round.stopPrice) * qty;
        effRisk = effRisk > 0 ? Math.min(effRisk, priceRisk) : priceRisk;
      }
      round.riskAmt = effRisk > 0 ? effRisk : Math.max(1, Math.round(round.startBalance * 0.10));
    }
    round.hasEntered = true;
    round.trades.push({
      idx: round.currentIdx,
      relDay: round.currentIdx - round.startIdx,
      date: stockData.candles[round.currentIdx][0],
      type: 'BUY',
      price,
      qty,
      reason,
      memo: (memo || '').trim(),
      pnl: 0,
    });
    SFX.buy();
    return true;
  }

  function executeSell(price, sharePct, reason, forceAll = false, memo = '') {
    if (round.status !== 'playing' || round.qty <= 0 || round.isHistoryReview) return false;
    let qty = forceAll || sharePct >= 100 ? round.qty : Math.floor(round.qty * (sharePct / 100));
    if (qty <= 0) qty = Math.min(1, round.qty);
    const gross = qty * price;
    const fee = gross * ((settings.feePct || 0) / 100);
    const pnl = (price - round.avgPrice) * qty - fee;

    round.cash += (gross - fee);
    round.qty -= qty;
    round.realizedPnl += pnl;
    if (round.qty === 0) round.avgPrice = 0;

    round.trades.push({
      idx: round.currentIdx,
      relDay: round.currentIdx - round.startIdx,
      date: stockData.candles[round.currentIdx][0],
      type: 'SELL',
      price,
      qty,
      reason,
      memo: (memo || '').trim(),
      pnl: Math.round(pnl),
    });
    if (pnl >= 0) SFX.sellProfit(); else SFX.sellLoss();
    return true;
  }

  function recordRoundAndAdvanceAccount(result, reason) {
    const startDate = stockData.candles[round.startIdx][0];
    const endDate = stockData.candles[round.endIdx][0];
    const pct = round.startBalance > 0 ? Number(((round.realizedPnl / round.startBalance) * 100).toFixed(2)) : 0;
    const riskAmt = Math.max(1, round.riskAmt || calcEffectiveMaxLossAmt() || Math.round(round.startBalance * 0.10));
    const rMultiple = result === 'pass' ? 0 : Number((round.realizedPnl / riskAmt).toFixed(2));

    const entry = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      sessionId: account.sessionId,
      challengeLabel: isChallengeActive() ? challenge.label : '',
      roundNo: round.roundNo,
      code: round.code,
      name: round.name,
      market: round.market,
      result,
      pnl: Math.round(round.realizedPnl),
      pct,
      riskAmt,
      rMultiple,
      endBalance: Math.max(0, Math.round(round.cash)),
      startIdx: round.startIdx,
      endIdx: round.endIdx,
      period: `${startDate} ~ ${endDate}`,
      bars: round.endIdx - round.startIdx,
      reason,
      stopPrice: round.stopPrice || 0,
      notes: round.notes ? { ...round.notes } : { target: '', buy: '', sell: '', question: '' },
      trades: round.trades.map(t => ({ ...t })),
    };
    round.historyId = entry.id;

    account.sessionRounds.unshift(entry);
    allHistory.unshift(entry);

    if (result === 'win') account.sessionWins += 1;
    else if (result === 'lose') account.sessionLosses += 1;
    else account.sessionPasses += 1;

    if (result !== 'pass') {
      account.balance = Math.max(0, Math.round(round.cash));
      account.sessionRealizedPnl += Math.round(round.realizedPnl);
    }
    account.roundNo += 1;

    if (account.balance < BUST_THRESHOLD) account.isBust = true;

    if (isChallengeActive()) {
      challenge.rounds.unshift(entry);
      if (result === 'pass') challenge.passes += 1;
      else challenge.completed += 1;
      if (challenge.completed >= challenge.target || account.isBust) {
        challenge.finished = true;
        archiveChallengeSnapshot(challenge, account.balance, account.isBust);
      }
    }
    return entry;
  }

  // 전량 청산 후에도 수동 매매 종료 전까지 같은 종목에서 재진입 허용 (파산 시에만 자동 종료)
  function handlePositionEmptied(reasonText) {
    round.pendingOrders = round.pendingOrders.filter(x => x.type === 'BUY');
    if (round.cash < BUST_THRESHOLD) {
      finishRound(`${reasonText} (잔고 부족 파산)`, true);
      return true;
    }
    saveAll();
    updateUI();
    drawChart();
    showToast(`${reasonText} — 재진입하거나 [매매 종료]로 정산하세요.`);
    return false;
  }

  function finishRound(reason, forceLose = false) {
    round.pendingOrders = [];
    round.endIdx = round.currentIdx;
    round.endReason = reason;

    const isWin = !forceLose && round.realizedPnl > 0;
    round.status = isWin ? 'win' : 'lose';
    const entry = recordRoundAndAdvanceAccount(round.status, reason);

    if (account.isBust) SFX.bust();
    else if (isWin) SFX.win();
    else SFX.lose();

    saveAll();
    updateUI();
    drawChart();

    if (isChallengeActive() && challenge.finished) {
      openChallengeModal();
    } else {
      showResultModal(entry);
    }
  }

  function revealAndPassRound() {
    if (!round || round.status !== 'playing' || round.hasEntered || round.isHistoryReview) return;
    round.pendingOrders = [];
    round.endIdx = round.currentIdx;
    round.endReason = '종목 공개 (관망 패스)';
    round.status = 'passed';
    recordRoundAndAdvanceAccount('pass', round.endReason);
    SFX.reveal();

    saveAll();
    updateUI();
    drawChart();
    showToast(`공개: ${round.name} (${round.code}) · ${currentDailyBar()[0]}`);
  }

  function stepOneBar(silentTick = false) {
    if (!stockData || !round) return true;
    if (round.currentIdx >= stockData.candles.length - 1) {
      showToast('이 종목의 마지막 데이터에 도달했습니다.');
      return true;
    }

    const prevLastV = viewSeries ? viewSeries.candles.length - 1 : 0;
    const wasAtRight = viewEnd >= prevLastV - 2;

    round.currentIdx += 1;
    rebuildViewSeries();

    const newLastV = viewSeries.candles.length - 1;
    if (wasAtRight) viewEnd = newLastV + Math.max(2, Math.round(viewCount * 0.05));
    inspectViewIdx = newLastV;

    if (round.status !== 'playing' || round.isHistoryReview) {
      if (!silentTick) SFX.step();
      const hitEnd = round.currentIdx >= stockData.candles.length - 1;
      saveAll(); updateUI(); drawChart();
      if (hitEnd) showToast('이 종목의 마지막 데이터에 도달했습니다.');
      return hitEnd;
    }

    const [, o, h, l, c] = currentDailyBar();
    let eventOccurred = false;

    if (round.qty > 0) {
      const preAutoInfo = calcAutoStopInfo();
      const preAutoPrice = preAutoInfo ? preAutoInfo.price : -1;
      const slOrders = round.pendingOrders.filter(ord => ord.type === 'SL').sort((a, b) => b.price - a.price);
      for (const ord of slOrders) {
        if (round.qty <= 0) break;
        if (ord.price >= preAutoPrice && l <= ord.price) {
          const fill = Math.min(o, ord.price);
          executeSell(fill, ord.pct, `손절예약(${fmtNum(ord.price)})`);
          round.pendingOrders = round.pendingOrders.filter(x => x.id !== ord.id);
          eventOccurred = true;
          showToast(`손절 예약 체결: ${fmtNum(fill)}원`);
        }
      }
      if (round.hasEntered && round.qty === 0) {
        handlePositionEmptied('손절 예약 전량 체결');
        return true;
      }

      const autoStopInfo = calcAutoStopInfo();
      if (autoStopInfo !== null && l <= autoStopInfo.price) {
        const fill = Math.min(o, autoStopInfo.price);
        executeSell(fill, 100, autoStopInfo.reason, true);
        if (autoStopInfo.kind === 'stopPrice') round.stopPrice = 0;
        handlePositionEmptied(`${autoStopInfo.reason} (${fmtNum(fill)}원 청산)`);
        return true;
      }
    }

    if (round.qty > 0) {
      const tpOrders = round.pendingOrders.filter(ord => ord.type === 'TP').sort((a, b) => a.price - b.price);
      for (const ord of tpOrders) {
        if (round.qty <= 0) break;
        if (h >= ord.price) {
          const fill = Math.max(o, ord.price);
          executeSell(fill, ord.pct, `익절예약(${fmtNum(ord.price)})`);
          round.pendingOrders = round.pendingOrders.filter(x => x.id !== ord.id);
          eventOccurred = true;
          showToast(`익절 예약 체결: ${fmtNum(fill)}원`);
        }
      }
      if (round.hasEntered && round.qty === 0) {
        handlePositionEmptied('익절 예약 전량 청산');
        return true;
      }
    }

    const buyOrders = round.pendingOrders.filter(ord => ord.type === 'BUY').sort((a, b) => b.price - a.price);
    for (const ord of buyOrders) {
      if (l <= ord.price) {
        const fill = Math.min(o, ord.price);
        if (executeBuy(fill, ord.pct, `지정가매수(${fmtNum(ord.price)})`)) {
          eventOccurred = true;
          showToast(`지정가 매수 체결: ${fmtNum(fill)}원`);
        }
        round.pendingOrders = round.pendingOrders.filter(x => x.id !== ord.id);
      }
    }

    if (round.currentIdx >= stockData.candles.length - 1) {
      if (round.qty > 0) {
        executeSell(c, 100, '데이터 종료 강제청산', true);
        finishRound('과거 데이터 끝 도달 (종가 정산)');
        return true;
      } else if (round.hasEntered) {
        finishRound('과거 데이터 끝 도달 (매매 정산)');
        return true;
      } else {
        revealAndPassRound();
        return true;
      }
    }

    if (!eventOccurred && !silentTick) SFX.step();
    saveAll(); updateUI(); drawChart();
    return eventOccurred;
  }

  function stepBars(n) {
    if (n > 1) SFX.skip5();
    for (let i = 0; i < n; i++) {
      if (stepOneBar(n > 1)) break;
    }
  }

  // ---------- UI Rendering ----------
  function renderMAToggles() {
    const wrap = document.getElementById('maToggles');
    wrap.innerHTML = '';
    MA_CONFIG.forEach(cfg => {
      const btn = document.createElement('button');
      btn.className = 'ma-chip' + (cfg.on ? ' active' : '');
      btn.textContent = cfg.p;
      btn.style.borderColor = cfg.on ? cfg.color : '';
      btn.style.color = cfg.on ? cfg.color : '';
      btn.onclick = () => { cfg.on = !cfg.on; renderMAToggles(); drawChart(); };
      wrap.appendChild(btn);
    });
  }

  function applySidePanelUI() {
    const panel = document.getElementById('sidePanel');
    const toggleBtn = document.getElementById('btnToggleSide');
    const memoBtn = document.getElementById('btnQuickMemo');
    const fsMemoBtn = document.getElementById('btnFsMemo');
    const titleEl = document.getElementById('sidePanelTitle');
    const isMemo = uiPrefs.sideTab === 'memo';

    panel.classList.toggle('hidden', !uiPrefs.sideOpen);
    panel.classList.toggle('memo-mode', isMemo);
    toggleBtn.classList.toggle('active', uiPrefs.sideOpen && !isMemo);
    toggleBtn.textContent = uiPrefs.sideOpen ? '내역 숨김' : '내역 보기';
    if (memoBtn) memoBtn.classList.toggle('active', uiPrefs.sideOpen && isMemo);
    if (fsMemoBtn) fsMemoBtn.classList.toggle('on', uiPrefs.sideOpen && isMemo);
    if (titleEl) titleEl.textContent = isMemo ? '✏️ 즉시 매매 기록 (자동저장)' : '현재 판 매매내역';

    document.querySelectorAll('.side-tab').forEach(t => {
      t.classList.toggle('active', t.dataset.sidetab === uiPrefs.sideTab);
    });
  }

  function updateToolbarToggleUI() {
    const magBtn = document.getElementById('btnMagnet');
    magBtn.classList.toggle('mag-on', uiPrefs.magnet);
    magBtn.textContent = uiPrefs.magnet ? '자석 ON' : '자석 OFF';

    const tfBtn = document.getElementById('btnTimeframe');
    tfBtn.textContent = uiPrefs.timeframe === 'W' ? '주봉' : '일봉';
    tfBtn.classList.toggle('active', uiPrefs.timeframe === 'W');

    const logBtn = document.getElementById('btnLogScale');
    logBtn.classList.toggle('on-blue', uiPrefs.logScale);
    logBtn.textContent = uiPrefs.logScale ? '로그 ON' : '로그';

    const idxBtn = document.getElementById('btnIndexToggle');
    idxBtn.classList.toggle('on-blue', uiPrefs.showIndex);
    idxBtn.textContent = uiPrefs.showIndex ? '지수 ON' : '지수';

    document.getElementById('btnSound').textContent = uiPrefs.soundOn ? '🔊' : '🔇';

    const setBtn = document.getElementById('btnSettings');
    const fltOn = isFilterActive();
    setBtn.classList.toggle('filter-on', fltOn);
    setBtn.textContent = fltOn ? '필터ON' : '설정·필터';

    const chBtn = document.getElementById('btnChallenge');
    chBtn.classList.toggle('ch-on', isChallengeActive());
    chBtn.textContent = isChallengeActive() ? `20판(${challenge.completed}/${challenge.target})` : '20판';
  }

  function setActiveTool(tool) {
    activeTool = tool;
    pendingPt = null;
    if (tool !== 'none') selectedDrawId = null;
    document.querySelectorAll('#drawTools .mini-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    updateFloatingDrawBars();
    drawChart();
  }

  function selectDrawing(id) {
    selectedDrawId = id;
    if (id !== null) {
      activeTool = 'none';
      pendingPt = null;
      document.querySelectorAll('#drawTools .mini-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.tool === 'none');
      });
    }
    updateFloatingDrawBars();
    drawChart();
  }

  function getSelectedDrawing() {
    if (!round || !round.drawings || selectedDrawId === null) return null;
    return round.drawings.find(d => d.id === selectedDrawId) || null;
  }

  function updateFloatingDrawBars() {
    const guide = document.getElementById('drawGuide');
    const guideTxt = document.getElementById('drawGuideText');
    const selBar = document.getElementById('selectedBar');
    const selTxt = document.getElementById('selectedBarText');

    if (activeTool !== 'none') {
      selBar.style.display = 'none';
      guide.style.display = 'flex';
      const label = activeTool === 'divN' ? `${uiPrefs.divN}등분선` : (TOOL_LABELS[activeTool] || activeTool);
      if (activeTool === 'hline') guideTxt.textContent = `${label}: 가격 위치를 탭`;
      else if (!pendingPt) guideTxt.textContent = `${label}: 1번째 지점 탭`;
      else guideTxt.textContent = `${label}: 2번째 지점 탭`;
      return;
    }

    guide.style.display = 'none';
    const sel = getSelectedDrawing();
    if (sel) {
      const lbl = sel.type === 'divN' ? `${sel.n}등분선` : (TOOL_LABELS[sel.type] || sel.type);
      selTxt.textContent = `선택: ${lbl} (드래그 이동·조절)`;
      selBar.style.display = 'flex';
    } else {
      selBar.style.display = 'none';
    }
  }

  function updateUI() {
    if (!stockData || !round) return;
    const bar = currentDailyBar();
    const curPrice = bar[4];
    const isReview = Boolean(round.isHistoryReview);
    const isPlaying = !isReview && round.status === 'playing';

    // Challenge Banner
    const chBanner = document.getElementById('challengeBanner');
    chBanner.classList.toggle('open', isChallengeActive());
    if (isChallengeActive()) {
      const st = computePerformanceStats(challenge.rounds, challenge.initialSeed);
      document.getElementById('challengeBannerText').textContent =
        `[20판 검증] ${challenge.label} · ${challenge.completed}/${challenge.target} 완료 (패스 ${challenge.passes}) · 기댓값 ${fmtR(st.expectancyR)}`;
    }

    // Review Banner
    const revBanner = document.getElementById('reviewBanner');
    revBanner.classList.toggle('open', isReview);
    if (isReview) {
      document.getElementById('reviewBannerText').textContent = `히스토리 복기 중: ${round.name} (${round.endReason})`;
    }

    // Header
    const badge = document.getElementById('modeBadge');
    const title = document.getElementById('stockTitle');
    if (isReview) {
      badge.textContent = '복기';
      badge.className = 'badge review';
      title.textContent = `${round.name} (${round.code}) · ${bar[0]}`;
    } else if (account.isBust && !isPlaying) {
      badge.textContent = '깡통';
      badge.className = 'badge bust';
      title.textContent = `${round.name} (${round.code}) · ${bar[0]}`;
    } else if (isPlaying) {
      badge.textContent = isChallengeActive() ? `C${challenge.completed + 1}/20` : `R${round.roundNo}`;
      badge.className = 'badge' + (isChallengeActive() ? ' challenge' : '');
      title.textContent = `비공개 · D+${round.currentIdx - round.startIdx} (${round.market})`;
    } else {
      badge.textContent = round.status === 'win' ? '승리' : round.status === 'lose' ? '패배' : '공개';
      badge.className = 'badge revealed';
      title.textContent = `${round.name} (${round.code}) · ${bar[0]}`;
    }

    // Status bar
    document.getElementById('statCash').textContent = fmtShortWon(isReview ? account.balance : round.cash);
    const posVal = isReview ? 0 : round.qty * curPrice;
    if (!isReview && round.qty > 0) {
      document.getElementById('statPos').textContent = `${fmtNum(round.qty)}주/${fmtNum(round.avgPrice)}`;
      const unreal = (curPrice - round.avgPrice) * round.qty;
      const unrealPct = ((curPrice - round.avgPrice) / round.avgPrice) * 100;
      const el = document.getElementById('statUnreal');
      el.textContent = `${unreal >= 0 ? '+' : ''}${fmtShortWon(unreal)}(${unrealPct >= 0 ? '+' : ''}${unrealPct.toFixed(1)}%)`;
      el.className = 'stat-val ' + (unreal > 0 ? 'pos-up' : unreal < 0 ? 'pos-down' : '');
    } else {
      document.getElementById('statPos').textContent = isReview ? '복기 중' : (round.hasEntered && isPlaying ? '무포(재진입)' : '미보유');
      const el = document.getElementById('statUnreal');
      el.textContent = '0원 (0.0%)';
      el.className = 'stat-val';
    }

    const totalEquity = isReview ? account.balance : (round.cash + posVal);
    const eqPct = account.initialSeed > 0 ? ((totalEquity - account.initialSeed) / account.initialSeed) * 100 : 0;
    const eqEl = document.getElementById('statEquity');
    eqEl.textContent = `${fmtShortWon(totalEquity)}(${eqPct >= 0 ? '+' : ''}${eqPct.toFixed(1)}%)`;
    eqEl.className = 'stat-val ' + (eqPct > 0 ? 'pos-up' : eqPct < 0 ? 'pos-down' : '');

    // Pending orders strip
    const strip = document.getElementById('ordersStrip');
    strip.innerHTML = '';
    if (isPlaying && round.stopPrice > 0) {
      const chip = document.createElement('span');
      chip.className = 'order-chip sl';
      chip.innerHTML = `주가손절 ${fmtNum(round.stopPrice)}원 (전량) <button id="btnClearStopChip">×</button>`;
      chip.querySelector('button').onclick = () => {
        round.stopPrice = 0;
        saveAll(); updateUI(); drawChart();
        showToast('지정 주가 자동손절이 해제되었습니다.');
      };
      strip.appendChild(chip);
    }
    const autoStopInfo = calcAutoStopInfo();
    if (isPlaying && autoStopInfo !== null && autoStopInfo.kind !== 'stopPrice') {
      const chip = document.createElement('span');
      chip.className = 'order-chip sl';
      chip.textContent = `${autoStopInfo.label} ${fmtNum(autoStopInfo.price)}원 (전량)`;
      strip.appendChild(chip);
    }
    if (!isReview) {
      round.pendingOrders.forEach(ord => {
        const chip = document.createElement('span');
        const cls = ord.type === 'BUY' ? 'buy' : ord.type === 'TP' ? 'tp' : 'sl';
        const lbl = ord.type === 'BUY' ? '매수' : ord.type === 'TP' ? '익절' : '손절';
        chip.className = 'order-chip ' + cls;
        chip.innerHTML = `${lbl} ${fmtNum(ord.price)} (${ord.pct}%) <button data-del="${ord.id}">×</button>`;
        chip.querySelector('button').onclick = () => {
          round.pendingOrders = round.pendingOrders.filter(x => x.id !== ord.id);
          saveAll(); updateUI(); drawChart();
        };
        strip.appendChild(chip);
      });
    }

    // Bottom buttons
    document.getElementById('btnManualBuy').disabled = !isPlaying || round.cash < curPrice;
    document.getElementById('btnManualSell').disabled = !isPlaying || round.qty <= 0;
    document.getElementById('btnPendingOrder').disabled = !isPlaying;

    const isFs = Boolean(uiPrefs.fullscreen);
    document.getElementById('btnPendingOrder').textContent = isFs ? '예약' : '예약주문';

    const revBtn = document.getElementById('btnRevealOrNext');
    if (isReview) {
      revBtn.textContent = isFs ? '◀복귀' : '◀ 차트복귀';
      revBtn.className = 'btn btn-next';
      revBtn.disabled = false;
    } else if (isPlaying && !round.hasEntered) {
      revBtn.textContent = isFs ? '패스' : '공개·패스';
      revBtn.className = 'btn btn-pass';
      revBtn.disabled = false;
    } else if (isPlaying && round.hasEntered && round.qty === 0) {
      revBtn.textContent = isFs ? '종료' : '매매 종료';
      revBtn.className = 'btn btn-green';
      revBtn.disabled = false;
    } else if (isPlaying && round.hasEntered && round.qty > 0) {
      revBtn.textContent = isFs ? '종료' : '청산·종료';
      revBtn.className = 'btn btn-pass';
      revBtn.disabled = false;
    } else {
      revBtn.textContent = (isChallengeActive() && challenge.finished)
        ? (isFs ? '성적표' : '최종성적표')
        : (account.isBust ? '새 게임' : (isFs ? '다음▶' : '다음종목▶'));
      revBtn.className = 'btn btn-next';
      revBtn.disabled = false;
    }

    const slBtn = document.getElementById('btnQuickSL');
    if (isReview) {
      slBtn.textContent = isFs ? '복기' : '복기모드';
      slBtn.disabled = true;
    } else if (isPlaying) {
      slBtn.textContent = isFs
        ? (round.stopPrice > 0 ? '손절✓' : '손절')
        : (round.stopPrice > 0 ? `손절 ${fmtNum(round.stopPrice)}` : '손절선');
      slBtn.disabled = false;
    } else {
      slBtn.textContent = round.status === 'passed' ? (isFs ? '다음' : '다음종목') : (isFs ? '결과' : '결과표');
      slBtn.disabled = false;
    }

    const capsule = document.getElementById('stepCapsule');
    capsule.classList.toggle('review', !isPlaying);
    document.getElementById('btnStep1').textContent = isFs ? '1봉▶' : (isPlaying ? '다음 1봉 ▶' : '이후 1봉 ▶');
    document.getElementById('btnStep5').textContent = isFs ? '+5▶' : '+5봉 ▶▶';
    document.getElementById('btnSubMode').textContent = uiPrefs.subMode === 'tv' ? '거래대금' : '거래량';

    // Update Fullscreen compact status line
    const fsStatus = document.getElementById('fsMiniStatus');
    if (fsStatus) {
      const dRel = round.currentIdx - round.startIdx;
      const pTag = isChallengeActive() ? `C${challenge.completed + 1}/20` : `R${round.roundNo}`;
      if (isReview) {
        fsStatus.textContent = `[복기] ${round.name} · ${bar[0]}`;
      } else if (!isPlaying) {
        const resTxt = round.status === 'win' ? '승리' : round.status === 'lose' ? '패배' : '공개';
        fsStatus.textContent = `${round.name} [${resTxt}] · ${round.realizedPnl >= 0 ? '+' : ''}${fmtShortWon(round.realizedPnl)}`;
      } else if (round.qty > 0) {
        const uPct = ((curPrice - round.avgPrice) / round.avgPrice) * 100;
        fsStatus.textContent = `${pTag} D+${dRel} · 보유 ${uPct >= 0 ? '+' : ''}${uPct.toFixed(1)}% · 실현 ${round.realizedPnl >= 0 ? '+' : ''}${fmtShortWon(round.realizedPnl)}`;
      } else if (round.hasEntered) {
        fsStatus.textContent = `${pTag} D+${dRel} · 무포(재진입가능) · 실현 ${round.realizedPnl >= 0 ? '+' : ''}${fmtShortWon(round.realizedPnl)}`;
      } else {
        fsStatus.textContent = `${pTag} D+${dRel} · 잔고 ${fmtShortWon(round.cash)}`;
      }
    }

    updateToolbarToggleUI();
    updateInspectBar();
    updateFloatingDrawBars();
    renderSidePanel();
    uiSyncHooks.forEach(fn => { try { fn(); } catch {} });
    requestAnimationFrame(resizeCanvas);
  }

  function renderSidePanel() {
    if (!round) return;
    const activeRef = round.isHistoryReview && suspendedRound ? suspendedRound : round;
    const liveSessPnl = account.sessionRealizedPnl + (!activeRef.isHistoryReview && activeRef.status === 'playing' ? activeRef.realizedPnl : 0);
    const liveSessPct = account.initialSeed > 0 ? (liveSessPnl / account.initialSeed) * 100 : 0;

    const spEl = document.getElementById('sideSessPnl');
    spEl.textContent = `${liveSessPnl >= 0 ? '+' : ''}${fmtShortWon(liveSessPnl)}(${liveSessPct >= 0 ? '+' : ''}${liveSessPct.toFixed(1)}%)`;
    spEl.className = liveSessPnl > 0 ? 'pos-up' : liveSessPnl < 0 ? 'pos-down' : '';

    const rpEl = document.getElementById('sideRoundPnl');
    rpEl.textContent = `${round.realizedPnl >= 0 ? '+' : ''}${fmtShortWon(round.realizedPnl)}`;
    rpEl.className = round.realizedPnl > 0 ? 'pos-up' : round.realizedPnl < 0 ? 'pos-down' : '';

    document.getElementById('sideSessWL').textContent =
      `${account.sessionWins}승 ${account.sessionLosses}패 ${account.sessionPasses}패스`;

    const listEl = document.getElementById('sideList');
    let html = '';

    if (round.trades.length > 0) {
      const curLabel = round.isHistoryReview
        ? `[복기] ${round.name}`
        : round.status === 'playing' ? `R${round.roundNo} 진행 중` : `R${round.roundNo} ${round.name}`;
      html += `<div style="font-size:10px; color:var(--accent); font-weight:700; padding:1px 2px 0;">${curLabel}</div>`;
      [...round.trades].reverse().forEach(t => {
        const isBuy = t.type === 'BUY';
        const timeLbl = (!round.isHistoryReview && round.status === 'playing') ? `D+${t.relDay}` : (t.date || '').slice(2);
        const pnlStr = !isBuy ? `<span class="${t.pnl >= 0 ? 'pos-up' : 'pos-down'}">${t.pnl >= 0 ? '+' : ''}${fmtShortWon(t.pnl)}</span>` : '';
        const memoPart = t.memo ? ` · ${t.memo}` : '';
        html += `
          <div class="trade-card ${isBuy ? 'buy' : 'sell'}">
            <div class="tc-top">
              <span class="${isBuy ? 'pos-up' : 'pos-down'}">${isBuy ? '매수' : '매도'} ${fmtNum(t.price)}</span>
              ${pnlStr}
            </div>
            <div class="tc-sub">${timeLbl} · ${fmtNum(t.qty)}주 · ${t.reason}${memoPart}</div>
          </div>`;
      });
    }

    if (uiPrefs.sideTab === 'session' && account.sessionRounds.length > 0) {
      html += `<div style="font-size:10px; color:var(--muted); font-weight:700; padding:4px 2px 0;">이번 판 기록 (탭하여 차트 복기)</div>`;
      account.sessionRounds.forEach(r => {
        const cls = r.result === 'win' ? 'round-win' : r.result === 'lose' ? 'round-lose' : 'round-pass';
        const tag = r.result === 'win' ? '승' : r.result === 'lose' ? '패' : '공개';
        const pnlTxt = r.result === 'pass'
          ? '관망'
          : `<span class="${r.pnl >= 0 ? 'pos-up' : 'pos-down'}">${r.pnl >= 0 ? '+' : ''}${fmtShortWon(r.pnl)} (${fmtR(getEntryR(r))})</span>`;
        html += `
          <div class="trade-card clickable ${cls}" data-review-sess="${r.id}">
            <div class="tc-top"><span>R${r.roundNo} ${r.name} [${tag}]</span><span style="color:#38bdf8; font-size:9.5px;">차트↗</span></div>
            <div class="tc-sub">${pnlTxt} · 체결 ${r.trades.length}회</div>
          </div>`;
      });
    }

    if (!html) {
      html = '<div style="font-size:10.5px; color:var(--muted); padding:4px; line-height:1.4;">매매 시 현재 판 체결 내역과 누적 손익이 표시됩니다.</div>';
    }
    listEl.innerHTML = html;

    listEl.querySelectorAll('[data-review-sess]').forEach(card => {
      card.onclick = () => {
        const entry = account.sessionRounds.find(x => x.id === Number(card.dataset.reviewSess));
        if (entry) openHistoryChartReview(entry);
      };
    });
  }

  function updateInspectBar() {
    if (!viewSeries || !round) return;
    const candles = viewSeries.candles;
    const vIdx = Math.max(0, Math.min(candles.length - 1, inspectViewIdx ?? (candles.length - 1)));
    const b = candles[vIdx];
    const prev = vIdx > 0 ? candles[vIdx - 1] : null;
    const chgPct = prev ? ((b[4] - prev[4]) / prev[4]) * 100 : 0;
    const chgCls = chgPct > 0 ? 'pos-up' : chgPct < 0 ? 'pos-down' : '';
    const dIdx = viewToDailyIdx(vIdx);
    const rel = dIdx - round.startIdx;
    const blindMode = !round.isHistoryReview && round.status === 'playing';
    const labelDate = blindMode
      ? (uiPrefs.timeframe === 'W' ? `W${Math.floor(rel / 5) >= 0 ? '+' + Math.floor(rel / 5) : Math.floor(rel / 5)}` : `D${rel >= 0 ? '+' + rel : rel}`)
      : b[0];

    let idxInfo = '';
    if (uiPrefs.showIndex && viewSeries.indexCandles[vIdx]) {
      const ib = viewSeries.indexCandles[vIdx];
      const pib = vIdx > 0 ? viewSeries.indexCandles[vIdx - 1] : null;
      const iPct = pib ? ((ib[4] - pib[4]) / pib[4]) * 100 : 0;
      const iCls = iPct > 0 ? 'pos-up' : iPct < 0 ? 'pos-down' : '';
      idxInfo = ` · ${viewSeries.marketKey} <b class="${iCls}">${fmtIdxVal(ib[4])}(${iPct >= 0 ? '+' : ''}${iPct.toFixed(1)}%)</b>`;
    }

    document.getElementById('inspectBar').innerHTML =
      `<b>${labelDate}</b> ` +
      `시<b>${fmtNum(b[1])}</b> 고<b>${fmtNum(b[2])}</b> 저<b>${fmtNum(b[3])}</b> ` +
      `종<b class="${chgCls}">${fmtNum(b[4])}(${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(1)}%)</b> ` +
      `량<b>${fmtNum(b[5])}</b> 대금<b style="color:#f59e0b">${fmtTV(b[6])}</b>${idxInfo}`;
  }

  function showResultModal(entryOverride = null) {
    const isWin = round.status === 'win';
    const banner = document.getElementById('resBanner');
    banner.className = 'result-banner ' + (isWin ? 'win' : 'lose');
    banner.textContent = account.isBust
      ? '패배 · 계좌 깡통 (파산)'
      : isWin ? '승리 (수익 청산)' : '패배 (손실 청산)';

    const startDate = stockData.candles[round.startIdx][0];
    const endDate = stockData.candles[round.endIdx][0];
    const pnlPct = round.startBalance > 0 ? (round.realizedPnl / round.startBalance) * 100 : 0;
    const sessPct = account.initialSeed > 0 ? ((account.balance - account.initialSeed) / account.initialSeed) * 100 : 0;
    const riskAmt = entryOverride?.riskAmt || round.riskAmt || Math.round(round.startBalance * 0.10);
    const rMult = entryOverride ? entryOverride.rMultiple : Number((round.realizedPnl / Math.max(1, riskAmt)).toFixed(2));

    document.getElementById('resDetails').innerHTML = `
      <div class="kv-row"><span>실제 종목</span><b>${round.name} (${round.code} · ${round.market})</b></div>
      <div class="kv-row"><span>블라인드 구간</span><b>${startDate} ~ ${endDate} (${round.endIdx - round.startIdx}봉)</b></div>
      <div class="kv-row"><span>종료 사유</span><b>${round.endReason}</b></div>
      <div class="kv-row"><span>이번 종목 손익 / R배수</span><b class="${round.realizedPnl >= 0 ? 'pos-up' : 'pos-down'}">${round.realizedPnl >= 0 ? '+' : ''}${fmtWon(round.realizedPnl)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}% · ${fmtR(rMult)})</b></div>
      <div class="kv-row"><span>남은 계좌 잔고</span><b class="${sessPct >= 0 ? 'pos-up' : 'pos-down'}">${fmtWon(account.balance)} (초기대비 ${sessPct >= 0 ? '+' : ''}${sessPct.toFixed(1)}%)</b></div>
    `;
    document.getElementById('btnStartNewFromRes').textContent = account.isBust ? '새 게임 시작 ▶' : '다음 종목 ▶';
    openModal('resultModal');
  }

  function openNewGameModal(isBust = false) {
    document.getElementById('bustBanner').style.display = isBust ? 'block' : 'none';
    document.getElementById('newGameTitle').textContent = isBust ? '계좌 파산 — 새 게임 시작' : '새 게임 시작 (시드 재설정)';
    document.getElementById('ngSeedInput').value = settings.defaultSeed;
    document.querySelectorAll('#ngSeedPresets .pct-btn').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.seed) === settings.defaultSeed);
    });
    openModal('newGameModal');
  }

  // ---------- Scale & Drawing Geometry Helpers ----------
  function toScale(p) { return uiPrefs.logScale ? Math.log(Math.max(1, p)) : p; }
  function fromScale(s) { return uiPrefs.logScale ? Math.exp(s) : s; }
  function layoutX(vIdx) { return ((vIdx - lastLayout.startFloat) / lastLayout.viewCount) * lastLayout.plotW; }
  function layoutY(price) {
    const sv = toScale(price);
    return lastLayout.padTop + (1 - (sv - lastLayout.sMin) / (lastLayout.sMax - lastLayout.sMin)) * lastLayout.mainH;
  }

  function distPointToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function getDrawHandles(d) {
    if (!lastLayout) return [];
    const vx1 = layoutX(dailyToViewIdx(d.idx1));
    if (d.type === 'hline') return [{ key: 'h', x: lastLayout.plotW * 0.5, y: layoutY(d.p1) }];
    const vx2 = layoutX(dailyToViewIdx(d.idx2));
    const y1 = layoutY(d.p1), y2 = layoutY(d.p2);
    if (d.type === 'rect') {
      return [
        { key: 'c1', x: vx1, y: y1 }, { key: 'c2', x: vx2, y: y1 },
        { key: 'c3', x: vx1, y: y2 }, { key: 'c4', x: vx2, y: y2 },
      ];
    }
    return [{ key: 'p1', x: vx1, y: y1 }, { key: 'p2', x: vx2, y: y2 }];
  }

  function getLevelRatios(d) {
    if (d.type === 'div5') return DIV5_RATIOS;
    if (d.type === 'fib') return FIB_RATIOS;
    const n = Math.max(2, d.n || 6);
    const arr = [];
    for (let k = 0; k <= n; k++) arr.push(k / n);
    return arr;
  }

  function hitTestDrawing(d, px, py, includeInterior = false) {
    if (!lastLayout) return false;
    if (d.type === 'hline') return px <= lastLayout.plotW && Math.abs(py - layoutY(d.p1)) <= 16;
    const x1 = layoutX(dailyToViewIdx(d.idx1)), x2 = layoutX(dailyToViewIdx(d.idx2));
    const y1 = layoutY(d.p1), y2 = layoutY(d.p2);

    if (d.type === 'measure') return distPointToSeg(px, py, x1, y1, x2, y2) <= 16;
    if (d.type === 'rect') {
      const minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
      const minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
      if (includeInterior) return px >= minX - 12 && px <= maxX + 12 && py >= minY - 12 && py <= maxY + 12;
      return distPointToSeg(px, py, minX, minY, maxX, minY) <= 16 ||
             distPointToSeg(px, py, minX, maxY, maxX, maxY) <= 16 ||
             distPointToSeg(px, py, minX, minY, minX, maxY) <= 16 ||
             distPointToSeg(px, py, maxX, minY, maxX, maxY) <= 16;
    }
    if (d.type === 'div5' || d.type === 'fib' || d.type === 'divN') {
      const xStart = Math.max(0, Math.min(x1, x2));
      if (px < xStart - 14 || px > lastLayout.plotW) return false;
      const hi = Math.max(d.p1, d.p2), lo = Math.min(d.p1, d.p2);
      const yTop = Math.min(y1, y2), yBot = Math.max(y1, y2);
      if (includeInterior && py >= yTop - 12 && py <= yBot + 12) return true;
      for (const r of getLevelRatios(d)) {
        const price = d.type === 'fib' ? d.p2 - (d.p2 - d.p1) * r : hi - (hi - lo) * r;
        if (Math.abs(py - layoutY(price)) <= 14) return true;
      }
      return distPointToSeg(px, py, x1, y1, x2, y2) <= 16;
    }
    return false;
  }

  function findDrawingAtPoint(px, py) {
    const list = round?.drawings || [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (hitTestDrawing(list[i], px, py, false)) return list[i];
    }
    return null;
  }

  function applyHandleDrag(d, key, pt) {
    if (d.type === 'hline') { d.p1 = pt.price; d.idx1 = pt.idx; return; }
    if (d.type === 'rect') {
      if (key === 'c1') { d.idx1 = pt.idx; d.p1 = pt.price; }
      else if (key === 'c2') { d.idx2 = pt.idx; d.p1 = pt.price; }
      else if (key === 'c3') { d.idx1 = pt.idx; d.p2 = pt.price; }
      else if (key === 'c4') { d.idx2 = pt.idx; d.p2 = pt.price; }
      return;
    }
    if (key === 'p1') { d.idx1 = pt.idx; d.p1 = pt.price; }
    else if (key === 'p2') { d.idx2 = pt.idx; d.p2 = pt.price; }
  }

  // ---------- Canvas Rendering (Order: Stock -> Volume/TV -> Index) ----------
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const rect = chartWrap.getBoundingClientRect();
    const cw = Math.max(1, Math.floor(rect.width * dpr));
    const ch = Math.max(1, Math.floor(rect.height * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawChart();
  }

  function getMaxViewCount() {
    const len = viewSeries ? viewSeries.candles.length : 280;
    return Math.max(280, len + 15);
  }

  function drawChart() {
    if (!viewSeries || !round || !viewSeries.candles.length) return;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.width / dpr;
    const H = canvas.height / dpr;
    if (W < 30 || H < 40) return;
    ctx.clearRect(0, 0, W, H);

    const candles = viewSeries.candles;
    const lastV = candles.length - 1;
    const showIdxPane = uiPrefs.showIndex && Boolean(indexMaps[viewSeries.marketKey]);

    const rightAxisW = W < 440 ? 48 : 56;
    const plotW = Math.max(40, W - rightAxisW);
    const compactH = H < 220;
    const padTop = compactH ? 6 : 10;
    const xAxisH = 15;
    const gapH = compactH ? 5 : 9;

    // Pane Order: 1. Main Stock -> 2. Volume/TV -> 3. Market Index
    const availH = Math.max(60, H - padTop - xAxisH - (showIdxPane ? gapH * 2 : gapH));
    const subH = Math.max(24, Math.floor(availH * (showIdxPane ? 0.17 : 0.21)));
    const idxH = showIdxPane ? Math.max(36, Math.floor(availH * 0.24)) : 0;
    const mainH = Math.max(36, availH - subH - idxH);
    const subTop = padTop + mainH + gapH;
    const idxTop = subTop + subH + gapH;
    const totalBottomY = showIdxPane ? (idxTop + idxH) : (subTop + subH);

    const maxVC = getMaxViewCount();
    viewCount = Math.max(15, Math.min(maxVC, viewCount));
    const maxEnd = lastV + Math.max(2, Math.floor(viewCount * 0.1));
    const minEnd = Math.min(lastV, Math.max(8, viewCount * 0.35));
    viewEnd = Math.max(minEnd, Math.min(maxEnd, viewEnd));

    document.getElementById('btnLatest').style.display = viewEnd < lastV - 4 ? 'block' : 'none';

    const startFloat = viewEnd - viewCount;
    const firstVis = Math.max(0, Math.floor(startFloat));
    const lastVis = Math.min(lastV, Math.ceil(viewEnd));

    let pMin = Infinity, pMax = -Infinity, subMax = 1;
    for (let i = firstVis; i <= lastVis; i++) {
      const b = candles[i];
      if (b[3] < pMin) pMin = b[3];
      if (b[2] > pMax) pMax = b[2];
      for (const cfg of MA_CONFIG) {
        if (!cfg.on) continue;
        const v = viewSeries.ma[cfg.p][i];
        if (v !== null) {
          if (v < pMin) pMin = v;
          if (v > pMax) pMax = v;
        }
      }
      const sv = uiPrefs.subMode === 'tv' ? b[6] : b[5];
      if (sv > subMax) subMax = sv;
    }

    if (!isFinite(pMin) || !isFinite(pMax) || pMax <= pMin) { pMin = 10; pMax = 100; }
    let sMin = toScale(Math.max(1, pMin));
    let sMax = toScale(Math.max(1, pMax));
    if (sMax <= sMin) { sMin -= 1; sMax += 1; }
    const sPad = (sMax - sMin) * 0.08;
    sMin -= sPad; sMax += sPad;
    if (!uiPrefs.logScale && sMin < 0) sMin = 0;

    lastLayout = { W, H, plotW, padTop, mainH, sMin, sMax, pMin: fromScale(sMin), pMax: fromScale(sMax), startFloat, viewCount, rightAxisW };

    const xOf = layoutX;
    const yOf = layoutY;
    const stepX = plotW / viewCount;
    const bodyW = Math.max(1, Math.min(13, stepX * 0.68));

    // Grid & Price Axis
    const gridRows = compactH ? 3 : 5;
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#94a3b8';
    ctx.font = '9.5px sans-serif';
    ctx.textAlign = 'left';
    for (let g = 0; g <= gridRows; g++) {
      const y = padTop + (mainH / gridRows) * g;
      const sVal = sMax - ((sMax - sMin) / gridRows) * g;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.fillText(fmtNum(fromScale(sVal)), plotW + 3, y + 3);
    }

    // Blind Start Marker
    const startV = dailyToViewIdx(round.startIdx);
    if (startV >= firstVis && startV <= lastVis) {
      const sx = xOf(startV);
      ctx.save();
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(sx, padTop); ctx.lineTo(sx, totalBottomY); ctx.stroke();
      ctx.fillStyle = '#f59e0b';
      ctx.font = 'bold 9.5px sans-serif';
      ctx.fillText('시작', sx + 3, padTop + 10);
      ctx.restore();
    }

    // 1) Main Stock Candles
    for (let i = firstVis; i <= lastVis; i++) {
      const b = candles[i];
      const x = xOf(i);
      const yO = yOf(b[1]), yH = yOf(b[2]), yL = yOf(b[3]), yC = yOf(b[4]);
      const col = b[4] >= b[1] ? '#ef4444' : '#3b82f6';
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, yH); ctx.lineTo(x, yL); ctx.stroke();
      if (bodyW >= 1.4) {
        ctx.fillRect(x - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1.1, Math.abs(yC - yO)));
      }
    }

    // Moving Averages
    for (const cfg of MA_CONFIG) {
      if (!cfg.on) continue;
      const arr = viewSeries.ma[cfg.p];
      ctx.strokeStyle = cfg.color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let started = false;
      for (let i = firstVis; i <= lastVis; i++) {
        const v = arr[i];
        if (v === null) continue;
        const x = xOf(i), y = yOf(v);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // User Drawings
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, padTop, plotW, mainH);
    ctx.clip();
    renderDrawings(xOf, yOf, plotW);
    ctx.restore();

    // Right-axis H-line labels
    (round.drawings || []).forEach(d => {
      if (d.type === 'hline') {
        const y = yOf(d.p1);
        if (y >= padTop && y <= padTop + mainH) {
          ctx.fillStyle = d.id === selectedDrawId ? '#facc15' : '#38bdf8';
          ctx.fillRect(plotW + 1, y - 7, rightAxisW - 2, 14);
          ctx.fillStyle = '#0b1120';
          ctx.font = 'bold 8.5px sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(fmtNum(d.p1), plotW + 2, y + 3);
        }
      }
    });

    function drawPriceLine(price, color, label) {
      const y = yOf(price);
      if (y < padTop || y > padTop + mainH) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.fillRect(plotW + 1, y - 7, rightAxisW - 2, 14);
      ctx.fillStyle = '#0b1120';
      ctx.font = 'bold 8.5px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(label, plotW + 3, y + 3);
      ctx.restore();
    }

    if (!round.isHistoryReview && round.stopPrice > 0) {
      drawPriceLine(round.stopPrice, '#fb7185', '주가손절');
    }
    if (!round.isHistoryReview && round.qty > 0) {
      drawPriceLine(round.avgPrice, '#facc15', '평단');
      const autoInfo = calcAutoStopInfo();
      if (autoInfo !== null && autoInfo.kind !== 'stopPrice') {
        drawPriceLine(autoInfo.price, '#f43f5e', autoInfo.axisLabel);
      }
    }
    if (!round.isHistoryReview) {
      round.pendingOrders.forEach(ord => {
        const col = ord.type === 'BUY' ? '#22c55e' : ord.type === 'TP' ? '#38bdf8' : '#ef4444';
        const lbl = ord.type === 'BUY' ? '예매' : ord.type === 'TP' ? '익절' : '손절';
        drawPriceLine(ord.price, col, lbl);
      });
    }

    // Trade Markers (B / S badges with sequence numbers for clear AI & user recognition)
    {
      let buyNo = 0, sellNo = 0;
      const placed = [];
      round.trades.forEach(tr => {
        const isBuy = tr.type === 'BUY';
        if (isBuy) buyNo += 1; else sellNo += 1;
        const vi = dailyToViewIdx(tr.idx);
        if (vi < firstVis || vi > lastVis) return;

        const x = xOf(vi);
        const b = candles[vi];
        const tag = isBuy ? `B${buyNo}` : `S${sellNo}`;
        const bgCol = isBuy ? '#dc2626' : '#2563eb';
        const borderCol = isBuy ? '#fde047' : '#7dd3fc';

        ctx.save();
        ctx.font = 'bold 9.5px sans-serif';
        const bw = Math.max(18, Math.ceil(ctx.measureText(tag).width) + 7);
        const bh = 14;
        const tipY = isBuy ? yOf(b[3]) + 2 : yOf(b[2]) - 2;
        const clampedTipY = Math.max(padTop + 1, Math.min(padTop + mainH - 1, tipY));

        let cy = isBuy
          ? Math.min(padTop + mainH - bh / 2 - 2, clampedTipY + 13)
          : Math.max(padTop + bh / 2 + 2, clampedTipY - 13);

        for (const prev of placed) {
          if (Math.abs(prev.x - x) < bw + 3 && Math.abs(prev.y - cy) < bh + 2) {
            cy += isBuy ? (bh + 2) : -(bh + 2);
          }
        }
        cy = Math.max(padTop + bh / 2 + 1, Math.min(padTop + mainH - bh / 2 - 1, cy));
        placed.push({ x, y: cy });

        // Guide stem from candle wick to badge
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(x, clampedTipY);
        ctx.lineTo(x, cy);
        ctx.stroke();

        // Small pointer dot on wick tip
        ctx.fillStyle = borderCol;
        ctx.beginPath();
        ctx.arc(x, clampedTipY, 2.2, 0, Math.PI * 2);
        ctx.fill();

        // Badge box
        const bx = Math.max(1, Math.min(plotW - bw - 1, x - bw / 2));
        const by = cy - bh / 2;
        ctx.fillStyle = bgCol;
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1.1;
        ctx.strokeRect(bx, by, bw, bh);

        // Label text (B1, S1, ...)
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, bx + bw / 2, by + bh / 2 + 0.5);
        ctx.restore();
      });
    }

    // Current Close Tag
    const curClose = candles[lastV][4];
    const curY = Math.max(padTop + 7, Math.min(padTop + mainH - 7, yOf(curClose)));
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(plotW + 1, curY - 7, rightAxisW - 2, 14);
    ctx.fillStyle = '#0b1120';
    ctx.font = 'bold 9px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(fmtNum(curClose), plotW + 2, curY + 3);

    // 2) Middle Pane: Volume / Trading Value
    ctx.strokeStyle = '#253352';
    ctx.beginPath(); ctx.moveTo(0, subTop - 2); ctx.lineTo(W, subTop - 2); ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(uiPrefs.subMode === 'tv' ? '거래대금' : '거래량', 4, subTop + 9);
    ctx.fillText(uiPrefs.subMode === 'tv' ? fmtTV(subMax) : fmtNum(subMax), plotW + 3, subTop + 9);

    for (let i = firstVis; i <= lastVis; i++) {
      const b = candles[i];
      const x = xOf(i);
      const sv = uiPrefs.subMode === 'tv' ? b[6] : b[5];
      const bh = (sv / subMax) * Math.max(4, subH - 3);
      ctx.fillStyle = b[4] >= b[1] ? 'rgba(239, 68, 68, 0.55)' : 'rgba(59, 130, 246, 0.55)';
      ctx.fillRect(x - bodyW / 2, subTop + subH - bh, Math.max(1, bodyW), bh);
    }

    // 3) Bottom Pane: Blind Market Index (KOSPI / KOSDAQ)
    if (showIdxPane) {
      ctx.strokeStyle = '#253352';
      ctx.beginPath(); ctx.moveTo(0, idxTop - 2); ctx.lineTo(W, idxTop - 2); ctx.stroke();

      let iMin = Infinity, iMax = -Infinity;
      for (let i = firstVis; i <= lastVis; i++) {
        const ib = viewSeries.indexCandles[i];
        if (!ib) continue;
        if (ib[3] < iMin) iMin = ib[3];
        if (ib[2] > iMax) iMax = ib[2];
      }
      if (isFinite(iMin) && isFinite(iMax) && iMax > iMin) {
        const iPad = (iMax - iMin) * 0.1;
        iMin -= iPad; iMax += iPad;
        const yIdx = (v) => idxTop + (1 - (v - iMin) / (iMax - iMin)) * idxH;

        for (let i = firstVis; i <= lastVis; i++) {
          const ib = viewSeries.indexCandles[i];
          if (!ib) continue;
          const x = xOf(i);
          const col = ib[4] >= ib[1] ? 'rgba(239,68,68,0.85)' : 'rgba(59,130,246,0.85)';
          ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(x, yIdx(ib[2])); ctx.lineTo(x, yIdx(ib[3])); ctx.stroke();
          if (bodyW >= 1.4) {
            const y1 = yIdx(ib[1]), y2 = yIdx(ib[4]);
            ctx.fillRect(x - bodyW / 2, Math.min(y1, y2), bodyW, Math.max(1, Math.abs(y2 - y1)));
          }
        }
        ctx.fillStyle = '#38bdf8';
        ctx.font = 'bold 9.5px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${viewSeries.marketKey} 지수 (블라인드)`, 4, idxTop + 10);

        const lastIB = viewSeries.indexCandles[lastV];
        if (lastIB) {
          ctx.fillStyle = '#94a3b8';
          ctx.font = '9px sans-serif';
          ctx.fillText(fmtIdxVal(lastIB[4]), plotW + 3, yIdx(lastIB[4]) + 3);
        }
      }
    }

    // Crosshair
    if (inspectViewIdx !== null && inspectViewIdx >= firstVis && inspectViewIdx <= lastVis) {
      const cx = xOf(inspectViewIdx);
      ctx.save();
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.setLineDash([2, 2]);
      ctx.beginPath(); ctx.moveTo(cx, padTop); ctx.lineTo(cx, totalBottomY); ctx.stroke();
      ctx.restore();
    }

    // Right border & X-axis labels
    ctx.strokeStyle = '#253352';
    ctx.beginPath(); ctx.moveTo(plotW, 0); ctx.lineTo(plotW, H); ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.font = '9.5px sans-serif';
    ctx.textAlign = 'center';
    const labelStep = Math.max(4, Math.floor(viewCount / 4));
    const blindMode = !round.isHistoryReview && round.status === 'playing';
    for (let i = firstVis; i <= lastVis; i += labelStep) {
      const x = xOf(i);
      if (x < 24 || x > plotW - 24) continue;
      const rel = viewToDailyIdx(i) - round.startIdx;
      const txt = blindMode
        ? (uiPrefs.timeframe === 'W' ? `W${Math.floor(rel / 5) >= 0 ? '+' + Math.floor(rel / 5) : Math.floor(rel / 5)}` : `D${rel >= 0 ? '+' + rel : rel}`)
        : candles[i][0].slice(2);
      ctx.fillText(txt, x, H - 3);
    }
  }

  function renderDrawings(xOf, yOf, plotW) {
    const drawings = round.drawings || [];
    for (const d of drawings) {
      const isSel = d.id === selectedDrawId;
      if (d.type === 'hline') {
        const y = yOf(d.p1);
        ctx.strokeStyle = isSel ? '#facc15' : '#38bdf8';
        ctx.lineWidth = isSel ? 2.2 : 1.5;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      } else if (d.type === 'measure') {
        const x1 = xOf(dailyToViewIdx(d.idx1)), y1 = yOf(d.p1);
        const x2 = xOf(dailyToViewIdx(d.idx2)), y2 = yOf(d.p2);
        const pct = d.p1 > 0 ? ((d.p2 - d.p1) / d.p1) * 100 : 0;
        const bars = Math.abs(d.idx2 - d.idx1);
        const col = isSel ? '#facc15' : (pct >= 0 ? '#f87171' : '#60a5fa');

        ctx.strokeStyle = col;
        ctx.lineWidth = isSel ? 2.4 : 1.8;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();

        ctx.fillStyle = col;
        ctx.beginPath(); ctx.arc(x1, y1, 3, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(x2, y2, 3, 0, Math.PI * 2); ctx.fill();

        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const txt = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% (${bars}일봉)`;
        ctx.font = 'bold 10px sans-serif';
        const tw = ctx.measureText(txt).width + 10;
        ctx.fillStyle = 'rgba(11, 17, 32, 0.92)';
        ctx.fillRect(mx - tw / 2, my - 9, tw, 17);
        ctx.strokeStyle = col; ctx.lineWidth = 1;
        ctx.strokeRect(mx - tw / 2, my - 9, tw, 17);
        ctx.fillStyle = col; ctx.textAlign = 'center';
        ctx.fillText(txt, mx, my + 3);
      } else if (d.type === 'rect') {
        const x1 = xOf(dailyToViewIdx(d.idx1)), y1 = yOf(d.p1);
        const x2 = xOf(dailyToViewIdx(d.idx2)), y2 = yOf(d.p2);
        const rx = Math.min(x1, x2), ry = Math.min(y1, y2);
        const rw = Math.max(2, Math.abs(x2 - x1)), rh = Math.max(2, Math.abs(y2 - y1));
        ctx.fillStyle = isSel ? 'rgba(250, 204, 21, 0.2)' : 'rgba(245, 158, 11, 0.14)';
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = isSel ? '#facc15' : 'rgba(245, 158, 11, 0.85)';
        ctx.lineWidth = isSel ? 2.1 : 1.3;
        ctx.strokeRect(rx, ry, rw, rh);

        const lo = Math.min(d.p1, d.p2), hi = Math.max(d.p1, d.p2);
        const spanPct = lo > 0 ? ((hi - lo) / lo) * 100 : 0;
        ctx.fillStyle = '#fde68a'; ctx.font = 'bold 9.5px sans-serif'; ctx.textAlign = 'left';
        ctx.fillText(`박스 ${fmtNum(lo)}~${fmtNum(hi)} (${spanPct.toFixed(1)}%)`, rx + 4, ry + 11);
      } else if (d.type === 'div5' || d.type === 'fib' || d.type === 'divN') {
        const vx1 = xOf(dailyToViewIdx(d.idx1)), vx2 = xOf(dailyToViewIdx(d.idx2));
        const xStart = Math.max(0, Math.min(vx1, vx2));
        const xEnd = plotW;
        const ratios = getLevelRatios(d);
        let lineColor = d.type === 'div5' ? '#34d399' : d.type === 'fib' ? '#f59e0b' : '#c084fc';
        if (isSel) lineColor = '#facc15';

        const yTop = Math.min(yOf(d.p1), yOf(d.p2));
        const yBot = Math.max(yOf(d.p1), yOf(d.p2));
        ctx.fillStyle = isSel
          ? 'rgba(250, 204, 21, 0.11)'
          : d.type === 'fib' ? 'rgba(245, 158, 11, 0.06)'
          : d.type === 'div5' ? 'rgba(52, 211, 153, 0.06)' : 'rgba(192, 132, 252, 0.06)';
        ctx.fillRect(xStart, yTop, xEnd - xStart, yBot - yTop);

        const hi = Math.max(d.p1, d.p2), lo = Math.min(d.p1, d.p2);
        ratios.forEach((r, idx) => {
          const price = d.type === 'fib' ? d.p2 - (d.p2 - d.p1) * r : hi - (hi - lo) * r;
          const y = yOf(price);
          ctx.strokeStyle = lineColor;
          ctx.lineWidth = (r === 0 || r === 0.5 || r === 1) ? (isSel ? 1.8 : 1.4) : 1;
          ctx.setLineDash((r === 0 || r === 1) ? [] : [4, 3]);
          ctx.beginPath(); ctx.moveTo(xStart, y); ctx.lineTo(xEnd, y); ctx.stroke();
          ctx.setLineDash([]);

          let lbl = '';
          if (d.type === 'fib') lbl = `Fib ${(r * 100).toFixed(1).replace('.0', '')}% (${fmtNum(price)})`;
          else if (d.type === 'div5') lbl = `${idx + 1}/5선 ${(r * 100).toFixed(0)}% (${fmtNum(price)})`;
          else lbl = `${idx}/${d.n} (${(r * 100).toFixed(0)}%) ${fmtNum(price)}`;

          ctx.fillStyle = lineColor; ctx.font = 'bold 9px sans-serif'; ctx.textAlign = 'left';
          ctx.fillText(lbl, xStart + 4, y - 3);
        });

        if (isSel) {
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.7)'; ctx.lineWidth = 1.2;
          ctx.setLineDash([3, 3]);
          ctx.beginPath(); ctx.moveTo(vx1, yOf(d.p1)); ctx.lineTo(vx2, yOf(d.p2)); ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      if (isSel) {
        const handles = getDrawHandles(d);
        for (const h of handles) {
          ctx.beginPath(); ctx.arc(h.x, h.y, 7, 0, Math.PI * 2);
          ctx.fillStyle = '#facc15'; ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = '#0b1120'; ctx.stroke();
        }
      }
    }

    if (pendingPt) {
      const px = xOf(dailyToViewIdx(pendingPt.idx)), py = yOf(pendingPt.price);
      ctx.fillStyle = '#facc15';
      ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0b1120'; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }

  // ---------- Pointer / Touch Gestures ----------
  function clientToCanvasXY(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  function pointFromClient(clientX, clientY, allowMagnet = true) {
    if (!lastLayout || !viewSeries || !round) return null;
    const { x, y } = clientToCanvasXY(clientX, clientY);
    const rx = Math.max(0, Math.min(lastLayout.plotW, x));
    const ry = Math.max(lastLayout.padTop, Math.min(lastLayout.padTop + lastLayout.mainH, y));

    const lastV = viewSeries.candles.length - 1;
    let vIdx = Math.round(lastLayout.startFloat + (rx / lastLayout.plotW) * lastLayout.viewCount);
    vIdx = Math.max(0, Math.min(lastV, vIdx));

    const sVal = lastLayout.sMax - ((ry - lastLayout.padTop) / lastLayout.mainH) * (lastLayout.sMax - lastLayout.sMin);
    let price = fromScale(sVal);

    if (allowMagnet && uiPrefs.magnet) {
      const b = viewSeries.candles[vIdx];
      const candidates = [b[1], b[2], b[3], b[4]];
      let best = candidates[0], bestDist = Infinity;
      for (const c of candidates) {
        const dist = Math.abs(toScale(c) - sVal);
        if (dist < bestDist) { bestDist = dist; best = c; }
      }
      price = best;
    } else {
      price = Math.max(1, Math.round(price));
    }
    return { vIdx, idx: viewToDailyIdx(vIdx), price };
  }

  function handleChartTap(clientX, clientY) {
    const pt = pointFromClient(clientX, clientY, true);
    if (!pt) return;

    if (activeTool === 'none') {
      const { x, y } = clientToCanvasXY(clientX, clientY);
      const hit = findDrawingAtPoint(x, y);
      if (hit) { selectDrawing(hit.id); SFX.draw(); }
      else {
        if (selectedDrawId !== null) selectDrawing(null);
        inspectViewIdx = pt.vIdx;
        updateInspectBar();
        drawChart();
      }
      return;
    }

    if (activeTool === 'hline') {
      const item = { id: Date.now(), type: 'hline', idx1: pt.idx, p1: pt.price };
      round.drawings.push(item);
      SFX.draw(); saveAll(); selectDrawing(item.id);
      showToast(`수평선 추가 (${fmtNum(pt.price)}원)`);
      return;
    }

    if (!pendingPt) {
      pendingPt = pt; SFX.draw(); updateFloatingDrawBars(); drawChart();
    } else {
      const item = {
        id: Date.now(), type: activeTool,
        idx1: pendingPt.idx, p1: pendingPt.price,
        idx2: pt.idx, p2: pt.price,
      };
      if (activeTool === 'divN') item.n = Number(uiPrefs.divN) || 6;
      round.drawings.push(item);
      pendingPt = null; SFX.draw(); saveAll(); selectDrawing(item.id);
      showToast('작도 추가 — 핸들로 크기 조절, 본체 드래그로 이동');
    }
  }

  function bindCanvasGestures() {
    let dragMode = 'none', moved = false;
    let startX = 0, startY = 0, startViewEnd = 0;
    let activeHandleKey = null, moveOrig = null;
    let pinchDist = 0, pinchStartCount = 0;

    function beginDrag(clientX, clientY) {
      moved = false; startX = clientX; startY = clientY;
      startViewEnd = viewEnd; activeHandleKey = null; moveOrig = null;

      if (activeTool === 'none' && selectedDrawId !== null && lastLayout) {
        const sel = getSelectedDrawing();
        if (sel) {
          const { x, y } = clientToCanvasXY(clientX, clientY);
          const handles = getDrawHandles(sel);
          let bestH = null, bestD = 24;
          for (const h of handles) {
            const dist = Math.hypot(x - h.x, y - h.y);
            if (dist <= bestD) { bestD = dist; bestH = h; }
          }
          if (bestH) { dragMode = 'handle'; activeHandleKey = bestH.key; return; }
          if (hitTestDrawing(sel, x, y, true)) {
            dragMode = 'move-draw';
            moveOrig = {
              vIdx1: dailyToViewIdx(sel.idx1),
              vIdx2: sel.idx2 != null ? dailyToViewIdx(sel.idx2) : 0,
              p1: sel.p1, p2: sel.p2,
            };
            return;
          }
        }
      }
      dragMode = 'pan';
    }

    function updateDrag(clientX, clientY, moveThreshold) {
      if (dragMode === 'none' || !lastLayout || !viewSeries) return;
      const dx = clientX - startX, dy = clientY - startY;
      if (Math.hypot(dx, dy) > moveThreshold) moved = true;
      if (!moved) return;

      if (dragMode === 'pan') {
        viewEnd = startViewEnd - (dx / lastLayout.plotW) * viewCount;
        drawChart();
      } else if (dragMode === 'handle') {
        const sel = getSelectedDrawing();
        if (!sel) return;
        const pt = pointFromClient(clientX, clientY, true);
        if (pt) { applyHandleDrag(sel, activeHandleKey, pt); drawChart(); }
      } else if (dragMode === 'move-draw') {
        const sel = getSelectedDrawing();
        if (!sel || !moveOrig) return;
        const dVIdxRaw = Math.round((dx / lastLayout.plotW) * lastLayout.viewCount);
        const dScale = (-dy / lastLayout.mainH) * (lastLayout.sMax - lastLayout.sMin);

        if (sel.type === 'hline') {
          sel.p1 = Math.max(1, Math.round(fromScale(toScale(moveOrig.p1) + dScale)));
        } else {
          const lastV = viewSeries.candles.length - 1;
          const minV = Math.min(moveOrig.vIdx1, moveOrig.vIdx2);
          const maxV = Math.max(moveOrig.vIdx1, moveOrig.vIdx2);
          const clampedDV = Math.max(-minV, Math.min(lastV - maxV, dVIdxRaw));
          sel.idx1 = viewToDailyIdx(moveOrig.vIdx1 + clampedDV);
          sel.idx2 = viewToDailyIdx(moveOrig.vIdx2 + clampedDV);

          if (uiPrefs.logScale) {
            const ratio = Math.exp(dScale);
            sel.p1 = Math.max(1, Math.round(moveOrig.p1 * ratio));
            sel.p2 = Math.max(1, Math.round(moveOrig.p2 * ratio));
          } else {
            const minP = Math.min(moveOrig.p1, moveOrig.p2);
            const clampedDP = Math.max(1 - minP, Math.round(dScale));
            sel.p1 = moveOrig.p1 + clampedDP;
            sel.p2 = moveOrig.p2 + clampedDP;
          }
        }
        drawChart();
      }
    }

    function endDrag(clientX, clientY) {
      if (dragMode === 'none') return;
      if ((dragMode === 'handle' || dragMode === 'move-draw') && moved) saveAll();
      else if (!moved && clientX !== null) handleChartTap(clientX, clientY);
      dragMode = 'none'; activeHandleKey = null; moveOrig = null;
    }

    canvas.addEventListener('touchstart', e => {
      if (!viewSeries || !round) return;
      if (e.touches.length === 1) beginDrag(e.touches[0].clientX, e.touches[0].clientY);
      else if (e.touches.length === 2) {
        dragMode = 'none';
        pinchDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        pinchStartCount = viewCount;
      }
    }, { passive: true });

    canvas.addEventListener('touchmove', e => {
      if (!viewSeries || !round) return;
      if (e.touches.length === 1 && dragMode !== 'none') updateDrag(e.touches[0].clientX, e.touches[0].clientY, 7);
      else if (e.touches.length === 2 && pinchDist > 0) {
        const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        viewCount = Math.max(15, Math.min(getMaxViewCount(), Math.round(pinchStartCount * (pinchDist / Math.max(10, dist)))));
        drawChart();
      }
    }, { passive: true });

    canvas.addEventListener('touchend', e => {
      if (!viewSeries || !round) return;
      const t = e.changedTouches.length ? e.changedTouches[0] : null;
      endDrag(t ? t.clientX : null, t ? t.clientY : null);
      pinchDist = 0;
    });

    canvas.addEventListener('mousedown', e => { if (viewSeries && round) beginDrag(e.clientX, e.clientY); });
    window.addEventListener('mousemove', e => { if (dragMode !== 'none' && viewSeries && round) updateDrag(e.clientX, e.clientY, 4); });
    window.addEventListener('mouseup', e => { if (dragMode !== 'none') endDrag(e.clientX, e.clientY); });
    canvas.addEventListener('wheel', e => {
      if (!viewSeries || !round) return;
      e.preventDefault();
      viewCount = Math.max(15, Math.min(getMaxViewCount(), Math.round(viewCount * (e.deltaY > 0 ? 1.15 : 0.86))));
      drawChart();
    }, { passive: false });
  }

  // ---------- Modals: Settings, Drawings, Stats ----------
  function updateFilterPreviewCount() {
    const tempFilter = {
      minCapEok: document.getElementById('fltMinCap').value.trim(),
      maxCapEok: document.getElementById('fltMaxCap').value.trim(),
      dateFrom: document.getElementById('fltDateFrom').value,
      dateTo: document.getElementById('fltDateTo').value,
    };
    const minFuture = Number(document.getElementById('setMinFutureBars').value) || 120;
    const total = manifest?.stocks?.length || 0;
    const matched = getFilteredStockPool(tempFilter, minFuture).length;
    const el = document.getElementById('filterMatchCount');
    el.textContent = `현재 조건 일치 종목: ${matched.toLocaleString('ko-KR')} / ${total.toLocaleString('ko-KR')}개`;
    el.style.color = matched > 0 ? '#38bdf8' : '#f87171';
  }

  function openSettingsModal() {
    document.getElementById('fltMinCap').value = settings.filter.minCapEok ?? '';
    document.getElementById('fltMaxCap').value = settings.filter.maxCapEok ?? '';
    document.getElementById('fltDateFrom').value = settings.filter.dateFrom ?? '';
    document.getElementById('fltDateTo').value = settings.filter.dateTo ?? '';
    document.getElementById('setMinFutureBars').value = String(settings.minFutureBars || 120);
    document.getElementById('setMaxLossPct').value = settings.maxLossPct;
    document.getElementById('setMaxLossAmt').value = settings.maxLossAmt;
    document.getElementById('setStopPrice').value = round && round.stopPrice > 0 ? round.stopPrice : 0;
    document.getElementById('setFeePct').value = String(settings.feePct);
    updateFilterPreviewCount();
    openModal('settingsModal');
  }

  function renderDrawListModal() {
    const body = document.getElementById('drawListBody');
    const list = round?.drawings || [];
    if (!list.length) {
      body.innerHTML = '<div style="font-size:12px; color:var(--muted);">현재 차트에 작도된 항목이 없습니다.</div>';
    } else {
      body.innerHTML = list.map((d, i) => {
        const desc = d.type === 'hline'
          ? `${fmtNum(d.p1)}원`
          : `${fmtNum(d.p1)}원 ~ ${fmtNum(d.p2)}원${d.type === 'divN' ? ` (${d.n}구간)` : ''}`;
        return `
          <div class="history-card" style="flex-direction:row; justify-content:space-between; align-items:center;">
            <div><b>#${i + 1} ${TOOL_LABELS[d.type] || d.type}</b><div style="font-size:11px; color:var(--muted)">${desc}</div></div>
            <div style="display:flex; gap:4px;">
              <button class="mini-btn" data-pick-draw="${d.id}">선택</button>
              <button class="del-mini" data-del-draw="${d.id}">삭제</button>
            </div>
          </div>`;
      }).join('');
      body.querySelectorAll('[data-pick-draw]').forEach(btn => {
        btn.onclick = () => { closeModal('drawListModal'); selectDrawing(Number(btn.dataset.pickDraw)); };
      });
      body.querySelectorAll('[data-del-draw]').forEach(btn => {
        btn.onclick = () => {
          const id = Number(btn.dataset.delDraw);
          round.drawings = round.drawings.filter(x => x.id !== id);
          if (selectedDrawId === id) selectedDrawId = null;
          saveAll(); renderDrawListModal(); updateFloatingDrawBars(); drawChart();
        };
      });
    }
    openModal('drawListModal');
  }

  function renderStatsModal() {
    const st = computePerformanceStats(allHistory, null);
    const payStr = st.payoffRatio === Infinity ? '∞' : st.payoffRatio.toFixed(2);
    const pfStr = st.profitFactor === Infinity ? '∞' : st.profitFactor.toFixed(2);

    document.getElementById('statsMetricGrid').innerHTML = `
      <div class="metric-card"><span>R 기댓값 (판당)</span><b class="${st.expectancyR >= 0 ? 'pos-up' : 'pos-down'}">${fmtR(st.expectancyR)}</b></div>
      <div class="metric-card"><span>손익비 (수익R / 손실R)</span><b>${payStr} (${st.avgWinR.toFixed(2)} / ${st.avgLossRAbs.toFixed(2)})</b></div>
      <div class="metric-card"><span>승률 (승 / 패)</span><b>${st.winRatePct.toFixed(1)}% (${st.wins}승 ${st.losses}패)</b></div>
      <div class="metric-card"><span>누적 R / 프로핏 팩터</span><b class="${st.totalR >= 0 ? 'pos-up' : 'pos-down'}">${fmtR(st.totalR)} / PF ${pfStr}</b></div>
    `;

    document.getElementById('statsSummary').innerHTML = `
      <div class="kv-row"><span>전체 누적 실현손익 (판당 평균)</span><b class="${st.totalPnl >= 0 ? 'pos-up' : 'pos-down'}">${st.totalPnl >= 0 ? '+' : ''}${fmtWon(st.totalPnl)} (${st.avgPnl >= 0 ? '+' : ''}${fmtShortWon(st.avgPnl)})</b></div>
      <div class="kv-row"><span>최대 연속 손실 / 최대 낙폭(MDD) / 패스</span><b>${st.maxLoseStreak}연패 / -${st.mddPct.toFixed(1)}% / ${st.passes}패스</b></div>
    `;

    document.querySelectorAll('#histFilters .pct-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.hfilter === uiPrefs.histFilter);
    });

    const filtered = allHistory.filter(h => {
      if (uiPrefs.histFilter === 'traded') return h.result !== 'pass';
      if (uiPrefs.histFilter === 'pass') return h.result === 'pass';
      return true;
    });

    const listEl = document.getElementById('statsHistory');
    if (!filtered.length) {
      listEl.innerHTML = '<div style="color:var(--muted); font-size:12px; padding:8px 0;">표시할 기록이 없습니다.</div>';
    } else {
      listEl.innerHTML = filtered.map(h => {
        const resLabel = h.result === 'win' ? '승리' : h.result === 'lose' ? '패배' : '공개·패스';
        const resCls = h.result === 'win' ? 'pos-up' : h.result === 'lose' ? 'pos-down' : '';
        const rBadge = h.result !== 'pass' ? `<span class="r-pill">${fmtR(getEntryR(h))}</span>` : '';
        const chTag = h.challengeLabel ? `<span style="color:#34d399; font-size:10px;">[${h.challengeLabel}]</span> ` : '';
        const pnlText = h.result === 'pass'
          ? '관망'
          : `${h.pnl >= 0 ? '+' : ''}${fmtWon(h.pnl)} (${h.pct >= 0 ? '+' : ''}${h.pct}%)`;
        const tradesHtml = (h.trades && h.trades.length)
          ? `<div class="hc-trades">${h.trades.map(t =>
              `<div>· ${t.date || ''} ${t.type === 'BUY' ? '매수' : '매도'} ${fmtNum(t.price)}원 × ${fmtNum(t.qty)}주 (${t.reason}${t.memo ? ' / ' + t.memo : ''})${t.type === 'SELL' ? ` [${t.pnl >= 0 ? '+' : ''}${fmtShortWon(t.pnl)}]` : ''}</div>`
            ).join('')}</div>`
          : '';
        return `
          <div class="history-card">
            <div class="hc-top">
              <div>
                ${chTag}<b>${h.name}</b> <span style="color:var(--muted)">(${h.code}) · ${h.period}</span> ${rBadge}<br/>
                <span style="font-size:11px; color:var(--muted)">${h.reason}</span>
              </div>
              <div style="text-align:right; flex-shrink:0; display:flex; flex-direction:column; align-items:flex-end; gap:3px;">
                <div style="display:flex; gap:4px; align-items:center;">
                  <b class="${resCls}">${resLabel}</b>
                  <button class="view-mini" data-view-hist="${h.id}">차트</button>
                  <button class="del-mini" data-del-hist="${h.id}">삭제</button>
                </div>
                <span class="${resCls}" style="font-size:11px; font-weight:700;">${pnlText}</span>
              </div>
            </div>
            ${tradesHtml}
          </div>`;
      }).join('');

      listEl.querySelectorAll('[data-view-hist]').forEach(btn => {
        btn.onclick = () => {
          const entry = allHistory.find(x => x.id === Number(btn.dataset.viewHist));
          if (entry) openHistoryChartReview(entry);
        };
      });
      listEl.querySelectorAll('[data-del-hist]').forEach(btn => {
        btn.onclick = () => {
          allHistory = allHistory.filter(x => x.id !== Number(btn.dataset.delHist));
          saveAll(); renderStatsModal();
        };
      });
    }
    openModal('statsModal');
  }

  // ---------- Bind Core UI Events ----------
  function bindUI() {
    window.addEventListener('resize', syncViewportHeight);
    window.addEventListener('orientationchange', () => setTimeout(syncViewportHeight, 150));
    if (window.visualViewport) window.visualViewport.addEventListener('resize', syncViewportHeight);
    bindCanvasGestures();

    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.onclick = () => closeModal(btn.dataset.close);
    });

    // Sound toggle
    document.getElementById('btnSound').onclick = () => {
      uiPrefs.soundOn = !uiPrefs.soundOn;
      saveAll(); updateToolbarToggleUI();
      if (uiPrefs.soundOn) SFX.order();
      showToast(uiPrefs.soundOn ? '효과음 켜짐' : '효과음 음소거');
    };

    // 20-Trade Challenge buttons
    document.getElementById('btnChallenge').onclick = () => openChallengeModal();
    document.getElementById('btnChReport').onclick = () => openChallengeModal();
    document.getElementById('btnChExit').onclick = () => exitChallengeToNormal();
    document.getElementById('btnChBackToNormal').onclick = () => exitChallengeToNormal();
    document.getElementById('btnChRestart').onclick = () => {
      const seed = challenge ? challenge.initialSeed : settings.defaultSeed;
      const lbl = challenge ? challenge.label : '20판 전략 검증';
      startChallengeMode(seed, lbl);
    };
    document.querySelectorAll('#chSeedPresets .pct-btn').forEach(b => {
      b.onclick = () => {
        document.getElementById('chSeedInput').value = b.dataset.cseed;
        document.querySelectorAll('#chSeedPresets .pct-btn').forEach(x => x.classList.toggle('active', x === b));
      };
    });
    document.getElementById('btnStartChallenge').onclick = () => {
      const seed = Math.max(100000, Math.round(Number(document.getElementById('chSeedInput').value) || 10000000));
      const label = document.getElementById('chLabelInput').value;
      startChallengeMode(seed, label);
    };

    // Return from History Review
    document.getElementById('btnReturnActive').onclick = () => returnToSuspendedRound();

    // Timeframe
    document.getElementById('btnTimeframe').onclick = () => {
      uiPrefs.timeframe = uiPrefs.timeframe === 'D' ? 'W' : 'D';
      rebuildViewSeries();
      const lastV = viewSeries.candles.length - 1;
      viewCount = uiPrefs.timeframe === 'W'
        ? Math.min(lastV + 8, Math.max(40, Math.round(viewCount / 5)))
        : Math.min(getMaxViewCount(), Math.max(45, Math.round(viewCount * 5)));
      viewEnd = lastV + Math.max(2, Math.round(viewCount * 0.05));
      inspectViewIdx = lastV;
      saveAll(); updateUI(); drawChart(); SFX.draw();
      showToast(uiPrefs.timeframe === 'W' ? '주봉 차트 전환' : '일봉 차트 전환');
    };

    // Log Scale
    document.getElementById('btnLogScale').onclick = () => {
      uiPrefs.logScale = !uiPrefs.logScale;
      saveAll(); updateToolbarToggleUI(); drawChart(); SFX.draw();
    };

    // Blind Market Index
    document.getElementById('btnIndexToggle').onclick = () => {
      const mKey = viewSeries?.marketKey || 'KOSPI';
      if (!uiPrefs.showIndex && !indexMaps[mKey]) {
        showToast(`지수 파일(data/${mKey === 'KOSDAQ' ? 'KQ11' : 'KS11'}.json)이 없습니다.`);
        return;
      }
      uiPrefs.showIndex = !uiPrefs.showIndex;
      saveAll(); updateToolbarToggleUI(); updateInspectBar(); drawChart(); SFX.draw();
    };

    // Landscape drawing bar toggle
    const drawBar = document.getElementById('drawToolbar');
    const drawToggleBtn = document.getElementById('btnToggleDrawBar');
    drawToggleBtn.onclick = () => {
      const open = drawBar.classList.toggle('land-open');
      drawToggleBtn.classList.toggle('active', open);
      requestAnimationFrame(resizeCanvas);
    };

    // Side panel toggles (History & Instant Inline Memo)
    function toggleSidePanel(forceState = null, targetTab = null) {
      if (targetTab) uiPrefs.sideTab = targetTab;
      uiPrefs.sideOpen = forceState !== null ? forceState : !uiPrefs.sideOpen;
      saveAll(); applySidePanelUI();
      if (uiPrefs.sideOpen) {
        if (uiPrefs.sideTab === 'memo') uiSyncHooks.forEach(fn => { try { fn(); } catch {} });
        else renderSidePanel();
      }
      requestAnimationFrame(resizeCanvas);
    }
    function toggleQuickMemo() {
      if (uiPrefs.sideOpen && uiPrefs.sideTab === 'memo') {
        toggleSidePanel(false);
      } else {
        toggleSidePanel(true, 'memo');
        setTimeout(() => {
          const el = document.getElementById('sideNoteTarget');
          if (el && !el.value) el.focus();
        }, 60);
      }
    }
    document.getElementById('btnToggleSide').onclick = () => {
      if (uiPrefs.sideOpen && uiPrefs.sideTab === 'memo') {
        toggleSidePanel(true, 'session');
      } else {
        toggleSidePanel();
      }
    };
    document.getElementById('btnQuickMemo').onclick = toggleQuickMemo;
    document.getElementById('btnFsMemo').onclick = toggleQuickMemo;
    document.getElementById('btnHideSide').onclick = () => toggleSidePanel(false);
    document.querySelectorAll('.side-tab').forEach(btn => {
      btn.onclick = () => {
        uiPrefs.sideTab = btn.dataset.sidetab;
        saveAll(); applySidePanelUI();
        if (uiPrefs.sideTab === 'memo') uiSyncHooks.forEach(fn => { try { fn(); } catch {} });
        else renderSidePanel();
        requestAnimationFrame(resizeCanvas);
      };
    });

    // Drawing tools
    document.querySelectorAll('#drawTools .mini-btn').forEach(btn => {
      btn.onclick = () => setActiveTool(btn.dataset.tool);
    });
    document.getElementById('divNCount').onchange = e => {
      uiPrefs.divN = Number(e.target.value) || 6;
      saveAll(); setActiveTool('divN');
    };
    document.getElementById('btnMagnet').onclick = () => {
      uiPrefs.magnet = !uiPrefs.magnet; saveAll(); updateToolbarToggleUI();
    };
    document.getElementById('btnCancelDraw').onclick = () => setActiveTool('none');
    document.getElementById('btnDeselectDraw').onclick = () => selectDrawing(null);
    document.getElementById('btnDeleteSelected').onclick = () => {
      if (!round || selectedDrawId === null) return;
      round.drawings = round.drawings.filter(d => d.id !== selectedDrawId);
      selectedDrawId = null;
      saveAll(); updateFloatingDrawBars(); drawChart();
      showToast('선택한 작도를 삭제했습니다.');
    };
    document.getElementById('btnDrawUndo').onclick = () => {
      if (pendingPt) { pendingPt = null; updateFloatingDrawBars(); drawChart(); return; }
      if (round && round.drawings && round.drawings.length) {
        const popped = round.drawings.pop();
        if (popped.id === selectedDrawId) selectedDrawId = null;
        saveAll(); updateFloatingDrawBars(); drawChart();
        showToast('최근 작도를 삭제했습니다.');
      }
    };
    document.getElementById('btnDrawList').onclick = () => renderDrawListModal();
    document.getElementById('btnClearAllDraws').onclick = () => {
      if (!round) return;
      round.drawings = []; selectedDrawId = null;
      saveAll(); closeModal('drawListModal'); updateFloatingDrawBars(); drawChart();
      showToast('현재 차트 작도를 모두 삭제했습니다.');
    };

    // Zoom controls
    document.getElementById('btnZoomAll').onclick = () => {
      if (!viewSeries) return;
      viewCount = viewSeries.candles.length + Math.max(4, Math.round(viewSeries.candles.length * 0.04));
      viewEnd = viewSeries.candles.length - 1 + Math.max(2, Math.round(viewCount * 0.03));
      drawChart();
    };
    document.getElementById('btnZoomIn').onclick = () => { viewCount = Math.max(15, Math.round(viewCount * 0.78)); drawChart(); };
    document.getElementById('btnZoomOut').onclick = () => { viewCount = Math.min(getMaxViewCount(), Math.round(viewCount * 1.35)); drawChart(); };
    document.getElementById('btnLatest').onclick = () => {
      if (!viewSeries) return;
      viewEnd = viewSeries.candles.length - 1 + Math.max(2, Math.round(viewCount * 0.05));
      drawChart();
    };
    document.getElementById('btnSubMode').onclick = () => {
      uiPrefs.subMode = uiPrefs.subMode === 'tv' ? 'vol' : 'tv';
      saveAll(); updateUI(); drawChart();
    };

    // Unified +1 / +5 Bar Stepper
    document.getElementById('btnStep1').onclick = () => stepBars(1);
    document.getElementById('btnStep5').onclick = () => stepBars(5);

    window.addEventListener('keydown', e => {
      if (document.querySelector('.modal-backdrop.open')) return;
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) return;
      if (e.code === 'ArrowRight' && e.shiftKey) { e.preventDefault(); stepBars(5); }
      else if (e.code === 'Space' || e.code === 'ArrowRight') { e.preventDefault(); stepBars(1); }
      else if (e.code === 'Delete' || e.code === 'Backspace') {
        if (selectedDrawId !== null && round) {
          e.preventDefault();
          round.drawings = round.drawings.filter(d => d.id !== selectedDrawId);
          selectedDrawId = null;
          saveAll(); updateFloatingDrawBars(); drawChart();
          showToast('선택한 작도를 삭제했습니다.');
        }
      } else if (e.code === 'Escape') { setActiveTool('none'); selectDrawing(null); }
    });

    // Manual Buy/Sell
    let tradeSide = 'BUY';
    function openTradeModal(side) {
      if (!round || round.status !== 'playing' || round.isHistoryReview) return;
      tradeSide = side;
      const price = currentDailyBar()[4];
      document.getElementById('tradeModalTitle').textContent = side === 'BUY' ? '수동 매수 (현재 종가)' : '수동 매도 (분할/전량 청산)';
      document.getElementById('tmPrice').textContent = fmtWon(price);
      document.getElementById('tmAvailLabel').textContent = side === 'BUY' ? '가용 현금' : '보유 수량';
      document.getElementById('tmAvail').textContent = side === 'BUY' ? fmtWon(round.cash) : `${fmtNum(round.qty)}주`;
      const confirmBtn = document.getElementById('tmConfirmBtn');
      confirmBtn.className = 'btn ' + (side === 'BUY' ? 'btn-buy' : 'btn-sell');
      confirmBtn.textContent = side === 'BUY' ? '매수 체결' : '매도 체결';
      const memoEl = document.getElementById('tmMemo');
      if (memoEl) memoEl.value = '';
      setTradePct(100);
      openModal('tradeModal');
    }
    function setTradePct(pct) {
      pct = Math.max(1, Math.min(100, Number(pct) || 100));
      document.getElementById('tmCustomPct').value = pct;
      document.querySelectorAll('#tmPctRow .pct-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.pct) === pct));
      const price = currentDailyBar()[4];
      const qty = tradeSide === 'BUY'
        ? Math.floor((round.cash * (pct / 100)) / price)
        : (pct >= 100 ? round.qty : Math.max(1, Math.floor(round.qty * (pct / 100))));
      document.getElementById('tmEstimate').textContent = `${fmtNum(qty)}주 (${fmtWon(qty * price)})`;
    }
    document.querySelectorAll('#tmPctRow .pct-btn').forEach(b => b.onclick = () => setTradePct(b.dataset.pct));
    document.getElementById('tmCustomPct').oninput = e => setTradePct(e.target.value);
    document.getElementById('btnManualBuy').onclick = () => openTradeModal('BUY');
    document.getElementById('btnManualSell').onclick = () => openTradeModal('SELL');
    document.getElementById('tmConfirmBtn').onclick = () => {
      const pct = Number(document.getElementById('tmCustomPct').value);
      const price = currentDailyBar()[4];
      const memo = (document.getElementById('tmMemo')?.value || '').trim();
      if (tradeSide === 'BUY') {
        if (executeBuy(price, pct, '수동매수', memo)) {
          closeModal('tradeModal'); saveAll(); updateUI(); drawChart();
          showToast(`${fmtNum(price)}원 수동 매수 완료`);
        }
      } else {
        if (executeSell(price, pct, '수동매도', false, memo)) {
          closeModal('tradeModal');
          if (round.hasEntered && round.qty === 0) handlePositionEmptied(`${fmtNum(price)}원 수동 전량 청산`);
          else { saveAll(); updateUI(); drawChart(); showToast(`${fmtNum(price)}원 분할 매도 완료`); }
        }
      }
    };

    // Pending Orders & Price-Based Auto Stop Loss
    let poPct = 100;
    function syncPendingTypeUI() {
      const isStopPrice = document.getElementById('poType').value === 'STOP_PRICE';
      document.getElementById('poPctField').style.display = isStopPrice ? 'none' : 'flex';
      document.getElementById('poStopPriceNote').style.display = isStopPrice ? 'block' : 'none';
      document.getElementById('poConfirmBtn').textContent = isStopPrice ? '주가 자동손절 적용' : '예약 등록';
    }
    document.getElementById('poType').onchange = () => syncPendingTypeUI();

    function openPendingModal(defaultType = 'STOP_PRICE') {
      if (!round || round.status !== 'playing' || round.isHistoryReview) return;
      const cur = currentDailyBar()[4];
      document.getElementById('poType').value = defaultType;
      document.getElementById('poCurPrice').textContent = fmtWon(cur);
      if (defaultType === 'STOP_PRICE' && round.stopPrice > 0) {
        document.getElementById('poPrice').value = round.stopPrice;
      } else {
        document.getElementById('poPrice').value = Math.max(10, Math.round(cur * (defaultType === 'TP' ? 1.1 : 0.9)));
      }
      poPct = 100;
      document.querySelectorAll('#poPctRow .pct-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.pct) === 100));
      syncPendingTypeUI();
      openModal('pendingModal');
    }
    document.getElementById('btnPendingOrder').onclick = () => openPendingModal(round.qty > 0 ? 'TP' : 'BUY');
    document.getElementById('btnQuickSL').onclick = () => {
      if (!round || round.isHistoryReview) return;
      if (round.status === 'playing') openPendingModal('STOP_PRICE');
      else if (round.status === 'passed') startNewRandomRound();
      else showResultModal();
    };
    document.querySelectorAll('#poQuickDiff .pct-btn').forEach(b => {
      b.onclick = () => {
        const cur = currentDailyBar()[4];
        document.getElementById('poPrice').value = Math.max(10, Math.round(cur * (1 + Number(b.dataset.diff) / 100)));
      };
    });
    document.querySelectorAll('#poPctRow .pct-btn').forEach(b => {
      b.onclick = () => {
        poPct = Number(b.dataset.pct);
        document.querySelectorAll('#poPctRow .pct-btn').forEach(x => x.classList.toggle('active', x === b));
      };
    });
    document.getElementById('poConfirmBtn').onclick = () => {
      const type = document.getElementById('poType').value;
      const price = Math.round(Number(document.getElementById('poPrice').value));
      if (type === 'STOP_PRICE') {
        round.stopPrice = price > 0 ? price : 0;
        SFX.order();
        closeModal('pendingModal'); saveAll(); updateUI(); drawChart();
        showToast(round.stopPrice > 0 ? `지정 주가 자동손절 설정: ${fmtNum(round.stopPrice)}원 (잔량 전량)` : '지정 주가 자동손절 해제');
        return;
      }
      if (!price || price <= 0) { showToast('올바른 가격을 입력하세요.'); return; }
      if ((type === 'SL' || type === 'TP') && round.qty <= 0) { showToast('보유 수량이 있어야 매도 예약이 가능합니다.'); return; }
      round.pendingOrders.push({ id: Date.now() + Math.random(), type, price, pct: poPct });
      SFX.order();
      closeModal('pendingModal'); saveAll(); updateUI(); drawChart();
      showToast('예약 주문이 등록되었습니다.');
    };

    // Reveal / Pass / Manual End / Next / Return
    document.getElementById('btnRevealOrNext').onclick = () => {
      if (!round) { startNewRandomRound(); return; }
      if (round.isHistoryReview) { returnToSuspendedRound(); return; }
      if (round.status === 'playing') {
        if (!round.hasEntered) {
          revealAndPassRound();
        } else if (round.qty > 0) {
          const cur = currentDailyBar()[4];
          if (!confirm(`현재 보유 중인 ${fmtNum(round.qty)}주를 현재가(${fmtNum(cur)}원)로 전량 청산하고 이 종목 매매를 종료할까요?`)) return;
          executeSell(cur, 100, '매매 종료 청산', true);
          finishRound('수동 청산 후 매매 종료');
        } else {
          const pnlStr = `${round.realizedPnl >= 0 ? '+' : ''}${fmtWon(round.realizedPnl)}`;
          if (!confirm(`현재 실현손익(${pnlStr})으로 이 종목 매매를 종료하고 정답을 공개할까요?`)) return;
          finishRound('매매 종료 (수동 정산)');
        }
      } else {
        if (isChallengeActive() && challenge.finished) openChallengeModal();
        else startNewRandomRound();
      }
    };

    // Result Modal
    document.getElementById('btnReviewChart').onclick = () => closeModal('resultModal');
    document.getElementById('btnStartNewFromRes').onclick = () => {
      closeModal('resultModal');
      if (account.isBust) openNewGameModal(true);
      else startNewRandomRound();
    };

    // New Game
    document.getElementById('btnNewGame').onclick = () => {
      if (isChallengeActive()) { openChallengeModal(); return; }
      openNewGameModal(false);
    };
    document.querySelectorAll('#ngSeedPresets .pct-btn').forEach(b => {
      b.onclick = () => {
        document.getElementById('ngSeedInput').value = b.dataset.seed;
        document.querySelectorAll('#ngSeedPresets .pct-btn').forEach(x => x.classList.toggle('active', x === b));
      };
    });
    document.getElementById('btnConfirmNewGame').onclick = async () => {
      const newSeed = Math.max(100000, Math.round(Number(document.getElementById('ngSeedInput').value) || 10000000));
      settings.defaultSeed = newSeed;
      account = createFreshAccount(newSeed);
      suspendedRound = null;
      localStorage.removeItem(KEYS.ROUND);
      saveAll(); closeModal('newGameModal');
      await startNewRandomRound();
      showToast(`새 게임 시작! 초기 시드 ${fmtWon(newSeed)}`);
    };

    // Settings & Filter Modal
    document.getElementById('btnSettings').onclick = () => openSettingsModal();
    ['fltMinCap', 'fltMaxCap', 'fltDateFrom', 'fltDateTo', 'setMinFutureBars'].forEach(id => {
      document.getElementById(id).addEventListener('input', updateFilterPreviewCount);
      document.getElementById(id).addEventListener('change', updateFilterPreviewCount);
    });
    document.getElementById('btnClearFilter').onclick = () => {
      document.getElementById('fltMinCap').value = '';
      document.getElementById('fltMaxCap').value = '';
      document.getElementById('fltDateFrom').value = '';
      document.getElementById('fltDateTo').value = '';
      updateFilterPreviewCount();
    };
    document.getElementById('btnSaveSettings').onclick = () => {
      const minC = document.getElementById('fltMinCap').value.trim();
      const maxC = document.getElementById('fltMaxCap').value.trim();
      const dFrom = document.getElementById('fltDateFrom').value;
      const dTo = document.getElementById('fltDateTo').value;
      if (minC && maxC && Number(minC) > Number(maxC)) { showToast('최소 시총이 최대 시총보다 클 수 없습니다.'); return; }
      if (dFrom && dTo && dFrom > dTo) { showToast('시작일(From)이 종료일(To)보다 늦을 수 없습니다.'); return; }
      settings.filter = { minCapEok: minC, maxCapEok: maxC, dateFrom: dFrom, dateTo: dTo };
      settings.minFutureBars = Number(document.getElementById('setMinFutureBars').value) || 120;
      settings.maxLossPct = Math.max(0, Number(document.getElementById('setMaxLossPct').value) || 0);
      settings.maxLossAmt = Math.max(0, Number(document.getElementById('setMaxLossAmt').value) || 0);
      settings.feePct = Number(document.getElementById('setFeePct').value) || 0;
      if (round && !round.isHistoryReview && round.status === 'playing') {
        const spVal = Math.round(Number(document.getElementById('setStopPrice').value) || 0);
        round.stopPrice = spVal > 0 ? spVal : 0;
      }
      saveAll(); closeModal('settingsModal'); updateUI(); drawChart(); SFX.order();
      showToast('설정 및 필터가 저장되었습니다.');
    };

    // Stats Modal
    document.getElementById('btnStats').onclick = () => renderStatsModal();
    document.querySelectorAll('#histFilters .pct-btn').forEach(b => {
      b.onclick = () => { uiPrefs.histFilter = b.dataset.hfilter; saveAll(); renderStatsModal(); };
    });
    document.getElementById('btnDeletePasses').onclick = () => {
      if (!confirm('공개·패스 기록만 일괄 삭제할까요?')) return;
      allHistory = allHistory.filter(h => h.result !== 'pass');
      saveAll(); renderStatsModal();
      showToast('패스 기록을 정리했습니다.');
    };
    document.getElementById('btnResetStats').onclick = () => {
      if (!confirm('전체 누적 전적과 모든 히스토리를 삭제할까요?')) return;
      allHistory = [];
      saveAll(); renderStatsModal();
      showToast('전체 전적이 삭제되었습니다.');
    };

    // File fallback
    const fileInput = document.getElementById('fileInput');
    document.getElementById('btnLoadFile').onclick = () => fileInput.click();
    document.getElementById('btnFallbackFile').onclick = () => fileInput.click();
    fileInput.onchange = e => {
      const f = e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (!parsed.candles) throw new Error();
          closeModal('helpModal');
          loadStockPayload(parsed, null);
        } catch { showToast('올바른 종목 JSON 파일을 선택해 주세요.'); }
      };
      reader.readAsText(f, 'utf-8');
      e.target.value = '';
    };
  }

  // ---------- Expose Clean Bridge for tools.js ----------
  window.BCG = {
    KEYS,
    MA_CONFIG,
    SFX,
    getState() {
      return {
        manifest, stockData, indexMaps, viewSeries,
        settings, uiPrefs, account, allHistory, challenge, challengeArchive, round, suspendedRound,
      };
    },
    setChallengeArchive(nextArr) {
      challengeArchive = Array.isArray(nextArr) ? nextArr : [];
      saveAll();
    },
    onUpdateUI(fn) {
      if (typeof fn === 'function') uiSyncHooks.push(fn);
    },
    computePerformanceStats,
    getEntryR,
    fmtR,
    openHistoryChartReview,
    getChartViewMeta() {
      const candles = viewSeries ? viewSeries.candles : [];
      const lastV = Math.max(0, candles.length - 1);
      const startFloat = viewEnd - viewCount;
      const firstVis = Math.max(0, Math.floor(startFloat));
      const lastVis = Math.min(lastV, Math.ceil(viewEnd));
      return { canvas, viewCount, viewEnd, firstVis, lastVis };
    },
    saveAll,
    updateUI,
    drawChart,
    syncViewportHeight,
    currentDailyBar,
    calcEffectiveMaxLossAmt,
    computeSeriesMAs,
    toScale,
    fromScale,
    fmtWon,
    fmtShortWon,
    fmtNum,
    fmtIdxVal,
    fmtTV,
    showToast,
    openModal,
    closeModal,
    start: initApp,
  };
})();
