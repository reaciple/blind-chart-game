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
  function syncRoundNotesToHistory() {
    const { round, allHistory, account, challenge } = BCG.getState();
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
    }
    saveAll();
  }

  function drawDailyChartPanelOnCtx(c2d, x0, y0, W, H, opts) {
    const { stockData, round, indexMaps, uiPrefs } = BCG.getState();
    const daily = stockData.candles.slice(0, round.currentIdx + 1);
    const total = daily.length;
    const endIdx = total - 1;
    let startIdx = Math.max(0, total - opts.barsCount);

    if (opts.ensureTrades && round.trades.length > 0) {
      const firstTradeIdx = Math.min(...round.trades.map(t => t.idx));
      if (firstTradeIdx < startIdx && (endIdx - firstTradeIdx) <= 150) {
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
    c2d.fillStyle = '#f8fafc';
    c2d.font = 'bold 16px sans-serif';
    c2d.textAlign = 'left';
    c2d.fillText(`[${opts.title} · ${sliceLen}일봉] ${titleStock}  |  ${rangeStr}  |  ${uiPrefs.logScale ? 'LOG' : 'LINEAR'}`, x0 + 14, y0 + 25);

    let lx = x0 + W - 310;
    c2d.font = 'bold 12px sans-serif';
    for (const cfg of MA_CONFIG) {
      if (!cfg.on) continue;
      c2d.fillStyle = cfg.color;
      c2d.fillText(`MA${cfg.p}`, lx, y0 + 24);
      lx += 54;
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

    const xOf = (idx) => plotX + ((idx - startIdx + 0.5) / (sliceLen + 1)) * plotW;
    const yOf = (price) => padTop + (1 - (toScale(price) - sMin) / (sMax - sMin)) * mainH;
    const stepX = plotW / (sliceLen + 1);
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

    // StopPrice Line if set
    if (round.stopPrice > 0) {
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

    // High-Visibility BUY / SELL Callout Badges
    let buyNo = 0, sellNo = 0;
    const placedLabels = [];
    round.trades.forEach(tr => {
      const isBuy = tr.type === 'BUY';
      if (isBuy) buyNo += 1; else sellNo += 1;
      if (tr.idx < startIdx || tr.idx > endIdx) return;

      const x = xOf(tr.idx);
      const b = daily[tr.idx];
      const anchorY = isBuy ? yOf(b[3]) : yOf(b[2]);
      const tag = isBuy ? `BUY${buyNo} ${fmtNum(tr.price)}` : `SELL${sellNo} ${fmtNum(tr.price)}`;
      const bgCol = isBuy ? '#dc2626' : '#2563eb';
      const borderCol = isBuy ? '#fde047' : '#7dd3fc';

      let labelY = isBuy ? Math.min(padTop + mainH - 14, anchorY + 26) : Math.max(padTop + 16, anchorY - 26);
      for (const prev of placedLabels) {
        if (Math.abs(prev.x - x) < 90 && Math.abs(prev.y - labelY) < 22) {
          labelY += isBuy ? 22 : -22;
        }
      }
      labelY = Math.max(padTop + 14, Math.min(padTop + mainH - 14, labelY));
      placedLabels.push({ x, y: labelY });

      const fillY = Math.max(padTop + 2, Math.min(padTop + mainH - 2, yOf(tr.price)));
      c2d.strokeStyle = borderCol;
      c2d.lineWidth = 1.6;
      c2d.beginPath(); c2d.moveTo(x, fillY); c2d.lineTo(x, labelY); c2d.stroke();

      c2d.fillStyle = borderCol;
      c2d.beginPath(); c2d.arc(x, fillY, 4.5, 0, Math.PI * 2); c2d.fill();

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

  function buildAiExportCanvas(mode = 'combined') {
    const longBars = Number(document.getElementById('aiLongBars').value) || 260;
    const shortBars = Number(document.getElementById('aiShortBars').value) || 75;
    const W = 1400, panelH = 680, gap = 16;

    const c = document.createElement('canvas');
    if (mode === 'combined') {
      c.width = W;
      c.height = panelH * 2 + gap;
      const g = c.getContext('2d');
      g.fillStyle = '#020617';
      g.fillRect(0, 0, c.width, c.height);
      drawDailyChartPanelOnCtx(g, 0, 0, W, panelH, { title: '장기 일봉차트', barsCount: longBars, ensureTrades: false });
      drawDailyChartPanelOnCtx(g, 0, panelH + gap, W, panelH, { title: '단기 일봉차트 (매매 타점 확대)', barsCount: shortBars, ensureTrades: true });
    } else if (mode === 'long') {
      c.width = W; c.height = panelH;
      drawDailyChartPanelOnCtx(c.getContext('2d'), 0, 0, W, panelH, { title: '장기 일봉차트', barsCount: longBars, ensureTrades: false });
    } else {
      c.width = W; c.height = panelH;
      drawDailyChartPanelOnCtx(c.getContext('2d'), 0, 0, W, panelH, { title: '단기 일봉차트 (매매 타점 확대)', barsCount: shortBars, ensureTrades: true });
    }
    return c;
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

    const lines = [];
    lines.push('아래는 제가 블라인드 차트 훈련기에서 진행한 가상 매매 내역과 기록입니다.');
    lines.push('함께 첨부한 **장기 일봉차트**와 **단기 일봉차트**(BUY/SELL 마커 표시)를 참고하여, 종목 선정·진입 타점·청산/손절 기준의 장단점과 개선점을 솔직하게 피드백해 주세요.');
    lines.push('');
    lines.push('## 1. 종목 및 매매 요약');
    lines.push(`- **종목:** ${stockLabel}`);
    lines.push(`- **진행 상태:** ${isBlind ? '진행 중(블라인드)' : (round.status === 'win' ? '승리' : round.status === 'lose' ? '패배' : '관망·공개')} (${round.endReason || '매매 진행 중'})`);
    lines.push(`- **구간:** ${periodLabel}`);
    lines.push(`- **실현 손익:** ${round.realizedPnl >= 0 ? '+' : ''}${fmtWon(round.realizedPnl)} (${Number(pnlPct) >= 0 ? '+' : ''}${pnlPct}% / ${Number(rMult) >= 0 ? '+' : ''}${rMult}R)`);
    lines.push(`- **손절 설정:** 평단 손실률 -${settings.maxLossPct}% / 지정 주가손절 ${round.stopPrice > 0 ? fmtWon(round.stopPrice) : '미설정'} / 매도비용 ${settings.feePct}%`);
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
    lines.push('## 3. 체결 내역 (차트 BUY/SELL 마커 대응)');
    if (!round.trades.length) {
      lines.push('- 체결된 매매 없음 (진입 전 또는 관망)');
    } else {
      lines.push('| 마커 | 시점 | 구분 | 체결가 | 수량 | 사유/메모 | 실현손익 |');
      lines.push('| :--- | :--- | :--- | ---: | ---: | :--- | ---: |');
      let bNo = 0, sNo = 0;
      round.trades.forEach(t => {
        const tag = t.type === 'BUY' ? `BUY${++bNo}` : `SELL${++sNo}`;
        const dt = isBlind ? `D+${t.relDay}` : (t.date || daily[t.idx]?.[0] || '');
        const memoStr = t.memo ? `${t.reason} / ${t.memo}` : t.reason;
        const pnlCell = t.type === 'SELL' ? `${t.pnl >= 0 ? '+' : ''}${fmtWon(t.pnl)}` : '-';
        lines.push(`| ${tag} | ${dt} | ${t.type === 'BUY' ? '매수' : '매도'} | ${fmtNum(t.price)} | ${fmtNum(t.qty)} | ${memoStr} | ${pnlCell} |`);
      });
    }

    const maAll = computeSeriesMAs(daily.slice(0, round.currentIdx + 1));
    const keySet = new Set();
    round.trades.forEach(t => {
      for (let d = -2; d <= 2; d++) {
        const k = t.idx + d;
        if (k >= 0 && k <= round.currentIdx) keySet.add(k);
      }
    });
    for (let k = Math.max(0, round.currentIdx - 7); k <= round.currentIdx; k++) keySet.add(k);
    const keyIndices = [...keySet].sort((a, b) => a - b).slice(-24);

    lines.push('');
    lines.push('## 4. 주요 구간 일봉 수치 데이터 (AI 정밀 판독용)');
    lines.push('| 시점 | 시가 | 고가 | 저가 | 종가 | 거래대금 | MA5 | MA20 | MA60 | MA120 |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    keyIndices.forEach(i => {
      const b = daily[i];
      const dt = isBlind ? `D${i - round.startIdx >= 0 ? '+' + (i - round.startIdx) : (i - round.startIdx)}` : b[0];
      const m5 = maAll[5][i] ? fmtNum(maAll[5][i]) : '-';
      const m20 = maAll[20][i] ? fmtNum(maAll[20][i]) : '-';
      const m60 = maAll[60][i] ? fmtNum(maAll[60][i]) : '-';
      const m120 = maAll[120][i] ? fmtNum(maAll[120][i]) : '-';
      lines.push(`| ${dt} | ${fmtNum(b[1])} | ${fmtNum(b[2])} | ${fmtNum(b[3])} | ${fmtNum(b[4])} | ${fmtTV(b[6])} | ${m5} | ${m20} | ${m60} | ${m120} |`);
    });

    return lines.join('\n');
  }

  function initAiReviewUI() {
    function renderPreview() {
      const { stockData, round } = BCG.getState();
      if (!stockData || !round) return;
      const off = buildAiExportCanvas('combined');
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
      openModal('aiReviewModal');
      requestAnimationFrame(renderPreview);
    }

    const bindNote = (id, field) => {
      document.getElementById(id).addEventListener('input', e => {
        const { round } = BCG.getState();
        if (!round) return;
        if (!round.notes) round.notes = { target: '', buy: '', sell: '', question: '' };
        round.notes[field] = e.target.value;
        syncRoundNotesToHistory();
      });
    };
    bindNote('aiNoteTarget', 'target');
    bindNote('aiNoteBuy', 'buy');
    bindNote('aiNoteSell', 'sell');
    bindNote('aiNoteQuestion', 'question');

    document.getElementById('aiLongBars').onchange = renderPreview;
    document.getElementById('aiShortBars').onchange = renderPreview;
    document.getElementById('btnRefreshAiPreview').onclick = renderPreview;
    document.getElementById('btnAiNote').onclick = openAiReviewModal;
    document.getElementById('btnOpenAiFromRes').onclick = () => {
      closeModal('resultModal');
      openAiReviewModal();
    };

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
      const c = buildAiExportCanvas(mode);
      const isBlind = !round.isHistoryReview && round.status === 'playing';
      const baseName = isBlind ? `BLIND_R${round.roundNo}` : `${round.name}_${round.code}`;
      const suffix = mode === 'combined' ? '장단기통합' : mode === 'long' ? '장기일봉' : '단기일봉';
      const a = document.createElement('a');
      a.download = `${baseName}_${suffix}.png`;
      a.href = c.toDataURL('image/png');
      document.body.appendChild(a);
      a.click();
      a.remove();
      SFX.order();
      showToast(`${suffix} 차트 PNG가 저장되었습니다.`);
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
      const c = buildAiExportCanvas('combined');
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

  // ---------- Boot All Add-on Tools & Start Core App ----------
  initBackupUI();
  initCalculatorUI();
  initAiReviewUI();
  initFullscreenUI();
  BCG.start();
})();
