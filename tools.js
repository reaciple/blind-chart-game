/* =====================================================================
   블라인드 차트 훈련기 - 확장 도구 모듈 (tools.js)
   - 기기 간 JSON 백업/복원
   - 트레이딩 3종 계산기 (수익·손절가 / 리스크·비중 / 물타기·평단)
   - AI 복기 일지 + 고해상도 장·단기 일봉차트 PNG 렌더러 + 프롬프트 내보내기
   - 모바일 차트 집중 전체화면 모드 (접이식 메뉴·차트·작도)
   ===================================================================== */
(() => {
  const BCG = window.BCG;
  if (!BCG) return;

  const {
    KEYS, MA_CONFIG, SFX,
    saveAll, updateUI, drawChart, syncViewportHeight,
    currentDailyBar, calcEffectiveMaxLossAmt, computeSeriesMAs,
    computePerformanceStats, getEntryR, fmtR, openHistoryChartReview,
    toScale, fromScale, fmtWon, fmtShortWon, fmtNum, fmtIdxVal, fmtTV,
    showToast, openModal, closeModal,
  } = BCG;

  // ---------- 1. Cross-Device JSON Backup & Restore ----------
  function initBackupUI() {
    function exportBackupJSON() {
      const st = BCG.getState();
      const payload = {
        app: 'blind-chart-game',
        version: 4,
        exportedAt: new Date().toISOString(),
        account: st.account,
        round: (st.round && !st.round.isHistoryReview) ? st.round : st.suspendedRound,
        challenge: st.challenge,
        challengeArchive: st.challengeArchive || [],
        allHistory: st.allHistory,
        settings: st.settings,
        uiPrefs: st.uiPrefs,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      a.href = url;
      a.download = `blind-chart-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      SFX.order();
      showToast('백업 파일(.json)이 저장되었습니다.');
    }

    function importBackupJSON(file) {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result);
          if (!data || (!Array.isArray(data.allHistory) && !data.account)) {
            throw new Error('올바른 백업 파일 형식이 아닙니다.');
          }
          const histCount = Array.isArray(data.allHistory) ? data.allHistory.length : 0;
          const ok = confirm(
            `백업 파일(${data.exportedAt ? data.exportedAt.slice(0, 10) : '날짜 미상'}, 전적 ${histCount}건)을 불러올까요?\n` +
            `※ 현재 기기의 계좌·전적·설정이 백업 파일 내용으로 교체됩니다.`
          );
          if (!ok) return;

          if (data.account) localStorage.setItem(KEYS.ACCOUNT, JSON.stringify(data.account));
          if (Array.isArray(data.allHistory)) localStorage.setItem(KEYS.HISTORY, JSON.stringify(data.allHistory));
          if (data.settings) localStorage.setItem(KEYS.SETTINGS, JSON.stringify(data.settings));
          if (data.uiPrefs) localStorage.setItem(KEYS.UI, JSON.stringify(data.uiPrefs));
          if (data.challenge) localStorage.setItem(KEYS.CHALLENGE, JSON.stringify(data.challenge));
          else localStorage.removeItem(KEYS.CHALLENGE);
          if (Array.isArray(data.challengeArchive)) localStorage.setItem(KEYS.CHALLENGE_ARCHIVE, JSON.stringify(data.challengeArchive));
          if (data.round) localStorage.setItem(KEYS.ROUND, JSON.stringify(data.round));
          else localStorage.removeItem(KEYS.ROUND);
          localStorage.removeItem(KEYS.SUSPENDED);
          localStorage.setItem(KEYS.MIGR_V3, '1');

          alert('백업 복원이 완료되었습니다. 화면을 새로고침합니다.');
          location.reload();
        } catch (err) {
          showToast('백업 복원 실패: ' + (err.message || '파일 오류'));
        }
      };
      reader.readAsText(file, 'utf-8');
    }

    const backupInput = document.getElementById('backupFileInput');
    document.getElementById('btnExportBackup').onclick = exportBackupJSON;
    document.getElementById('btnStatsExport').onclick = exportBackupJSON;
    document.getElementById('btnImportBackup').onclick = () => backupInput.click();
    document.getElementById('btnStatsImport').onclick = () => backupInput.click();
    backupInput.onchange = e => {
      importBackupJSON(e.target.files[0]);
      e.target.value = '';
    };
  }

  // ---------- 2. Trading Calculator (3 Tabs) ----------
  function initCalculatorUI() {
    const tabs = document.querySelectorAll('#calcTabs .calc-tab');
    const panes = {
      pct: document.getElementById('calcPanePct'),
      risk: document.getElementById('calcPaneRisk'),
      avg: document.getElementById('calcPaneAvg'),
    };
    tabs.forEach(t => {
      t.onclick = () => {
        tabs.forEach(x => x.classList.toggle('active', x === t));
        Object.entries(panes).forEach(([k, el]) => el.classList.toggle('active', k === t.dataset.ctab));
      };
    });

    function recalcPct() {
      const { settings } = BCG.getState();
      const base = Number(document.getElementById('cBasePrice').value) || 0;
      const target = Number(document.getElementById('cTargetPrice').value) || 0;
      const out = document.getElementById('cPctResult');
      if (base <= 0 || target <= 0) {
        out.innerHTML = '<div style="color:var(--muted)">기준가와 비교가를 입력하면 등락률과 수수료 반영 순수익률이 계산됩니다.</div>';
        return;
      }
      const diff = target - base;
      const pct = (diff / base) * 100;
      const fee = settings.feePct || 0;
      const netPct = (((target * (1 - fee / 100)) - base) / base) * 100;
      const cls = pct >= 0 ? 'pos-up' : 'pos-down';
      const recoverPct = target < base ? ((base - target) / target) * 100 : 0;
      out.innerHTML = `
        <div class="kv-row"><span>가격 등락폭 / 등락률</span><b class="${cls}">${diff >= 0 ? '+' : ''}${fmtWon(diff)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)</b></div>
        <div class="kv-row"><span>매도비용(${fee}%) 반영 순수익률</span><b class="${netPct >= 0 ? 'pos-up' : 'pos-down'}">${netPct >= 0 ? '+' : ''}${netPct.toFixed(2)}%</b></div>
        ${recoverPct > 0 ? `<div class="kv-row"><span>손실 후 원금 회복 필요 상승률</span><b>+${recoverPct.toFixed(2)}%</b></div>` : ''}
      `;
    }

    function applyPctFromBase(pctVal) {
      const base = Number(document.getElementById('cBasePrice').value) || 0;
      if (base <= 0 || isNaN(pctVal)) return;
      document.getElementById('cTargetPrice').value = Math.max(1, Math.round(base * (1 + pctVal / 100)));
      recalcPct();
    }

    function recalcRisk() {
      const seed = Number(document.getElementById('cRiskSeed').value) || 0;
      const riskPct = Number(document.getElementById('cRiskPct').value) || 0;
      const entry = Number(document.getElementById('cRiskEntry').value) || 0;
      const stop = Number(document.getElementById('cRiskStop').value) || 0;
      const out = document.getElementById('cRiskResult');
      if (seed <= 0 || riskPct <= 0 || entry <= 0 || stop <= 0 || stop >= entry) {
        out.innerHTML = '<div style="color:var(--muted)">시드·허용손실률·진입가·손절가(진입가 미만)를 입력하면 적정 비중과 R 목표가가 계산됩니다.</div>';
        return;
      }
      const maxRiskAmt = seed * (riskPct / 100);
      const riskPerShare = entry - stop;
      const stopPct = (riskPerShare / entry) * 100;
      let qty = Math.floor(maxRiskAmt / riskPerShare);
      const maxQtyByCash = Math.floor(seed / entry);
      const capped = qty > maxQtyByCash;
      if (capped) qty = maxQtyByCash;
      const investAmt = qty * entry;
      const weightPct = (investAmt / seed) * 100;
      const r1 = entry + riskPerShare;
      const r2 = entry + riskPerShare * 2;
      const r3 = entry + riskPerShare * 3;
      out.innerHTML = `
        <div class="kv-row"><span>1R 허용 손실금 / 손절폭</span><b class="pos-down">${fmtWon(maxRiskAmt)} (-${stopPct.toFixed(2)}%)</b></div>
        <div class="kv-row"><span>적정 매수 수량 / 투자금</span><b>${fmtNum(qty)}주 · ${fmtWon(investAmt)} (${weightPct.toFixed(1)}%${capped ? ', 현금한도' : ''})</b></div>
        <div class="kv-row"><span>목표가 1R / 2R / 3R</span><b class="pos-up">${fmtNum(r1)} / ${fmtNum(r2)} / ${fmtNum(r3)}원</b></div>
      `;
    }

    function recalcAvg() {
      const { stockData, round } = BCG.getState();
      const p1 = Number(document.getElementById('cAvgOldP').value) || 0;
      const q1 = Number(document.getElementById('cAvgOldQ').value) || 0;
      const p2 = Number(document.getElementById('cAvgAddP').value) || 0;
      const q2 = Number(document.getElementById('cAvgAddQ').value) || 0;
      const out = document.getElementById('cAvgResult');
      if ((q1 + q2) <= 0 || (p1 <= 0 && p2 <= 0)) {
        out.innerHTML = '<div style="color:var(--muted)">기존 보유 정보와 추가 매수 정보를 입력하면 예상 새 평단가가 계산됩니다.</div>';
        return;
      }
      const totalQ = q1 + q2;
      const totalCost = p1 * q1 + p2 * q2;
      const newAvg = totalCost / totalQ;
      const curP = stockData && round ? currentDailyBar()[4] : p2;
      const needPct = curP > 0 ? ((newAvg - curP) / curP) * 100 : 0;
      out.innerHTML = `
        <div class="kv-row"><span>예상 새 평단가</span><b style="color:#facc15">${fmtWon(newAvg)}</b></div>
        <div class="kv-row"><span>합산 수량 / 총 투자금</span><b>${fmtNum(totalQ)}주 · ${fmtWon(totalCost)}</b></div>
        <div class="kv-row"><span>현재가(${fmtNum(curP)}원) 대비 본전까지</span><b class="${needPct <= 0 ? 'pos-up' : 'pos-down'}">${needPct >= 0 ? '+' : ''}${needPct.toFixed(2)}%</b></div>
      `;
    }

    ['cBasePrice', 'cTargetPrice'].forEach(id => document.getElementById(id).addEventListener('input', recalcPct));
    document.getElementById('cPctInput').addEventListener('input', e => applyPctFromBase(Number(e.target.value)));
    document.querySelectorAll('#cQuickPct .pct-btn').forEach(b => {
      b.onclick = () => {
        document.getElementById('cPctInput').value = b.dataset.cpct;
        applyPctFromBase(Number(b.dataset.cpct));
      };
    });
    ['cRiskSeed', 'cRiskPct', 'cRiskEntry', 'cRiskStop'].forEach(id => document.getElementById(id).addEventListener('input', recalcRisk));
    ['cAvgOldP', 'cAvgOldQ', 'cAvgAddP', 'cAvgAddQ'].forEach(id => document.getElementById(id).addEventListener('input', recalcAvg));

    document.getElementById('cFillCur').onclick = () => {
      const { stockData, round } = BCG.getState();
      if (!stockData || !round) return;
      document.getElementById('cBasePrice').value = currentDailyBar()[4];
      recalcPct();
    };
    document.getElementById('cFillCur2').onclick = () => {
      const { stockData, round } = BCG.getState();
      if (!stockData || !round) return;
      document.getElementById('cTargetPrice').value = currentDailyBar()[4];
      recalcPct();
    };
    document.getElementById('cFillAvg').onclick = () => {
      const { round } = BCG.getState();
      if (!round || round.avgPrice <= 0) { showToast('현재 보유 중인 포지션이 없습니다.'); return; }
      document.getElementById('cBasePrice').value = Math.round(round.avgPrice);
      recalcPct();
    };
    document.getElementById('cFillBal').onclick = () => {
      const { stockData, round } = BCG.getState();
      if (!round) return;
      document.getElementById('cRiskSeed').value = Math.round(round.cash + round.qty * (stockData ? currentDailyBar()[4] : 0));
      recalcRisk();
    };
    document.getElementById('cFillHolding').onclick = () => {
      const { round } = BCG.getState();
      if (!round || round.qty <= 0) { showToast('현재 보유 중인 포지션이 없습니다.'); return; }
      document.getElementById('cAvgOldP').value = Math.round(round.avgPrice);
      document.getElementById('cAvgOldQ').value = round.qty;
      document.getElementById('cAvgAddP').value = currentDailyBar()[4];
      recalcAvg();
    };

    function applyStopFromCalc(inputId) {
      const { round } = BCG.getState();
      if (!round || round.isHistoryReview || round.status !== 'playing') {
        showToast('진행 중인 종목에서만 주가손절을 설정할 수 있습니다.'); return;
      }
      const val = Math.round(Number(document.getElementById(inputId).value) || 0);
      if (val <= 0) { showToast('올바른 손절 주가를 먼저 계산해 주세요.'); return; }
      round.stopPrice = val;
      SFX.order();
      saveAll(); updateUI(); drawChart();
      closeModal('calcModal');
      showToast(`지정 주가 자동손절 설정 완료: ${fmtNum(val)}원`);
    }
    document.getElementById('cApplyStopBtn').onclick = () => applyStopFromCalc('cTargetPrice');
    document.getElementById('cApplyRiskStopBtn').onclick = () => applyStopFromCalc('cRiskStop');

    document.getElementById('btnCalc').onclick = () => {
      const { stockData, round, settings } = BCG.getState();
      if (stockData && round) {
        const cur = currentDailyBar()[4];
        const base = round.qty > 0 ? Math.round(round.avgPrice) : cur;
        document.getElementById('cBasePrice').value = base;
        document.getElementById('cTargetPrice').value = round.stopPrice > 0 ? round.stopPrice : Math.round(base * (1 - (settings.maxLossPct || 10) / 100));
        document.getElementById('cRiskSeed').value = Math.round(round.cash + round.qty * cur);
        document.getElementById('cRiskEntry').value = cur;
        document.getElementById('cRiskStop').value = round.stopPrice > 0 ? round.stopPrice : Math.round(cur * 0.9);
        if (round.qty > 0) {
          document.getElementById('cAvgOldP').value = Math.round(round.avgPrice);
          document.getElementById('cAvgOldQ').value = round.qty;
          document.getElementById('cAvgAddP').value = cur;
        }
      }
      recalcPct(); recalcRisk(); recalcAvg();
      openModal('calcModal');
    };
  }

  // ---------- 3. AI Review Journal & High-Res Chart Export ----------
  function hasAnyNote(notes) {
    if (!notes) return false;
    return Boolean((notes.target || '').trim() || (notes.buy || '').trim() || (notes.sell || '').trim() || (notes.question || '').trim());
  }

  function updateMemoIndicators() {
    const { round } = BCG.getState();
    const filled = round ? hasAnyNote(round.notes) : false;
    const tab = document.getElementById('sideTabMemo');
    const hdrBtn = document.getElementById('btnQuickMemo');
    if (tab) {
      tab.classList.toggle('has-memo', filled);
      tab.textContent = filled ? '✏️ 기록●' : '✏️ 기록';
    }
    if (hdrBtn) {
      hdrBtn.classList.toggle('has-memo', filled);
    }
  }

  function syncRoundNotesToHistory() {
    const { round, allHistory, account, challenge, challengeArchive } = BCG.getState();
    if (!round || !round.notes) return;
    if (round.historyId) {
      const h1 = allHistory.find(x => x.id === round.historyId);
      if (h1) h1.notes = { ...round.notes };
      const h2 = account.sessionRounds.find(x => x.id === round.historyId);
      if (h2) h2.notes = { ...round.notes };
      if (challenge && Array.isArray(challenge.rounds)) {
        const h3 = challenge.rounds.find(x => x.id === round.historyId);
        if (h3) h3.notes = { ...round.notes };
      }
      if (Array.isArray(challengeArchive)) {
        for (const arch of challengeArchive) {
          const h4 = (arch.rounds || []).find(x => x.id === round.historyId);
          if (h4) h4.notes = { ...round.notes };
        }
      }
    }
    updateMemoIndicators();
    saveAll();
  }

  // 매수 -> (부분매도) -> 전량매도(보유수량 0) 단위로 매매 구간 자동 분리
  function getTradeCycles(round, dailyCandles) {
    const trades = round.trades || [];
    const maxCandleIdx = Math.max(0, (dailyCandles?.length || 1) - 1);
    const cycles = [];
    const annotatedAll = [];
    let holding = 0;
    let buf = [];
    let bNo = 0, sNo = 0;

    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      const isBuy = t.type === 'BUY';
      const tag = isBuy ? `B${++bNo}` : `S${++sNo}`;
      const qty = Math.max(0, Number(t.qty) || 0);
      const item = { ...t, _tag: tag, _tradeNo: i };
      annotatedAll.push(item);
      buf.push(item);

      if (isBuy) {
        holding += qty;
      } else {
        holding = Math.max(0, holding - qty);
        // 보유 수량이 0이 된 시점 = 전량 매도 시점
        if (holding === 0) {
          const endIdx = Math.max(0, Math.min(maxCandleIdx, item.idx));
          cycles.push({
            cycleNo: cycles.length + 1,
            endIdx,
            firstTradeIdx: Math.min(...buf.map(x => x.idx)),
            trades: buf,
            isClosed: true,
            isEmpty: false,
          });
          buf = [];
        }
      }
    }

    // 아직 전량 매도되지 않은 진행 중 포지션이 남아 있는 경우
    if (buf.length > 0) {
      const lastSell = [...buf].reverse().find(x => x.type === 'SELL');
      const isPlayingNow = !round.isHistoryReview && round.status === 'playing';
      const rawEnd = isPlayingNow ? round.currentIdx : (lastSell ? lastSell.idx : round.currentIdx);
      const endIdx = Math.max(0, Math.min(maxCandleIdx, rawEnd));
      cycles.push({
        cycleNo: cycles.length + 1,
        endIdx,
        firstTradeIdx: Math.min(...buf.map(x => x.idx)),
        trades: buf,
        isClosed: false,
        isEmpty: false,
      });
    }

    // 체결 내역이 아예 없는 경우 (진입 전 / 관망 패스)
    if (cycles.length === 0) {
      const endIdx = Math.max(0, Math.min(maxCandleIdx, round.currentIdx));
      cycles.push({
        cycleNo: 1,
        endIdx,
        firstTradeIdx: round.startIdx,
        trades: [],
        isClosed: false,
        isEmpty: true,
      });
    }

    return { cycles, annotatedAll };
  }

  function drawDailyChartPanelOnCtx(c2d, x0, y0, W, H, opts) {
    const { stockData, round, indexMaps, uiPrefs } = BCG.getState();
    const anchorEndIdx = Math.max(0, Math.min(stockData.candles.length - 1, opts.anchorEndIdx ?? round.currentIdx));
    const daily = stockData.candles.slice(0, anchorEndIdx + 1);
    const total = daily.length;
    const endIdx = total - 1;
    let startIdx = Math.max(0, total - opts.barsCount);

    const cycleTrades = opts.cycleTrades || [];
    if (opts.ensureTrades && cycleTrades.length > 0) {
      const firstTradeIdx = Math.min(...cycleTrades.map(t => t.idx));
      if (firstTradeIdx < startIdx && (endIdx - firstTradeIdx) <= 180) {
        startIdx = Math.max(0, firstTradeIdx - 12);
      }
    }

    const sliceLen = Math.max(1, endIdx - startIdx + 1);
    const isBlind = !round.isHistoryReview && round.status === 'playing';
    const marketKey = round.market && round.market.includes('KOSDAQ') ? 'KOSDAQ' : 'KOSPI';
    const idxMap = indexMaps[marketKey];
    const showIdx = uiPrefs.showIndex && Boolean(idxMap);
    const maAll = computeSeriesMAs(daily);

    c2d.save();
    c2d.fillStyle = '#0b1120';
    c2d.fillRect(x0, y0, W, H);
    c2d.strokeStyle = '#334155';
    c2d.lineWidth = 2;
    c2d.strokeRect(x0 + 1, y0 + 1, W - 2, H - 2);

    const headerH = 38;
    c2d.fillStyle = '#131c31';
    c2d.fillRect(x0 + 2, y0 + 2, W - 4, headerH);
    const titleStock = isBlind ? `BLIND 종목 (${round.market})` : `${round.name} (${round.code} · ${round.market})`;
    const rangeStr = isBlind
      ? `D${startIdx - round.startIdx} ~ D+${endIdx - round.startIdx}`
      : `${daily[startIdx][0]} ~ ${daily[endIdx][0]}`;
    const anchorTag = opts.anchorLabel ? `  |  ${opts.anchorLabel}` : '';
    c2d.fillStyle = '#f8fafc';
    c2d.font = 'bold 15px sans-serif';
    c2d.textAlign = 'left';
    c2d.fillText(`[${opts.title} · ${sliceLen}일봉] ${titleStock}  |  ${rangeStr}${anchorTag}  |  ${uiPrefs.logScale ? 'LOG' : 'LINEAR'}`, x0 + 14, y0 + 25);

    let lx = x0 + W - 295;
    c2d.font = 'bold 12px sans-serif';
    for (const cfg of MA_CONFIG) {
      if (!cfg.on) continue;
      c2d.fillStyle = cfg.color;
      c2d.fillText(`MA${cfg.p}`, lx, y0 + 24);
      lx += 52;
    }

    // Pane layout: Stock -> Volume/TV -> Index
    const padL = 14, rightAxisW = 92, xAxisH = 26, gapH = 14;
    const plotX = x0 + padL;
    const plotW = W - padL - rightAxisW;
    const padTop = y0 + headerH + 14;
    const availH = H - headerH - 14 - xAxisH - (showIdx ? gapH * 2 : gapH);
    const subH = Math.floor(availH * (showIdx ? 0.17 : 0.21));
    const idxH = showIdx ? Math.floor(availH * 0.22) : 0;
    const mainH = availH - subH - idxH;
    const subTop = padTop + mainH + gapH;
    const idxTop = subTop + subH + gapH;
    const bottomY = showIdx ? (idxTop + idxH) : (subTop + subH);

    let pMin = Infinity, pMax = -Infinity, subMax = 1;
    for (let i = startIdx; i <= endIdx; i++) {
      const b = daily[i];
      if (b[3] < pMin) pMin = b[3];
      if (b[2] > pMax) pMax = b[2];
      for (const cfg of MA_CONFIG) {
        if (!cfg.on) continue;
        const v = maAll[cfg.p][i];
        if (v !== null) { if (v < pMin) pMin = v; if (v > pMax) pMax = v; }
      }
      const sv = uiPrefs.subMode === 'tv' ? b[6] : b[5];
      if (sv > subMax) subMax = sv;
    }
    if (!isFinite(pMin) || !isFinite(pMax) || pMax <= pMin) { pMin = 10; pMax = 100; }
    let sMin = toScale(Math.max(1, pMin)), sMax = toScale(Math.max(1, pMax));
    const sPad = (sMax - sMin) * 0.12;
    sMin -= sPad; sMax += sPad;
    if (!uiPrefs.logScale && sMin < 0) sMin = 0;

    // Slight right padding (+2.5 slots) so final full-sell candle & badge sit cleanly inside plot
    const xOf = (idx) => plotX + ((idx - startIdx + 0.5) / (sliceLen + 2.5)) * plotW;
    const yOf = (price) => padTop + (1 - (toScale(price) - sMin) / (sMax - sMin)) * mainH;
    const stepX = plotW / (sliceLen + 2.5);
    const bodyW = Math.max(1.5, Math.min(14, stepX * 0.68));

    // Horizontal Grid & Price Axis
    c2d.strokeStyle = '#1e293b';
    c2d.lineWidth = 1;
    c2d.fillStyle = '#cbd5e1';
    c2d.font = 'bold 12px sans-serif';
    c2d.textAlign = 'left';
    for (let g = 0; g <= 5; g++) {
      const y = padTop + (mainH / 5) * g;
      const pv = fromScale(sMax - ((sMax - sMin) / 5) * g);
      c2d.beginPath(); c2d.moveTo(plotX, y); c2d.lineTo(plotX + plotW, y); c2d.stroke();
      c2d.fillText(fmtNum(pv), plotX + plotW + 6, y + 4);
    }

    // Vertical Date Grid & X-axis labels
    const tickCount = 6;
    c2d.textAlign = 'center';
    for (let k = 0; k <= tickCount; k++) {
      const idx = Math.min(endIdx, startIdx + Math.round(((sliceLen - 1) / tickCount) * k));
      const x = xOf(idx);
      c2d.strokeStyle = 'rgba(30,41,59,0.6)';
      c2d.beginPath(); c2d.moveTo(x, padTop); c2d.lineTo(x, bottomY); c2d.stroke();
      c2d.fillStyle = '#94a3b8';
      c2d.font = '11.5px sans-serif';
      const rel = idx - round.startIdx;
      const lbl = isBlind ? `D${rel >= 0 ? '+' + rel : rel}` : daily[idx][0];
      c2d.fillText(lbl, x, bottomY + 18);
    }

    // Blind Start vertical line
    if (round.startIdx >= startIdx && round.startIdx <= endIdx) {
      const sx = xOf(round.startIdx);
      c2d.save();
      c2d.strokeStyle = 'rgba(245,158,11,0.55)';
      c2d.setLineDash([5, 5]);
      c2d.lineWidth = 1.5;
      c2d.beginPath(); c2d.moveTo(sx, padTop); c2d.lineTo(sx, bottomY); c2d.stroke();
      c2d.fillStyle = '#f59e0b';
      c2d.font = 'bold 11px sans-serif';
      c2d.textAlign = 'left';
      c2d.fillText('START', sx + 4, padTop + 14);
      c2d.restore();
    }

    // Candles
    for (let i = startIdx; i <= endIdx; i++) {
      const b = daily[i];
      const x = xOf(i);
      const col = b[4] >= b[1] ? '#ef4444' : '#3b82f6';
      c2d.strokeStyle = col; c2d.fillStyle = col; c2d.lineWidth = 1.2;
      c2d.beginPath(); c2d.moveTo(x, yOf(b[2])); c2d.lineTo(x, yOf(b[3])); c2d.stroke();
      const yO = yOf(b[1]), yC = yOf(b[4]);
      c2d.fillRect(x - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1.5, Math.abs(yC - yO)));
    }

    // Moving Averages
    for (const cfg of MA_CONFIG) {
      if (!cfg.on) continue;
      const arr = maAll[cfg.p];
      c2d.strokeStyle = cfg.color;
      c2d.lineWidth = 1.6;
      c2d.beginPath();
      let started = false;
      for (let i = startIdx; i <= endIdx; i++) {
        const v = arr[i];
        if (v === null) continue;
        const x = xOf(i), y = yOf(v);
        if (!started) { c2d.moveTo(x, y); started = true; }
        else c2d.lineTo(x, y);
      }
      c2d.stroke();
    }

    // StopPrice Line if set (only for active/open chart)
    if (round.stopPrice > 0 && (!opts.isClosedCycle)) {
      const sy = yOf(round.stopPrice);
      if (sy >= padTop && sy <= padTop + mainH) {
        c2d.save();
        c2d.strokeStyle = '#fb7185'; c2d.lineWidth = 1.5; c2d.setLineDash([6, 4]);
        c2d.beginPath(); c2d.moveTo(plotX, sy); c2d.lineTo(plotX + plotW, sy); c2d.stroke();
        c2d.fillStyle = '#fb7185'; c2d.font = 'bold 11px sans-serif'; c2d.textAlign = 'left';
        c2d.fillText(`STOP ${fmtNum(round.stopPrice)}`, plotX + 6, sy - 4);
        c2d.restore();
      }
    }

    // High-Visibility B / S Callout Badges (Current cycle vivid, prior cycles dimmed)
    const activeTradeNos = new Set(cycleTrades.map(t => t._tradeNo));
    const drawTrades = (opts.allAnnotatedTrades || cycleTrades).filter(tr => tr.idx >= startIdx && tr.idx <= endIdx);
    const placedLabels = [];

    drawTrades.forEach(tr => {
      const isBuy = tr.type === 'BUY';
      const isCurrentCycle = activeTradeNos.size === 0 || activeTradeNos.has(tr._tradeNo);
      const x = xOf(tr.idx);
      const b = daily[tr.idx];
      const anchorY = isBuy ? yOf(b[3]) : yOf(b[2]);
      const tag = `${tr._tag} ${fmtNum(tr.price)}`;
      const bgCol = isBuy ? '#dc2626' : '#2563eb';
      const borderCol = isBuy ? '#fde047' : '#7dd3fc';

      let labelY = isBuy ? Math.min(padTop + mainH - 14, anchorY + 26) : Math.max(padTop + 16, anchorY - 26);
      for (const prev of placedLabels) {
        if (Math.abs(prev.x - x) < 92 && Math.abs(prev.y - labelY) < 22) {
          labelY += isBuy ? 22 : -22;
        }
      }
      labelY = Math.max(padTop + 14, Math.min(padTop + mainH - 14, labelY));
      placedLabels.push({ x, y: labelY });

      const fillY = Math.max(padTop + 2, Math.min(padTop + mainH - 2, yOf(tr.price)));
      c2d.save();
      if (!isCurrentCycle) c2d.globalAlpha = 0.45;
      c2d.strokeStyle = borderCol;
      c2d.lineWidth = isCurrentCycle ? 1.6 : 1.1;
      c2d.beginPath(); c2d.moveTo(x, fillY); c2d.lineTo(x, labelY); c2d.stroke();

      c2d.fillStyle = borderCol;
      c2d.beginPath(); c2d.arc(x, fillY, isCurrentCycle ? 4.5 : 3.2, 0, Math.PI * 2); c2d.fill();

      c2d.font = 'bold 12px sans-serif';
      const tw = c2d.measureText(tag).width + 12;
      const bx = Math.max(plotX + 2, Math.min(plotX + plotW - tw - 2, x - tw / 2));
      const by = labelY - 10;
      c2d.fillStyle = bgCol;
      c2d.fillRect(bx, by, tw, 20);
      c2d.strokeStyle = borderCol;
      c2d.lineWidth = 1.5;
      c2d.strokeRect(bx, by, tw, 20);
      c2d.fillStyle = '#ffffff';
      c2d.textAlign = 'center';
      c2d.fillText(tag, bx + tw / 2, by + 14);
      c2d.restore();
    });

    // Sub-pane 1: Volume / Trading Value
    c2d.strokeStyle = '#334155'; c2d.lineWidth = 1;
    c2d.beginPath(); c2d.moveTo(plotX, subTop - 4); c2d.lineTo(plotX + plotW + rightAxisW - 6, subTop - 4); c2d.stroke();
    c2d.fillStyle = '#94a3b8'; c2d.font = 'bold 11px sans-serif'; c2d.textAlign = 'left';
    c2d.fillText(uiPrefs.subMode === 'tv' ? '거래대금' : '거래량', plotX + 4, subTop + 11);
    c2d.fillText(uiPrefs.subMode === 'tv' ? fmtTV(subMax) : fmtNum(subMax), plotX + plotW + 6, subTop + 11);

    for (let i = startIdx; i <= endIdx; i++) {
      const b = daily[i];
      const x = xOf(i);
      const sv = uiPrefs.subMode === 'tv' ? b[6] : b[5];
      const bh = (sv / subMax) * Math.max(6, subH - 4);
      c2d.fillStyle = b[4] >= b[1] ? 'rgba(239,68,68,0.65)' : 'rgba(59,130,246,0.65)';
      c2d.fillRect(x - bodyW / 2, subTop + subH - bh, bodyW, bh);
    }

    // Sub-pane 2: Market Index
    if (showIdx) {
      c2d.strokeStyle = '#334155'; c2d.lineWidth = 1;
      c2d.beginPath(); c2d.moveTo(plotX, idxTop - 4); c2d.lineTo(plotX + plotW + rightAxisW - 6, idxTop - 4); c2d.stroke();

      let iMin = Infinity, iMax = -Infinity;
      for (let i = startIdx; i <= endIdx; i++) {
        const ib = idxMap[daily[i][0]];
        if (!ib) continue;
        if (ib[3] < iMin) iMin = ib[3];
        if (ib[2] > iMax) iMax = ib[2];
      }
      if (isFinite(iMin) && isFinite(iMax) && iMax > iMin) {
        const iPad = (iMax - iMin) * 0.1;
        iMin -= iPad; iMax += iPad;
        const yIdx = (v) => idxTop + (1 - (v - iMin) / (iMax - iMin)) * idxH;
        for (let i = startIdx; i <= endIdx; i++) {
          const ib = idxMap[daily[i][0]];
          if (!ib) continue;
          const x = xOf(i);
          const col = ib[4] >= ib[1] ? 'rgba(239,68,68,0.85)' : 'rgba(59,130,246,0.85)';
          c2d.strokeStyle = col; c2d.fillStyle = col; c2d.lineWidth = 1.1;
          c2d.beginPath(); c2d.moveTo(x, yIdx(ib[2])); c2d.lineTo(x, yIdx(ib[3])); c2d.stroke();
          const y1 = yIdx(ib[1]), y2 = yIdx(ib[4]);
          c2d.fillRect(x - bodyW / 2, Math.min(y1, y2), bodyW, Math.max(1.2, Math.abs(y2 - y1)));
        }
        c2d.fillStyle = '#38bdf8'; c2d.font = 'bold 11.5px sans-serif'; c2d.textAlign = 'left';
        c2d.fillText(`${marketKey} 지수`, plotX + 4, idxTop + 12);
        const lastIB = idxMap[daily[endIdx][0]];
        if (lastIB) {
          c2d.fillStyle = '#cbd5e1'; c2d.font = 'bold 11px sans-serif';
          c2d.fillText(fmtIdxVal(lastIB[4]), plotX + plotW + 6, yIdx(lastIB[4]) + 4);
        }
      }
    }

    c2d.restore();
  }

  function getSelectedCyclesForExport() {
    const { stockData, round } = BCG.getState();
    const { cycles, annotatedAll } = getTradeCycles(round, stockData.candles);
    const selEl = document.getElementById('aiCycleSelect');
    const selVal = selEl ? selEl.value : 'all';
    let targetCycles = cycles;
    if (selVal !== 'all') {
      const idx = Number(selVal);
      if (!isNaN(idx) && cycles[idx]) targetCycles = [cycles[idx]];
    }
    return { cycles, targetCycles, annotatedAll };
  }

  function buildAiExportCanvas(mode = 'combined') {
    const { stockData, round } = BCG.getState();
    const { cycles, targetCycles, annotatedAll } = getSelectedCyclesForExport();
    const longBars = Number(document.getElementById('aiLongBars').value) || 260;
    const shortBars = Number(document.getElementById('aiShortBars').value) || 75;
    const isBlind = !round.isHistoryReview && round.status === 'playing';
    const multiCycle = cycles.length > 1;

    const specs = [];
    targetCycles.forEach(cyc => {
      const endDateStr = isBlind
        ? `D+${cyc.endIdx - round.startIdx}`
        : (stockData.candles[cyc.endIdx]?.[0] || '');
      const prefix = cyc.isEmpty
        ? ''
        : (multiCycle ? `${cyc.cycleNo}차 매매 · ` : (cyc.isClosed ? '매매 완료 · ' : '진행 중 · '));
      const anchorLabel = cyc.isEmpty
        ? `기준: 현재 시점(${endDateStr})`
        : cyc.isClosed
          ? `기준: ${cyc.cycleNo}차 전량매도(${endDateStr})`
          : `기준: ${cyc.cycleNo}차 진행 중(${endDateStr})`;

      if (mode === 'combined' || mode === 'long') {
        specs.push({
          title: `${prefix}장기 일봉차트`,
          barsCount: longBars,
          ensureTrades: false,
          anchorEndIdx: cyc.endIdx,
          anchorLabel,
          cycleTrades: cyc.trades,
          allAnnotatedTrades: annotatedAll,
          isClosedCycle: cyc.isClosed,
        });
      }
      if (mode === 'combined' || mode === 'short') {
        specs.push({
          title: `${prefix}단기 일봉차트 (타점 확대)`,
          barsCount: shortBars,
          ensureTrades: true,
          anchorEndIdx: cyc.endIdx,
          anchorLabel,
          cycleTrades: cyc.trades,
          allAnnotatedTrades: annotatedAll,
          isClosedCycle: cyc.isClosed,
        });
      }
    });

    const W = 1400;
    const panelH = specs.length >= 6 ? 560 : 660;
    const gap = 16;

    const c = document.createElement('canvas');
    c.width = W;
    c.height = panelH * specs.length + gap * Math.max(0, specs.length - 1);
    const g = c.getContext('2d');
    g.fillStyle = '#020617';
    g.fillRect(0, 0, c.width, c.height);

    specs.forEach((sp, idx) => {
      drawDailyChartPanelOnCtx(g, 0, idx * (panelH + gap), W, panelH, sp);
    });
    return { canvas: c, panelCount: specs.length, cycleCount: targetCycles.length };
  }

  // 현재 열려있는 메인 차트 상태(줌·스크롤·일/주봉·작도·B/S마커) 그대로 PNG 생성
  function buildCurrentViewExportCanvas() {
    const { stockData, round, viewSeries, uiPrefs } = BCG.getState();
    if (!stockData || !round || !viewSeries) return null;
    drawChart();
    const meta = BCG.getChartViewMeta();
    const liveCanvas = meta.canvas;
    if (!liveCanvas || liveCanvas.width < 10 || liveCanvas.height < 10) return null;

    const scale = liveCanvas.width < 1100 ? Math.min(2, 1200 / liveCanvas.width) : 1;
    const chartW = Math.round(liveCanvas.width * scale);
    const chartH = Math.round(liveCanvas.height * scale);
    const headerH = Math.max(40, Math.round(chartW * 0.032));

    const out = document.createElement('canvas');
    out.width = chartW;
    out.height = headerH + chartH;
    const g = out.getContext('2d');

    // Solid dark background (live canvas uses CSS container background)
    g.fillStyle = '#0b1120';
    g.fillRect(0, 0, out.width, out.height);

    // Header bar
    g.fillStyle = '#131c31';
    g.fillRect(0, 0, out.width, headerH);
    g.strokeStyle = '#334155';
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(0, headerH - 0.75); g.lineTo(out.width, headerH - 0.75); g.stroke();

    const isBlind = !round.isHistoryReview && round.status === 'playing';
    const tfLabel = uiPrefs.timeframe === 'W' ? '주봉' : '일봉';
    const titleStock = isBlind ? `BLIND 종목 (${round.market})` : `${round.name} (${round.code} · ${round.market})`;
    const candles = viewSeries.candles;
    const cFirst = candles[meta.firstVis] || candles[0];
    const cLast = candles[meta.lastVis] || candles[candles.length - 1];
    const rangeStr = isBlind
      ? `D+${round.currentIdx - round.startIdx} (진행 중)`
      : `${cFirst?.[0] || ''} ~ ${cLast?.[0] || ''}`;

    const fontSize = Math.max(13, Math.round(headerH * 0.38));
    g.fillStyle = '#f8fafc';
    g.font = `bold ${fontSize}px sans-serif`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(`[현재 화면 캡처 · ${tfLabel}] ${titleStock}  |  ${rangeStr}  |  ${uiPrefs.logScale ? 'LOG' : 'LINEAR'}`, 14, headerH / 2);

    // Active MA Legend on right
    const activeMAs = MA_CONFIG.filter(m => m.on);
    const maFont = Math.max(11, Math.round(headerH * 0.3));
    g.font = `bold ${maFont}px sans-serif`;
    let rx = out.width - 14;
    g.textAlign = 'right';
    for (let i = activeMAs.length - 1; i >= 0; i--) {
      const cfg = activeMAs[i];
      const lbl = `MA${cfg.p}`;
      g.fillStyle = cfg.color;
      g.fillText(lbl, rx, headerH / 2);
      rx -= (g.measureText(lbl).width + 12);
    }

    // Draw live chart image verbatim
    g.drawImage(liveCanvas, 0, headerH, chartW, chartH);
    return out;
  }

  function downloadCurrentChartPNG() {
    const { round, uiPrefs } = BCG.getState();
    const c = buildCurrentViewExportCanvas();
    if (!c) { showToast('먼저 종목 차트를 불러와 주세요.'); return; }
    const isBlind = !round.isHistoryReview && round.status === 'playing';
    const baseName = isBlind ? `BLIND_R${round.roundNo}` : `${round.name}_${round.code}`;
    const tf = uiPrefs.timeframe === 'W' ? '주봉' : '일봉';
    const a = document.createElement('a');
    a.download = `${baseName}_현재차트_${tf}.png`;
    a.href = c.toDataURL('image/png');
    document.body.appendChild(a);
    a.click();
    a.remove();
    SFX.order();
    showToast('현재 열려있는 차트 화면 그대로 PNG 저장되었습니다.');
  }

  function buildAiPromptText() {
    const { stockData, round, settings } = BCG.getState();
    if (!stockData || !round) return '';
    const daily = stockData.candles;
    const isBlind = !round.isHistoryReview && round.status === 'playing';
    const curBar = daily[round.currentIdx];
    const startBar = daily[round.startIdx];
    const stockLabel = isBlind ? `비공개 종목 (${round.market})` : `${round.name} (${round.code} · ${round.market})`;
    const periodLabel = isBlind
      ? `D+0 ~ D+${round.currentIdx - round.startIdx} (진행 중)`
      : `${startBar[0]} ~ ${curBar[0]} (${round.currentIdx - round.startIdx}봉)`;

    const pnlPct = round.startBalance > 0 ? ((round.realizedPnl / round.startBalance) * 100).toFixed(2) : '0.00';
    const riskAmt = round.riskAmt || calcEffectiveMaxLossAmt() || Math.round(round.startBalance * 0.10);
    const rMult = (round.realizedPnl / Math.max(1, riskAmt)).toFixed(2);
    const notes = round.notes || { target: '', buy: '', sell: '', question: '' };
    const { cycles } = getTradeCycles(round, daily);

    const lines = [];
    lines.push('아래는 제가 블라인드 차트 훈련기에서 진행한 가상 매매 내역과 기록입니다.');
    lines.push('함께 첨부한 **장기 일봉차트**와 **단기 일봉차트**(B/S 마커 표시, 전량 매도 시점 기준)를 참고하여, 종목 선정·진입 타점·청산/손절 기준의 장단점과 개선점을 솔직하게 피드백해 주세요.');
    lines.push('');
    lines.push('## 1. 종목 및 매매 요약');
    lines.push(`- **종목:** ${stockLabel}`);
    lines.push(`- **진행 상태:** ${isBlind ? '진행 중(블라인드)' : (round.status === 'win' ? '승리' : round.status === 'lose' ? '패배' : '관망·공개')} (${round.endReason || '매매 진행 중'})`);
    lines.push(`- **구간:** ${periodLabel}`);
    if (cycles.length > 1 || (cycles.length === 1 && !cycles[0].isEmpty)) {
      const cycDesc = cycles.map(c => {
        const dt = isBlind ? `D+${c.endIdx - round.startIdx}` : (daily[c.endIdx]?.[0] || '');
        return `${c.cycleNo}차(${c.isClosed ? '전량매도 ' : '진행중 '}${dt})`;
      }).join(' / ');
      lines.push(`- **차트 기준 매매 차수:** 총 ${cycles.length}회 — ${cycDesc}`);
    }
    lines.push(`- **실현 손익:** ${round.realizedPnl >= 0 ? '+' : ''}${fmtWon(round.realizedPnl)} (${Number(pnlPct) >= 0 ? '+' : ''}${pnlPct}% / ${Number(rMult) >= 0 ? '+' : ''}${rMult}R)`);
    lines.push(`- **손절 설정:** 매수평단 손실률 -${settings.maxLossPct}%(잔량 무관 전량) / 지정 주가손절 ${round.stopPrice > 0 ? fmtWon(round.stopPrice) : '미설정'} / 매도비용 ${settings.feePct}%`);
    if (round.qty > 0 && !round.isHistoryReview) {
      lines.push(`- **현재 잔여 보유:** ${fmtNum(round.qty)}주 (평단 ${fmtWon(round.avgPrice)}, 현재가 ${fmtWon(curBar[4])})`);
    }

    lines.push('');
    lines.push('## 2. 나의 매매 판단 기록');
    lines.push(`- **매매 대상 선정 이유:** ${notes.target.trim() || '(미작성)'}`);
    lines.push(`- **매수 이유:** ${notes.buy.trim() || '(미작성)'}`);
    lines.push(`- **매도 이유:** ${notes.sell.trim() || '(미작성)'}`);
    if (notes.question.trim()) {
      lines.push(`- **AI에게 특히 묻고 싶은 점:** ${notes.question.trim()}`);
    }

    lines.push('');
    lines.push('## 3. 체결 내역 (차트 B/S 마커 대응)');
    if (!round.trades.length) {
      lines.push('- 체결된 매매 없음 (진입 전 또는 관망)');
    } else {
      lines.push('| 마커 | 차수 | 시점 | 구분 | 체결가 | 수량 | 사유/메모 | 실현손익 |');
      lines.push('| :--- | :---: | :--- | :--- | ---: | ---: | :--- | ---: |');
      cycles.forEach(cyc => {
        cyc.trades.forEach(t => {
          const dt = isBlind ? `D+${t.relDay}` : (t.date || daily[t.idx]?.[0] || '');
          const memoStr = t.memo ? `${t.reason} / ${t.memo}` : t.reason;
          const pnlCell = t.type === 'SELL' ? `${t.pnl >= 0 ? '+' : ''}${fmtWon(t.pnl)}` : '-';
          lines.push(`| ${t._tag} | ${cyc.cycleNo}차 | ${dt} | ${t.type === 'BUY' ? '매수' : '매도'} | ${fmtNum(t.price)} | ${fmtNum(t.qty)} | ${memoStr} | ${pnlCell} |`);
        });
      });
    }

    const maAll = computeSeriesMAs(daily.slice(0, round.currentIdx + 1));
    const eventLabels = new Map();
    const addEventTag = (idx, label) => {
      if (idx < 0 || idx > round.currentIdx) return;
      const arr = eventLabels.get(idx) || [];
      if (!arr.includes(label)) arr.push(label);
      eventLabels.set(idx, arr);
    };

    addEventTag(round.startIdx, 'START');
    const allAnnotated = cycles.flatMap(c => c.trades);
    if (allAnnotated.length === 0) {
      addEventTag(round.currentIdx, isBlind ? '현재시점' : '종료시점');
    } else {
      allAnnotated.forEach(t => {
        const act = t.type === 'BUY' ? '매수' : '매도';
        if (t.idx - 1 >= 0) addEventTag(t.idx - 1, `${t._tag} 전일`);
        addEventTag(t.idx, `${t._tag} ${act}`);
      });
    }

    const keyIndices = [...eventLabels.keys()].sort((a, b) => a - b);

    lines.push('');
    lines.push('## 4. 매매 핵심 시점 일봉 상세 수치 (차트 정밀 판독 보조)');
    lines.push('| 구분 | 시점 | 시가 | 고가 | 저가 | 종가 | 등락률 | 거래대금 | MA5 | MA20 | MA60 | MA120 |');
    lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    keyIndices.forEach(i => {
      const b = daily[i];
      const prev = i > 0 ? daily[i - 1] : null;
      const chgPct = prev && prev[4] > 0 ? (((b[4] - prev[4]) / prev[4]) * 100).toFixed(1) : '0.0';
      const chgStr = `${Number(chgPct) >= 0 ? '+' : ''}${chgPct}%`;
      const evStr = (eventLabels.get(i) || []).join(' / ');
      const dt = isBlind ? `D${i - round.startIdx >= 0 ? '+' + (i - round.startIdx) : (i - round.startIdx)}` : b[0];
      const m5 = maAll[5][i] ? fmtNum(maAll[5][i]) : '-';
      const m20 = maAll[20][i] ? fmtNum(maAll[20][i]) : '-';
      const m60 = maAll[60][i] ? fmtNum(maAll[60][i]) : '-';
      const m120 = maAll[120][i] ? fmtNum(maAll[120][i]) : '-';
      lines.push(`| ${evStr} | ${dt} | ${fmtNum(b[1])} | ${fmtNum(b[2])} | ${fmtNum(b[3])} | ${fmtNum(b[4])} | ${chgStr} | ${fmtTV(b[6])} | ${m5} | ${m20} | ${m60} | ${m120} |`);
    });

    return lines.join('\n');
  }

  function initAiReviewUI() {
    function populateCycleSelector() {
      const { stockData, round } = BCG.getState();
      const selEl = document.getElementById('aiCycleSelect');
      const sumEl = document.getElementById('aiCycleSummary');
      if (!stockData || !round || !selEl) return;

      const { cycles } = getTradeCycles(round, stockData.candles);
      const isBlind = !round.isHistoryReview && round.status === 'playing';
      const prevVal = selEl.value;
      selEl.innerHTML = '';

      const totalCharts = cycles.length * 2;
      const optAll = document.createElement('option');
      optAll.value = 'all';
      optAll.textContent = cycles.length > 1
        ? `전체 매매 구간 (${cycles.length}회 · 통합 총 ${totalCharts}개 차트)`
        : (cycles[0].isEmpty ? '현재 시점 기준 (장·단기 2개 차트)' : '1차 매매 기준 (장·단기 2개 차트)');
      selEl.appendChild(optAll);

      if (cycles.length > 1) {
        cycles.forEach((cyc, idx) => {
          const dt = isBlind ? `D+${cyc.endIdx - round.startIdx}` : (stockData.candles[cyc.endIdx]?.[0] || '');
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = `${cyc.cycleNo}차 매매만 — ${cyc.isClosed ? '전량매도' : '진행중'} ${dt} (2개 차트)`;
          selEl.appendChild(opt);
        });
      }

      if ([...selEl.options].some(o => o.value === prevVal)) selEl.value = prevVal;
      else selEl.value = 'all';

      if (sumEl) {
        if (cycles[0].isEmpty) {
          sumEl.textContent = '체결 내역이 없어 현재 보고 있는 시점 기준으로 생성됩니다.';
        } else {
          const desc = cycles.map(cyc => {
            const dt = isBlind ? `D+${cyc.endIdx - round.startIdx}` : (stockData.candles[cyc.endIdx]?.[0] || '');
            return `${cyc.cycleNo}차 ${cyc.isClosed ? '전량매도' : '진행중'}(${dt})`;
          }).join(' · ');
          sumEl.textContent = `자동 감지 기준: ${desc} → 통합 저장 시 총 ${totalCharts}개 차트`;
        }
      }
    }

    function renderPreview() {
      const { stockData, round } = BCG.getState();
      if (!stockData || !round) return;
      const { canvas: off } = buildAiExportCanvas('combined');
      const prev = document.getElementById('aiPreviewCanvas');
      prev.width = off.width;
      prev.height = off.height;
      prev.getContext('2d').drawImage(off, 0, 0);
    }

    function openAiReviewModal() {
      const { stockData, round } = BCG.getState();
      if (!stockData || !round) { showToast('먼저 종목 데이터를 불러와 주세요.'); return; }
      if (!round.notes) round.notes = { target: '', buy: '', sell: '', question: '' };
      document.getElementById('aiNoteTarget').value = round.notes.target || '';
      document.getElementById('aiNoteBuy').value = round.notes.buy || '';
      document.getElementById('aiNoteSell').value = round.notes.sell || '';
      document.getElementById('aiNoteQuestion').value = round.notes.question || '';
      const isBlind = !round.isHistoryReview && round.status === 'playing';
      document.getElementById('aiModalTitle').textContent = isBlind
        ? 'AI 매매 복기 (진행 중 · 비공개)'
        : `AI 매매 복기 — ${round.name} (${round.code})`;
      populateCycleSelector();
      openModal('aiReviewModal');
      requestAnimationFrame(renderPreview);
    }

    const sideMap = {
      target: 'sideNoteTarget',
      buy: 'sideNoteBuy',
      sell: 'sideNoteSell',
      question: 'sideNoteQuestion',
    };
    const bindNote = (id, field) => {
      document.getElementById(id).addEventListener('input', e => {
        const { round } = BCG.getState();
        if (!round) return;
        if (!round.notes) round.notes = { target: '', buy: '', sell: '', question: '' };
        round.notes[field] = e.target.value;
        const sideEl = document.getElementById(sideMap[field]);
        if (sideEl && sideEl.value !== e.target.value) sideEl.value = e.target.value;
        syncRoundNotesToHistory();
      });
    };
    bindNote('aiNoteTarget', 'target');
    bindNote('aiNoteBuy', 'buy');
    bindNote('aiNoteSell', 'sell');
    bindNote('aiNoteQuestion', 'question');

    document.getElementById('aiCycleSelect').onchange = renderPreview;
    document.getElementById('aiLongBars').onchange = renderPreview;
    document.getElementById('aiShortBars').onchange = renderPreview;
    document.getElementById('btnRefreshAiPreview').onclick = () => {
      populateCycleSelector();
      renderPreview();
    };
    document.getElementById('btnAiNote').onclick = openAiReviewModal;
    document.getElementById('btnOpenAiFromRes').onclick = () => {
      closeModal('resultModal');
      openAiReviewModal();
    };

    // Quick capture buttons (toolbar + AI modal)
    document.getElementById('btnCaptureCurrentChart').onclick = downloadCurrentChartPNG;
    document.getElementById('btnSaveAiCurrentView').onclick = downloadCurrentChartPNG;

    async function copyTextSafe(txt) {
      try {
        await navigator.clipboard.writeText(txt);
        return true;
      } catch {
        const ta = document.createElement('textarea');
        ta.value = txt;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus(); ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch {}
        ta.remove();
        return ok;
      }
    }

    function downloadCanvasPNG(mode) {
      const { round } = BCG.getState();
      const { canvas: c, panelCount } = buildAiExportCanvas(mode);
      const isBlind = !round.isHistoryReview && round.status === 'playing';
      const baseName = isBlind ? `BLIND_R${round.roundNo}` : `${round.name}_${round.code}`;
      const selVal = document.getElementById('aiCycleSelect')?.value || 'all';
      const cycTag = selVal === 'all' ? '' : `_${Number(selVal) + 1}차`;
      const suffix = mode === 'combined' ? `장단기통합_${panelCount}차트` : mode === 'long' ? `장기일봉_${panelCount}차트` : `단기일봉_${panelCount}차트`;
      const a = document.createElement('a');
      a.download = `${baseName}${cycTag}_${suffix}.png`;
      a.href = c.toDataURL('image/png');
      document.body.appendChild(a);
      a.click();
      a.remove();
      SFX.order();
      showToast(`${suffix.replace('_', ' ')} PNG가 저장되었습니다.`);
    }

    document.getElementById('btnCopyAiPrompt').onclick = async () => {
      const txt = buildAiPromptText();
      const ok = await copyTextSafe(txt);
      SFX.order();
      showToast(ok ? 'AI 질문·매매내역·수치 텍스트를 복사했습니다!' : '복사에 실패했습니다.');
    };
    document.getElementById('btnSaveAiCombined').onclick = () => downloadCanvasPNG('combined');
    document.getElementById('btnSaveAiLong').onclick = () => downloadCanvasPNG('long');
    document.getElementById('btnSaveAiShort').onclick = () => downloadCanvasPNG('short');

    document.getElementById('btnShareAiPack').onclick = async () => {
      const { round } = BCG.getState();
      const txt = buildAiPromptText();
      await copyTextSafe(txt);
      const { canvas: c } = buildAiExportCanvas('combined');
      c.toBlob(async blob => {
        if (!blob) { downloadCanvasPNG('combined'); return; }
        const isBlind = !round.isHistoryReview && round.status === 'playing';
        const fname = `${isBlind ? 'BLIND' : round.code}_AI복기차트.png`;
        const file = new File([blob], fname, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ title: '블라인드 차트 AI 복기', text: txt, files: [file] });
            return;
          } catch {}
        }
        downloadCanvasPNG('combined');
        showToast('텍스트는 복사되고 통합 차트 PNG가 저장되었습니다. AI 채팅창에 바로 붙여넣고 이미지를 첨부하세요.');
      }, 'image/png');
    };
  }

  // ---------- 4. Mobile Focus Fullscreen Mode Controller ----------
  function initFullscreenUI() {
    const appEl = document.getElementById('appRoot');
    const btnFs = document.getElementById('btnFullscreen');
    const btnExit = document.getElementById('btnFsExit');
    const btnMenu = document.getElementById('btnFsMenu');
    const btnTools = document.getElementById('btnFsTools');
    const btnDraw = document.getElementById('btnFsDraw');

    let fsMenuOpen = false;
    let fsToolsOpen = false;
    let fsDrawOpen = false;

    function applyFullscreenUI() {
      const { uiPrefs, stockData, round } = BCG.getState();
      const on = Boolean(uiPrefs.fullscreen);
      appEl.classList.toggle('fs-mode', on);
      appEl.classList.toggle('fs-show-menu', on && fsMenuOpen);
      appEl.classList.toggle('fs-show-tools', on && fsToolsOpen);
      appEl.classList.toggle('fs-show-draw', on && fsDrawOpen);

      btnFs.classList.toggle('active', on);
      btnFs.textContent = on ? '축소' : '⛶전체';
      btnMenu.classList.toggle('on', fsMenuOpen);
      btnTools.classList.toggle('on', fsToolsOpen);
      btnDraw.classList.toggle('on', fsDrawOpen);

      if (stockData && round) updateUI();
      requestAnimationFrame(syncViewportHeight);
    }

    function setFullscreen(nextOn) {
      const { uiPrefs } = BCG.getState();
      uiPrefs.fullscreen = Boolean(nextOn);
      if (uiPrefs.fullscreen) {
        fsMenuOpen = false;
        fsToolsOpen = false;
        fsDrawOpen = false;
        if (document.documentElement.requestFullscreen) {
          document.documentElement.requestFullscreen().catch(() => {});
        }
      } else {
        if (document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
      }
      saveAll();
      applyFullscreenUI();
      SFX.draw();
    }

    btnFs.onclick = () => setFullscreen(!BCG.getState().uiPrefs.fullscreen);
    btnExit.onclick = () => setFullscreen(false);
    btnMenu.onclick = () => { fsMenuOpen = !fsMenuOpen; applyFullscreenUI(); };
    btnTools.onclick = () => { fsToolsOpen = !fsToolsOpen; applyFullscreenUI(); };
    btnDraw.onclick = () => { fsDrawOpen = !fsDrawOpen; applyFullscreenUI(); };

    document.addEventListener('fullscreenchange', () => {
      requestAnimationFrame(syncViewportHeight);
    });

    applyFullscreenUI();
  }

  // ---------- 5. Inline Side-Panel Instant Memo Controller ----------
  function initInlineMemoUI() {
    const pairs = [
      ['sideNoteTarget', 'aiNoteTarget', 'target'],
      ['sideNoteBuy', 'aiNoteBuy', 'buy'],
      ['sideNoteSell', 'aiNoteSell', 'sell'],
      ['sideNoteQuestion', 'aiNoteQuestion', 'question'],
    ];
    let lastFocusedEl = document.getElementById('sideNoteTarget');
    let savedTimer = null;

    function flashSaved() {
      const tag = document.getElementById('sideMemoSaved');
      if (!tag) return;
      tag.textContent = '저장됨 ✓';
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => { tag.textContent = '자동저장'; }, 1200);
    }

    function syncInlineMemoFromRound() {
      const { stockData, round } = BCG.getState();
      if (!round) return;
      if (!round.notes) round.notes = { target: '', buy: '', sell: '', question: '' };

      const badgeEl = document.getElementById('sideMemoBadge');
      if (badgeEl && stockData) {
        const isBlind = !round.isHistoryReview && round.status === 'playing';
        const dRel = round.currentIdx - round.startIdx;
        badgeEl.textContent = isBlind
          ? `R${round.roundNo} · D+${dRel} 기록`
          : `${round.name} (${round.code})`;
      }

      pairs.forEach(([sideId, , field]) => {
        const el = document.getElementById(sideId);
        if (!el) return;
        const val = round.notes[field] || '';
        if (document.activeElement !== el && el.value !== val) {
          el.value = val;
        }
      });
      updateMemoIndicators();
    }

    pairs.forEach(([sideId, aiId, field]) => {
      const el = document.getElementById(sideId);
      if (!el) return;
      el.addEventListener('focus', () => { lastFocusedEl = el; });
      el.addEventListener('input', e => {
        const { round } = BCG.getState();
        if (!round) return;
        if (!round.notes) round.notes = { target: '', buy: '', sell: '', question: '' };
        round.notes[field] = e.target.value;
        const aiEl = document.getElementById(aiId);
        if (aiEl && aiEl.value !== e.target.value) aiEl.value = e.target.value;
        syncRoundNotesToHistory();
        flashSaved();
      });
    });

    // Quick timestamp/price stamp into active memo textarea
    const stampBtn = document.getElementById('btnSideStamp');
    if (stampBtn) {
      stampBtn.onclick = () => {
        const { stockData, round } = BCG.getState();
        if (!stockData || !round) return;
        const targetEl = lastFocusedEl || document.getElementById('sideNoteBuy');
        const bar = currentDailyBar();
        const isBlind = !round.isHistoryReview && round.status === 'playing';
        const dt = isBlind ? `D+${round.currentIdx - round.startIdx}` : bar[0];
        const stamp = `[${dt} · ${fmtNum(bar[4])}원] `;
        const cur = targetEl.value;
        const prefix = cur && !cur.endsWith('\n') && !cur.endsWith(' ') ? '\n' : '';
        targetEl.value = cur + prefix + stamp;
        targetEl.focus();
        targetEl.dispatchEvent(new Event('input', { bubbles: true }));
        SFX.draw();
      };
    }

    const aiJumpBtn = document.getElementById('btnSideOpenAi');
    if (aiJumpBtn) {
      aiJumpBtn.onclick = () => {
        document.getElementById('btnAiNote')?.click();
      };
    }

    BCG.onUpdateUI(syncInlineMemoFromRound);
  }

  // ---------- 6. 20-Trade Post-Game Box Score & Multi-Set Progression ----------
  function initChallengeBoxScoreUI() {
    let activeTab = 'sheet';
    let selectedSessionKey = 'current';
    let roundFilter = 'all';
    let sortAsc = true; // 1 -> 20 chronological game log by default

    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function getAllChallengeSessions() {
      const { challenge, challengeArchive, account } = BCG.getState();
      const list = [];
      const activeId = (challenge && challenge.active) ? (challenge.id || 'active') : null;

      if (challenge && challenge.active) {
        const tradedCnt = (challenge.rounds || []).filter(r => r.result === 'win' || r.result === 'lose').length;
        list.push({
          key: 'current',
          id: activeId,
          isCurrent: true,
          label: challenge.label || '20판 전략 검증',
          target: challenge.target || 20,
          initialSeed: challenge.initialSeed || 10000000,
          finalBalance: account.balance,
          isBust: Boolean(account.isBust),
          finished: Boolean(challenge.finished || account.isBust),
          startedAt: challenge.startedAt || '',
          endedAt: challenge.finished ? new Date().toISOString().slice(0, 10) : '진행중',
          completed: tradedCnt,
          passes: challenge.passes || (challenge.rounds || []).filter(r => r.result === 'pass').length,
          rounds: challenge.rounds || [],
        });
      }

      const arch = Array.isArray(challengeArchive) ? challengeArchive : [];
      for (const a of arch) {
        if (activeId !== null && a.id === activeId) continue;
        const tradedCnt = (a.rounds || []).filter(r => r.result === 'win' || r.result === 'lose').length;
        list.push({
          key: `arch_${a.id}`,
          id: a.id,
          isCurrent: false,
          label: a.label || '20판 전략 검증',
          target: a.target || 20,
          initialSeed: a.initialSeed || 10000000,
          finalBalance: a.finalBalance ?? a.initialSeed ?? 10000000,
          isBust: Boolean(a.isBust),
          finished: Boolean(a.finished),
          startedAt: a.startedAt || '',
          endedAt: a.endedAt || '',
          completed: tradedCnt,
          passes: a.passes ?? (a.rounds || []).filter(r => r.result === 'pass').length,
          rounds: a.rounds || [],
        });
      }
      return list;
    }

    function classifyLossCause(entry) {
      const reasons = [
        entry.reason || '',
        ...(entry.trades || []).filter(t => t.type === 'SELL').map(t => t.reason || ''),
      ].join(' ');
      if (reasons.includes('지정 주가')) return '지정 주가손절';
      if (reasons.includes('평단 대비') || reasons.includes('매수평단 대비')) return '평단 손실률(-%) 손절';
      if (reasons.includes('손절예약') || reasons.includes('손절 예약')) return '손절 예약 체결';
      if (reasons.includes('최대 손실금액')) return '최대 손실금액 한도';
      if (reasons.includes('데이터 종료') || reasons.includes('데이터 끝')) return '데이터 끝 강제청산';
      if (reasons.includes('파산')) return '잔고 부족 파산';
      return '수동 청산·손절';
    }

    function analyzeSessionDeep(sess) {
      const st = computePerformanceStats(sess.rounds, sess.initialSeed);
      const retPct = sess.initialSeed > 0 ? ((sess.finalBalance - sess.initialSeed) / sess.initialSeed) * 100 : 0;
      const netPnl = sess.finalBalance - sess.initialSeed;
      const traded = (sess.rounds || []).filter(r => r.result === 'win' || r.result === 'lose');
      const wins = traded.filter(r => r.result === 'win');
      const losses = traded.filter(r => r.result === 'lose');

      const avgBarsWin = wins.length ? wins.reduce((s, r) => s + (r.bars || 0), 0) / wins.length : 0;
      const avgBarsLose = losses.length ? losses.reduce((s, r) => s + (r.bars || 0), 0) / losses.length : 0;
      const avgTradesWin = wins.length ? wins.reduce((s, r) => s + (r.trades?.length || 0), 0) / wins.length : 0;
      const avgTradesLose = losses.length ? losses.reduce((s, r) => s + (r.trades?.length || 0), 0) / losses.length : 0;
      const notedCount = (sess.rounds || []).filter(r => hasAnyNote(r.notes)).length;

      // Count re-entry stocks (stocks with >= 2 BUY cycles or >= 2 sells after re-buy)
      let reentryCount = 0;
      for (const r of traded) {
        const buys = (r.trades || []).filter(t => t.type === 'BUY').length;
        if (buys >= 2) reentryCount += 1;
      }

      // Chronological split: 1st half vs 2nd half (tilt/fatigue check)
      const chronoTraded = [...traded].reverse();
      const mid = Math.ceil(chronoTraded.length / 2);
      const firstHalf = chronoTraded.slice(0, mid);
      const secondHalf = chronoTraded.slice(mid);
      const firstHalfR = firstHalf.length ? firstHalf.reduce((s, r) => s + getEntryR(r), 0) / firstHalf.length : 0;
      const secondHalfR = secondHalf.length ? secondHalf.reduce((s, r) => s + getEntryR(r), 0) / secondHalf.length : 0;

      // Loss cause breakdown
      const causeMap = new Map();
      let totalLossAbs = 0;
      for (const l of losses) {
        const cause = classifyLossCause(l);
        const absLoss = Math.abs(Math.min(0, l.pnl || 0));
        totalLossAbs += absLoss;
        const prev = causeMap.get(cause) || { cause, count: 0, lossAbs: 0, sumR: 0 };
        prev.count += 1;
        prev.lossAbs += absLoss;
        prev.sumR += getEntryR(l);
        causeMap.set(cause, prev);
      }
      const lossCauses = [...causeMap.values()].sort((a, b) => b.lossAbs - a.lossAbs || b.count - a.count);
      const topLossCause = lossCauses[0] ? `${lossCauses[0].cause}(${lossCauses[0].count}건)` : '-';

      const worstLosses = [...losses].sort((a, b) => (a.pnl || 0) - (b.pnl || 0)).slice(0, 3);
      const bestWins = [...wins].sort((a, b) => (b.pnl || 0) - (a.pnl || 0)).slice(0, 3);

      return {
        st, retPct, netPnl, traded, chronoTraded, wins, losses,
        avgBarsWin, avgBarsLose, avgTradesWin, avgTradesLose,
        notedCount, reentryCount, firstHalfR, secondHalfR,
        lossCauses, totalLossAbs, topLossCause, worstLosses, bestWins,
      };
    }

    function drawEquityCanvas(sess, analysis) {
      const c = document.getElementById('chEquityCanvas');
      if (!c) return;
      const rect = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const W = Math.max(300, Math.floor(rect.width || 600));
      const H = Math.max(150, Math.floor(rect.height || 170));
      c.width = W * dpr;
      c.height = H * dpr;
      const g = c.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      g.fillStyle = '#080d19';
      g.fillRect(0, 0, W, H);

      const chrono = analysis.chronoTraded;
      if (!chrono.length) {
        g.fillStyle = '#64748b';
        g.font = 'bold 12px sans-serif';
        g.textAlign = 'center';
        g.fillText('완료된 매매가 쌓이면 누적 R 곡선과 판별 막대가 표시됩니다.', W / 2, H / 2);
        return;
      }

      const rVals = chrono.map(r => getEntryR(r));
      const cumR = [];
      let run = 0;
      for (const rv of rVals) { run += rv; cumR.push(run); }

      const allVals = [0, ...rVals, ...cumR];
      let vMin = Math.min(...allVals);
      let vMax = Math.max(...allVals);
      if (vMax - vMin < 1) { vMin -= 0.5; vMax += 0.5; }
      const pad = (vMax - vMin) * 0.14;
      vMin -= pad; vMax += pad;

      const padL = 42, padR = 14, padT = 18, padB = 22;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const slots = Math.max(chrono.length, sess.target || 20);
      const xOf = (idx) => padL + ((idx + 0.5) / slots) * plotW;
      const yOf = (v) => padT + (1 - (v - vMin) / (vMax - vMin)) * plotH;
      const yZero = yOf(0);

      // Grid lines
      g.strokeStyle = '#1e293b';
      g.lineWidth = 1;
      g.fillStyle = '#94a3b8';
      g.font = '10px sans-serif';
      g.textAlign = 'right';
      for (let k = 0; k <= 4; k++) {
        const val = vMax - ((vMax - vMin) / 4) * k;
        const y = padT + (plotH / 4) * k;
        g.beginPath(); g.moveTo(padL, y); g.lineTo(W - padR, y); g.stroke();
        g.fillText(`${val >= 0 ? '+' : ''}${val.toFixed(1)}R`, padL - 5, y + 3);
      }

      // Zero baseline
      g.strokeStyle = '#475569';
      g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(padL, yZero); g.lineTo(W - padR, yZero); g.stroke();
      g.setLineDash([]);

      // Per-trade R bars
      const bw = Math.max(4, Math.min(20, (plotW / slots) * 0.52));
      rVals.forEach((rv, i) => {
        const x = xOf(i);
        const y = yOf(rv);
        g.fillStyle = rv >= 0 ? 'rgba(239,68,68,0.52)' : 'rgba(59,130,246,0.58)';
        g.fillRect(x - bw / 2, Math.min(y, yZero), bw, Math.max(2, Math.abs(y - yZero)));
      });

      // Cumulative R line
      g.strokeStyle = '#facc15';
      g.lineWidth = 2.2;
      g.beginPath();
      cumR.forEach((cv, i) => {
        const x = xOf(i), y = yOf(cv);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      });
      g.stroke();

      // Dots & X labels
      g.textAlign = 'center';
      cumR.forEach((cv, i) => {
        const x = xOf(i), y = yOf(cv);
        g.fillStyle = rVals[i] >= 0 ? '#f87171' : '#60a5fa';
        g.beginPath(); g.arc(x, y, 3.2, 0, Math.PI * 2); g.fill();
        g.strokeStyle = '#0b1120'; g.lineWidth = 1; g.stroke();
        if (slots <= 20 || i % 2 === 0 || i === cumR.length - 1) {
          g.fillStyle = '#94a3b8';
          g.font = '9.5px sans-serif';
          g.fillText(`${i + 1}`, x, H - 6);
        }
      });

      // Legend
      g.font = 'bold 10px sans-serif';
      g.textAlign = 'left';
      g.fillStyle = '#facc15'; g.fillText('● 누적 R', padL + 4, 12);
      g.fillStyle = '#f87171'; g.fillText('■ 수익 판', padL + 62, 12);
      g.fillStyle = '#60a5fa'; g.fillText('■ 손실 판', padL + 118, 12);
    }

    function drawTrendCanvas(sessionsChrono) {
      const c = document.getElementById('chTrendCanvas');
      if (!c) return;
      const rect = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const W = Math.max(300, Math.floor(rect.width || 600));
      const H = Math.max(150, Math.floor(rect.height || 175));
      c.width = W * dpr;
      c.height = H * dpr;
      const g = c.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      g.fillStyle = '#080d19';
      g.fillRect(0, 0, W, H);

      if (!sessionsChrono.length) {
        g.fillStyle = '#64748b';
        g.font = 'bold 12px sans-serif';
        g.textAlign = 'center';
        g.fillText('20판 챌린지 회차가 누적되면 회차별 성장 추이 그래프가 표시됩니다.', W / 2, H / 2);
        return;
      }

      const items = sessionsChrono.map((s, idx) => {
        const a = analyzeSessionDeep(s);
        return { num: idx + 1, label: s.label, retPct: a.retPct, expR: a.st.expectancyR, winRate: a.st.winRatePct };
      });

      const padL = 44, padR = 44, padT = 22, padB = 26;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;

      // Left axis: Expectancy R
      const expVals = [0, ...items.map(x => x.expR)];
      let eMin = Math.min(...expVals), eMax = Math.max(...expVals);
      if (eMax - eMin < 0.6) { eMin -= 0.3; eMax += 0.3; }
      const ePad = (eMax - eMin) * 0.2;
      eMin -= ePad; eMax += ePad;

      // Right axis: Return %
      const retVals = [0, ...items.map(x => x.retPct)];
      let rMin = Math.min(...retVals), rMax = Math.max(...retVals);
      if (rMax - rMin < 10) { rMin -= 5; rMax += 5; }
      const rPad = (rMax - rMin) * 0.2;
      rMin -= rPad; rMax += rPad;

      const xOf = (i) => padL + ((i + 0.5) / Math.max(1, items.length)) * plotW;
      const yExp = (v) => padT + (1 - (v - eMin) / (eMax - eMin)) * plotH;
      const yRet = (v) => padT + (1 - (v - rMin) / (rMax - rMin)) * plotH;

      // Horizontal Grid
      g.strokeStyle = '#1e293b'; g.lineWidth = 1;
      for (let k = 0; k <= 4; k++) {
        const y = padT + (plotH / 4) * k;
        g.beginPath(); g.moveTo(padL, y); g.lineTo(W - padR, y); g.stroke();
        const ev = eMax - ((eMax - eMin) / 4) * k;
        const rv = rMax - ((rMax - rMin) / 4) * k;
        g.fillStyle = '#34d399'; g.font = '9.5px sans-serif'; g.textAlign = 'right';
        g.fillText(`${ev >= 0 ? '+' : ''}${ev.toFixed(2)}R`, padL - 4, y + 3);
        g.fillStyle = '#f59e0b'; g.textAlign = 'left';
        g.fillText(`${rv >= 0 ? '+' : ''}${rv.toFixed(0)}%`, W - padR + 4, y + 3);
      }

      // Zero line for Expectancy
      const yE0 = yExp(0);
      g.strokeStyle = '#475569'; g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(padL, yE0); g.lineTo(W - padR, yE0); g.stroke();
      g.setLineDash([]);

      // Return % Bars
      const bw = Math.max(10, Math.min(34, (plotW / Math.max(1, items.length)) * 0.42));
      const yR0 = yRet(0);
      items.forEach((it, i) => {
        const x = xOf(i), y = yRet(it.retPct);
        g.fillStyle = it.retPct >= 0 ? 'rgba(245,158,11,0.42)' : 'rgba(59,130,246,0.45)';
        g.fillRect(x - bw / 2, Math.min(y, yR0), bw, Math.max(2, Math.abs(y - yR0)));
      });

      // Expectancy R Line
      g.strokeStyle = '#34d399'; g.lineWidth = 2.4;
      g.beginPath();
      items.forEach((it, i) => {
        const x = xOf(i), y = yExp(it.expR);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      });
      g.stroke();

      items.forEach((it, i) => {
        const x = xOf(i), y = yExp(it.expR);
        g.fillStyle = '#34d399';
        g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill();
        g.strokeStyle = '#0b1120'; g.lineWidth = 1.2; g.stroke();

        g.fillStyle = '#e2e8f0'; g.font = 'bold 10px sans-serif'; g.textAlign = 'center';
        g.fillText(`${it.num}회차`, x, H - 9);
      });

      // Legend
      g.font = 'bold 10px sans-serif'; g.textAlign = 'left';
      g.fillStyle = '#34d399'; g.fillText('● 판당 R기댓값(좌)', padL + 2, 13);
      g.fillStyle = '#f59e0b'; g.fillText('■ 회차 수익률%(우)', padL + 118, 13);
    }

    function renderRoundLog(sess) {
      const logEl = document.getElementById('boxRoundLog');
      if (!logEl) return;
      const totalRounds = (sess.rounds || []).length;
      const withNo = (sess.rounds || []).map((r, i) => ({ ...r, _seqNo: totalRounds - i }));
      const ordered = sortAsc ? [...withNo].reverse() : withNo;

      const filtered = ordered.filter(r => {
        if (roundFilter === 'lose') return r.result === 'lose';
        if (roundFilter === 'win') return r.result === 'win';
        if (roundFilter === 'pass') return r.result === 'pass';
        if (roundFilter === 'noted') return hasAnyNote(r.notes);
        return true;
      });

      if (!filtered.length) {
        logEl.innerHTML = '<div style="font-size:11.5px; color:var(--muted); padding:8px;">선택한 필터 조건에 해당하는 종목 기록이 없습니다.</div>';
        return;
      }

      logEl.innerHTML = filtered.map(r => {
        const resCls = r.result === 'win' ? 'win' : r.result === 'lose' ? 'lose' : 'pass';
        const txtCls = r.result === 'win' ? 'pos-up' : r.result === 'lose' ? 'pos-down' : '';
        const tag = r.result === 'win' ? '승' : r.result === 'lose' ? '패' : '패스';
        const rBadge = r.result !== 'pass' ? `<span class="r-pill">${fmtR(getEntryR(r))}</span>` : '';
        const pnlTxt = r.result === 'pass'
          ? '관망'
          : `${r.pnl >= 0 ? '+' : ''}${fmtWon(r.pnl)} (${r.pct >= 0 ? '+' : ''}${r.pct}%)`;

        let bNo = 0, sNo = 0;
        const tradesHtml = (r.trades && r.trades.length)
          ? `<div class="brc-trades">${r.trades.map(t => {
              const isBuy = t.type === 'BUY';
              const mTag = isBuy ? `B${++bNo}` : `S${++sNo}`;
              const pnlPart = !isBuy ? ` <b class="${t.pnl >= 0 ? 'pos-up' : 'pos-down'}">${t.pnl >= 0 ? '+' : ''}${fmtShortWon(t.pnl)}</b>` : '';
              const memoPart = t.memo ? ` · ${escapeHtml(t.memo)}` : '';
              return `<span class="brc-trade-pill ${isBuy ? 'buy' : 'sell'}"><b>${mTag}</b> ${fmtNum(t.price)}원(${fmtNum(t.qty)}주)${pnlPart} <span style="color:var(--muted)">${escapeHtml(t.reason)}${memoPart}</span></span>`;
            }).join('')}</div>`
          : '';

        const notes = r.notes || {};
        const noteLines = [];
        if ((notes.target || '').trim()) noteLines.push(`<div><b>🎯 선정:</b> ${escapeHtml(notes.target.trim())}</div>`);
        if ((notes.buy || '').trim()) noteLines.push(`<div><b>📥 매수:</b> ${escapeHtml(notes.buy.trim())}</div>`);
        if ((notes.sell || '').trim()) noteLines.push(`<div><b>📤 매도:</b> ${escapeHtml(notes.sell.trim())}</div>`);
        if ((notes.question || '').trim()) noteLines.push(`<div><b>❓ 복기/질문:</b> ${escapeHtml(notes.question.trim())}</div>`);
        const notesHtml = noteLines.length
          ? `<div class="brc-notes">${noteLines.join('')}</div>`
          : `<div style="font-size:10px; color:#64748b;">작성된 매매 메모 없음</div>`;

        return `
          <div class="box-round-card ${resCls}">
            <div class="brc-head">
              <div>
                <b>#${r._seqNo} ${escapeHtml(r.name)}</b> <span style="color:var(--muted); font-size:10.5px;">(${r.code}) · ${r.period} (${r.bars || 0}봉)</span>
                <span class="${txtCls}" style="font-weight:800;">[${tag}]</span> ${rBadge}
                <div style="font-size:10.5px; color:var(--muted); margin-top:2px;">종료사유: ${escapeHtml(r.reason || '-')}</div>
              </div>
              <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                <b class="${txtCls}" style="font-size:12px;">${pnlTxt}</b>
                <button class="view-mini" data-box-review="${r.id}">차트 복기↗</button>
              </div>
            </div>
            ${tradesHtml}
            ${notesHtml}
          </div>`;
      }).join('');

      logEl.querySelectorAll('[data-box-review]').forEach(btn => {
        btn.onclick = () => {
          const rid = Number(btn.dataset.boxReview);
          const entry = (sess.rounds || []).find(x => x.id === rid);
          if (entry) {
            closeModal('chBoxScoreModal');
            closeModal('challengeModal');
            openHistoryChartReview(entry);
          }
        };
      });
    }

    function renderBoxScoreSheet(sessions) {
      const selEl = document.getElementById('boxSessionSelect');
      const delBtn = document.getElementById('btnDeleteArchivedSet');
      const emptyEl = document.getElementById('boxEmptyMsg');
      const contentEl = document.getElementById('boxSheetContent');

      selEl.innerHTML = '';
      if (!sessions.length) {
        emptyEl.style.display = 'block';
        contentEl.style.display = 'none';
        delBtn.style.display = 'none';
        return;
      }
      emptyEl.style.display = 'none';
      contentEl.style.display = 'flex';

      sessions.forEach((s, idx) => {
        const ret = s.initialSeed > 0 ? ((s.finalBalance - s.initialSeed) / s.initialSeed) * 100 : 0;
        const prefix = s.isCurrent ? '[진행/현재]' : `[${sessions.length - idx}회차]`;
        const opt = document.createElement('option');
        opt.value = s.key;
        opt.textContent = `${prefix} ${s.label} (${s.completed}/${s.target}판 · ${ret >= 0 ? '+' : ''}${ret.toFixed(1)}% · ${s.startedAt || ''})`;
        selEl.appendChild(opt);
      });

      if (!sessions.some(s => s.key === selectedSessionKey)) {
        selectedSessionKey = sessions[0].key;
      }
      selEl.value = selectedSessionKey;

      const sess = sessions.find(s => s.key === selectedSessionKey) || sessions[0];
      delBtn.style.display = sess.isCurrent ? 'none' : 'inline-block';

      const a = analyzeSessionDeep(sess);
      const st = a.st;
      const payStr = st.payoffRatio === Infinity ? '∞' : st.payoffRatio.toFixed(2);
      const pfStr = st.profitFactor === Infinity ? '∞' : st.profitFactor.toFixed(2);

      document.getElementById('boxModalTitle').textContent = `📊 20판 경기 기록지 — ${sess.label}`;
      document.getElementById('boxCurveSub').textContent = `완료 ${sess.completed}/${sess.target}판 · 누적 ${fmtR(st.totalR)}`;

      // 8 Headline KPIs
      document.getElementById('boxKpiGrid').innerHTML = `
        <div class="box-kpi">
          <span>최종 수익률 · 손익</span>
          <b class="${a.retPct >= 0 ? 'pos-up' : 'pos-down'}">${a.retPct >= 0 ? '+' : ''}${a.retPct.toFixed(2)}%</b>
          <small>${a.netPnl >= 0 ? '+' : ''}${fmtShortWon(a.netPnl)} (${fmtShortWon(sess.initialSeed)}→${fmtShortWon(sess.finalBalance)})</small>
        </div>
        <div class="box-kpi">
          <span>판당 R 기댓값</span>
          <b class="${st.expectancyR >= 0 ? 'pos-up' : 'pos-down'}">${fmtR(st.expectancyR)}</b>
          <small>누적 ${fmtR(st.totalR)} · PF ${pfStr}</small>
        </div>
        <div class="box-kpi">
          <span>승률 (승 / 패)</span>
          <b>${st.winRatePct.toFixed(1)}%</b>
          <small>${st.wins}승 ${st.losses}패 · 패스 ${sess.passes}회</small>
        </div>
        <div class="box-kpi">
          <span>손익비 (수익R/손실R)</span>
          <b>${payStr}</b>
          <small>평균 +${st.avgWinR.toFixed(2)}R / -${st.avgLossRAbs.toFixed(2)}R</small>
        </div>
        <div class="box-kpi">
          <span>최대 낙폭(MDD) · 연패</span>
          <b class="pos-down">-${st.mddPct.toFixed(1)}% / ${st.maxLoseStreak}연패</b>
          <small>리스크 방어 지표</small>
        </div>
        <div class="box-kpi">
          <span>평균 보유봉 (승 vs 패)</span>
          <b>승 ${a.avgBarsWin.toFixed(1)}봉 / 패 ${a.avgBarsLose.toFixed(1)}봉</b>
          <small>평균 체결: 승 ${a.avgTradesWin.toFixed(1)} / 패 ${a.avgTradesLose.toFixed(1)}회</small>
        </div>
        <div class="box-kpi">
          <span>전반전 vs 후반전 기댓값</span>
          <b class="${a.secondHalfR >= a.firstHalfR ? 'pos-up' : 'pos-down'}">${fmtR(a.firstHalfR)} → ${fmtR(a.secondHalfR)}</b>
          <small>${a.chronoTraded.length >= 4 ? (a.secondHalfR >= a.firstHalfR ? '후반 집중력 유지/개선' : '후반 성적 저하 주의') : '표본 누적 중'}</small>
        </div>
        <div class="box-kpi">
          <span>메모 작성 · 재진입</span>
          <b>메모 ${a.notedCount}/${(sess.rounds || []).length}건</b>
          <small>분할·재진입 ${a.reentryCount}종목</small>
        </div>
      `;

      // Auto-Diagnostics: Loss Cause Breakdown + Worst/Best Trades
      const diagEl = document.getElementById('boxDiagGrid');
      const lossRowsHtml = a.lossCauses.length
        ? a.lossCauses.map(c => {
            const share = a.totalLossAbs > 0 ? (c.lossAbs / a.totalLossAbs) * 100 : 0;
            return `
              <div class="diag-bar-row">
                <div class="diag-bar-top">
                  <span>${escapeHtml(c.cause)} (${c.count}건)</span>
                  <b class="pos-down">-${fmtShortWon(c.lossAbs)} (${share.toFixed(0)}%)</b>
                </div>
                <div class="diag-bar-track"><div class="diag-bar-fill danger" style="width:${Math.max(4, Math.min(100, share))}%"></div></div>
              </div>`;
          }).join('')
        : '<div style="color:var(--muted); font-size:11px;">아직 손실 기록이 없습니다.</div>';

      const worstHtml = a.worstLosses.length
        ? a.worstLosses.map(r => `<div class="kv-row"><span>${escapeHtml(r.name)} (${escapeHtml(classifyLossCause(r))})</span><b class="pos-down">${fmtShortWon(r.pnl)} (${fmtR(getEntryR(r))})</b></div>`).join('')
        : '<div style="color:var(--muted); font-size:11px;">손실 종목 없음</div>';

      const bestHtml = a.bestWins.length
        ? a.bestWins.map(r => `<div class="kv-row"><span>${escapeHtml(r.name)} (${r.bars || 0}봉)</span><b class="pos-up">+${fmtShortWon(r.pnl)} (${fmtR(getEntryR(r))})</b></div>`).join('')
        : '<div style="color:var(--muted); font-size:11px;">수익 종목 없음</div>';

      diagEl.innerHTML = `
        <div class="box-diag-card">
          <div class="box-diag-title">🔍 손실 원인별 비중 (어디서 돈이 새는가?)</div>
          ${lossRowsHtml}
        </div>
        <div class="box-diag-card">
          <div class="box-diag-title">📌 최대 손실 Top 3 / 최대 수익 Top 3</div>
          <div style="font-size:10.5px; color:#60a5fa; font-weight:700;">▼ 가장 아팠던 손실</div>
          <div class="kv-list" style="font-size:11px;">${worstHtml}</div>
          <div style="font-size:10.5px; color:#f87171; font-weight:700; margin-top:3px;">▲ 가장 잘 잡은 수익</div>
          <div class="kv-list" style="font-size:11px;">${bestHtml}</div>
        </div>
      `;

      document.getElementById('btnBoxSortOrder').textContent = sortAsc ? '순서: 1→20' : '순서: 최신순';
      document.querySelectorAll('#boxRoundFilters .pct-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.bfilter === roundFilter);
      });
      renderRoundLog(sess);
      requestAnimationFrame(() => drawEquityCanvas(sess, a));
    }

    function renderTrendTab(sessions) {
      // Chronological order (oldest -> newest)
      const chrono = [...sessions].reverse().filter(s => s.completed > 0);
      const deltaEl = document.getElementById('boxTrendDelta');
      const tableEl = document.getElementById('boxTrendTable');
      document.getElementById('boxTrendSub').textContent = `총 ${chrono.length}개 회차 누적`;

      if (chrono.length === 0) {
        deltaEl.innerHTML = '아직 완료된 매매가 있는 20판 회차가 없습니다. 20판 챌린지를 진행하면 회차별 변화가 자동으로 비교됩니다.';
        tableEl.innerHTML = '';
        requestAnimationFrame(() => drawTrendCanvas([]));
        return;
      }

      if (chrono.length === 1) {
        const a1 = analyzeSessionDeep(chrono[0]);
        deltaEl.innerHTML = `현재 <b>1회차(${escapeHtml(chrono[0].label)})</b> 기록이 쌓였습니다. (수익률 <b>${a1.retPct >= 0 ? '+' : ''}${a1.retPct.toFixed(1)}%</b> · 기댓값 <b>${fmtR(a1.st.expectancyR)}</b> · 주요 손실원인: <b>${escapeHtml(a1.topLossCause)}</b>)<br/>2회차 이상 진행하면 직전 회차 대비 성적 개선/하락 추이가 자동 분석됩니다.`;
      } else {
        const prev = chrono[chrono.length - 2];
        const curr = chrono[chrono.length - 1];
        const ap = analyzeSessionDeep(prev);
        const ac = analyzeSessionDeep(curr);
        const dExp = ac.st.expectancyR - ap.st.expectancyR;
        const dWin = ac.st.winRatePct - ap.st.winRatePct;
        const dRet = ac.retPct - ap.retPct;
        const dMdd = ac.st.mddPct - ap.st.mddPct;
        const verdict = dExp > 0.02
          ? '<b style="color:#34d399;">▲ 상승 추세 (직전 회차 대비 기댓값 개선)</b>'
          : dExp < -0.02
            ? '<b style="color:#f87171;">▼ 하락 주의 (직전 회차 대비 기댓값 저하 — 손실 원인 점검 필요)</b>'
            : '<b style="color:#fde68a;">● 보합세 (직전 회차와 유사한 성과)</b>';

        deltaEl.innerHTML = `
          ${verdict}<br/>
          · 기댓값: <b>${fmtR(ap.st.expectancyR)} → ${fmtR(ac.st.expectancyR)}</b> (${dExp >= 0 ? '+' : ''}${dExp.toFixed(2)}R)
          &nbsp;|&nbsp; 수익률: <b>${ap.retPct >= 0 ? '+' : ''}${ap.retPct.toFixed(1)}% → ${ac.retPct >= 0 ? '+' : ''}${ac.retPct.toFixed(1)}%</b> (${dRet >= 0 ? '+' : ''}${dRet.toFixed(1)}%p)<br/>
          · 승률: <b>${ap.st.winRatePct.toFixed(1)}% → ${ac.st.winRatePct.toFixed(1)}%</b> (${dWin >= 0 ? '+' : ''}${dWin.toFixed(1)}%p)
          &nbsp;|&nbsp; MDD: <b>-${ap.st.mddPct.toFixed(1)}% → -${ac.st.mddPct.toFixed(1)}%</b> (${dMdd <= 0 ? '리스크 개선' : '낙폭 확대'})
        `;
      }

      const rowsHtml = [...chrono].reverse().map((s, revIdx) => {
        const setNo = chrono.length - revIdx;
        const a = analyzeSessionDeep(s);
        const st = a.st;
        const payStr = st.payoffRatio === Infinity ? '∞' : st.payoffRatio.toFixed(2);
        return `
          <tr class="${s.isCurrent ? 'active-set' : ''}" data-pick-set="${s.key}">
            <td><b>${setNo}회차</b>${s.isCurrent ? ' <span style="color:#34d399; font-size:10px;">(진행)</span>' : ''}</td>
            <td>${escapeHtml(s.label)}</td>
            <td>${s.startedAt || '-'}</td>
            <td>${s.completed}/${s.target}</td>
            <td class="${a.retPct >= 0 ? 'pos-up' : 'pos-down'}"><b>${a.retPct >= 0 ? '+' : ''}${a.retPct.toFixed(1)}%</b></td>
            <td class="${st.expectancyR >= 0 ? 'pos-up' : 'pos-down'}"><b>${fmtR(st.expectancyR)}</b></td>
            <td>${st.winRatePct.toFixed(0)}% (${st.wins}/${st.losses})</td>
            <td>${payStr}</td>
            <td class="pos-down">-${st.mddPct.toFixed(1)}%</td>
            <td>${escapeHtml(a.topLossCause)}</td>
          </tr>`;
      }).join('');

      tableEl.innerHTML = `
        <thead>
          <tr>
            <th>회차</th><th>전략 메모</th><th>시작일</th><th>진행</th>
            <th>수익률</th><th>기댓값</th><th>승률</th><th>손익비</th><th>MDD</th><th>최대 손실원인</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      `;

      tableEl.querySelectorAll('tbody tr[data-pick-set]').forEach(tr => {
        tr.onclick = () => {
          selectedSessionKey = tr.dataset.pickSet;
          switchBoxTab('sheet');
        };
      });

      requestAnimationFrame(() => drawTrendCanvas(chrono));
    }

    function buildBoxScoreMarkdown(sess) {
      const a = analyzeSessionDeep(sess);
      const st = a.st;
      const payStr = st.payoffRatio === Infinity ? '∞' : st.payoffRatio.toFixed(2);
      const pfStr = st.profitFactor === Infinity ? '∞' : st.profitFactor.toFixed(2);
      const lines = [];
      lines.push(`# 20판 검증 경기 기록지 — ${sess.label}`);
      lines.push('아래 20판 매매 기록과 제가 적은 판단·이유를 보고, 나의 강점·반복되는 손실 원인·다음 20판에서 반드시 고쳐야 할 핵심 과제 3가지를 코칭해 주세요.');
      lines.push('');
      lines.push('## 1. 종합 성적 (Box Score)');
      lines.push(`- **진행:** ${sess.completed}/${sess.target}판 (관망 패스 ${sess.passes}회) · 기간: ${sess.startedAt} ~ ${sess.endedAt}`);
      lines.push(`- **최종 수익률:** ${a.retPct >= 0 ? '+' : ''}${a.retPct.toFixed(2)}% (${fmtShortWon(sess.initialSeed)} → ${fmtShortWon(sess.finalBalance)}, 순손익 ${a.netPnl >= 0 ? '+' : ''}${fmtWon(a.netPnl)})`);
      lines.push(`- **R 기댓값 / 누적 R:** ${fmtR(st.expectancyR)} / ${fmtR(st.totalR)} (PF ${pfStr})`);
      lines.push(`- **승률 / 손익비:** ${st.winRatePct.toFixed(1)}% (${st.wins}승 ${st.losses}패) / 손익비 ${payStr} (평균 +${st.avgWinR.toFixed(2)}R vs -${st.avgLossRAbs.toFixed(2)}R)`);
      lines.push(`- **리스크 지표:** MDD -${st.mddPct.toFixed(1)}% / 최대 ${st.maxLoseStreak}연패 / 평균 보유봉 승 ${a.avgBarsWin.toFixed(1)}봉 vs 패 ${a.avgBarsLose.toFixed(1)}봉`);
      lines.push(`- **전반 vs 후반 기댓값:** ${fmtR(a.firstHalfR)} → ${fmtR(a.secondHalfR)}`);
      if (a.lossCauses.length) {
        lines.push(`- **손실 원인 분포:** ${a.lossCauses.map(c => `${c.cause} ${c.count}건(-${fmtShortWon(c.lossAbs)})`).join(' / ')}`);
      }
      lines.push('');
      lines.push('## 2. 종목별 상세 매매 내역 및 나의 생각');
      const chronoAll = [...(sess.rounds || [])].reverse();
      chronoAll.forEach((r, idx) => {
        const tag = r.result === 'win' ? '승' : r.result === 'lose' ? '패' : '패스';
        const pnlPart = r.result === 'pass' ? '관망' : `${r.pnl >= 0 ? '+' : ''}${fmtWon(r.pnl)} (${r.pct >= 0 ? '+' : ''}${r.pct}% / ${fmtR(getEntryR(r))})`;
        lines.push(`### ${idx + 1}. ${r.name} (${r.code}) [${tag}] · ${pnlPart}`);
        lines.push(`- 기간: ${r.period} (${r.bars || 0}봉) · 종료: ${r.reason}`);
        if (r.trades && r.trades.length) {
          let b = 0, s = 0;
          const tStr = r.trades.map(t => {
            const mt = t.type === 'BUY' ? `B${++b}` : `S${++s}`;
            const mp = t.memo ? `(${t.memo})` : '';
            const pp = t.type === 'SELL' ? ` [${t.pnl >= 0 ? '+' : ''}${fmtShortWon(t.pnl)}]` : '';
            return `${mt} ${fmtNum(t.price)}원×${fmtNum(t.qty)}주 ${t.reason}${mp}${pp}`;
          }).join(' → ');
          lines.push(`- 체결: ${tStr}`);
        }
        const n = r.notes || {};
        if ((n.target || '').trim()) lines.push(`- 선정 이유: ${n.target.trim()}`);
        if ((n.buy || '').trim()) lines.push(`- 매수 이유: ${n.buy.trim()}`);
        if ((n.sell || '').trim()) lines.push(`- 매도 이유: ${n.sell.trim()}`);
        if ((n.question || '').trim()) lines.push(`- 복기/질문: ${n.question.trim()}`);
      });
      return lines.join('\n');
    }

    function renderBoxScoreModal() {
      const sessions = getAllChallengeSessions();
      document.querySelectorAll('#boxMainTabs .box-tab').forEach(t => {
        t.classList.toggle('active', t.dataset.btab === activeTab);
      });
      document.getElementById('boxPaneSheet').classList.toggle('active', activeTab === 'sheet');
      document.getElementById('boxPaneTrend').classList.toggle('active', activeTab === 'trend');

      if (activeTab === 'sheet') renderBoxScoreSheet(sessions);
      else renderTrendTab(sessions);
    }

    function switchBoxTab(tab) {
      activeTab = tab;
      renderBoxScoreModal();
    }

    function openBoxScoreModal(initialTab = 'sheet') {
      activeTab = initialTab;
      const sessions = getAllChallengeSessions();
      if (sessions.length && !sessions.some(s => s.key === selectedSessionKey)) {
        selectedSessionKey = sessions[0].key;
      }
      closeModal('challengeModal');
      openModal('chBoxScoreModal');
      requestAnimationFrame(renderBoxScoreModal);
    }

    // Bind events
    document.getElementById('btnChBoxScore').onclick = () => openBoxScoreModal('sheet');
    document.getElementById('btnChOpenBoxScore').onclick = () => openBoxScoreModal('sheet');
    document.getElementById('btnChSetupBoxScore').onclick = () => openBoxScoreModal('trend');

    document.querySelectorAll('#boxMainTabs .box-tab').forEach(t => {
      t.onclick = () => switchBoxTab(t.dataset.btab);
    });
    document.getElementById('boxSessionSelect').onchange = e => {
      selectedSessionKey = e.target.value;
      renderBoxScoreModal();
    };
    document.getElementById('btnBoxSortOrder').onclick = () => {
      sortAsc = !sortAsc;
      renderBoxScoreModal();
    };
    document.querySelectorAll('#boxRoundFilters .pct-btn').forEach(b => {
      b.onclick = () => {
        roundFilter = b.dataset.bfilter;
        renderBoxScoreModal();
      };
    });
    document.getElementById('btnDeleteArchivedSet').onclick = () => {
      const sessions = getAllChallengeSessions();
      const sess = sessions.find(s => s.key === selectedSessionKey);
      if (!sess || sess.isCurrent) return;
      if (!confirm(`[${sess.label}] 회차 기록지를 삭제할까요? (전체 누적 전적은 유지됩니다.)`)) return;
      const { challengeArchive } = BCG.getState();
      BCG.setChallengeArchive((challengeArchive || []).filter(x => x.id !== sess.id));
      selectedSessionKey = 'current';
      renderBoxScoreModal();
      showToast('선택한 20판 회차 기록지를 삭제했습니다.');
    };
    document.getElementById('btnCopyBoxScore').onclick = async () => {
      const sessions = getAllChallengeSessions();
      const sess = sessions.find(s => s.key === selectedSessionKey) || sessions[0];
      if (!sess) { showToast('복사할 20판 기록이 없습니다.'); return; }
      const txt = buildBoxScoreMarkdown(sess);
      try {
        await navigator.clipboard.writeText(txt);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        try { document.execCommand('copy'); } catch {}
        ta.remove();
      }
      SFX.order();
      showToast('20판 경기 기록지 전체를 AI 분석용으로 복사했습니다!');
    };
  }

  // ---------- Boot All Add-on Tools & Start Core App ----------
  initBackupUI();
  initCalculatorUI();
  initAiReviewUI();
  initInlineMemoUI();
  initChallengeBoxScoreUI();
  initFullscreenUI();
  BCG.start();
})();
