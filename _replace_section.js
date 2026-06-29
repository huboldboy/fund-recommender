const fs = require('fs');
let code = fs.readFileSync('public/app.js', 'utf8');

const startMarker = '    // ============ 短线ETF轮动系统 ============';
const endMarker = '    // ============ 持仓配比优化 ============';

const startIdx = code.indexOf(startMarker);
const endIdx = code.indexOf(endMarker);

if (startIdx === -1 || endIdx === -1) {
  console.error('Could not find section markers');
  process.exit(1);
}

const replacement = `    // ============ 短线信号系统（基于自选基金） ============
    // 市场状态是闸门：空头市场时所有买入信号被否决
    // 扫描用户自选基金列表，为每只基金生成短线买卖信号
    async runShortTermScan() {
        const container = document.getElementById('shortTermResult');
        if (!container) return;
        container.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在判断市场状态并扫描自选基金...</p></div>';
        try {
            let marketRegime = { regime: 'unknown', score: 50, description: '无法获取基准数据', action: '谨慎操作' };
            try {
                const benchResult = await ApiService.getHistory('510300', 120);
                if (benchResult.data && benchResult.data.length >= 30) {
                    marketRegime = ShortTermTrader.detectMarketRegime(benchResult.data);
                }
            } catch (e) {}
            const watchlist = StorageService.getWatchlist();
            if (watchlist.length === 0) {
                container.innerHTML = '<div class="empty-state"><div class="icon">⚡</div><h3>自选列表为空</h3><p>请先在"基金推荐"或"5P排行榜"中添加自选基金</p></div>';
                return;
            }
            const signals = [];
            for (let i = 0; i < watchlist.length; i++) {
                const fund = watchlist[i];
                try {
                    const histRes = await ApiService.getHistory(fund.code, 60);
                    if (histRes.data && histRes.data.length >= 20) {
                        const result = ShortTermTrader.analyzeWatchlistFund(histRes.data, fund, marketRegime);
                        if (result) signals.push({ code: fund.code, name: fund.name, ...result });
                        else signals.push({ code: fund.code, name: fund.name, score: 0, signal: 'nodata', signalText: '数据不足' });
                    } else {
                        signals.push({ code: fund.code, name: fund.name, score: 0, signal: 'nodata', signalText: '历史不足' });
                    }
                } catch (e) {
                    signals.push({ code: fund.code, name: fund.name, score: 0, signal: 'error', signalText: '获取失败' });
                }
                if (i % 3 === 0 && i > 0) {
                    container.innerHTML = '<div class="loading"><div class="spinner"></div><p>扫描自选基金... ' + Math.round((i+1)/watchlist.length*100) + '%</p></div>';
                }
            }
            const tradePlan = ShortTermTrader.generateWatchlistPlan(signals, 100000);
            this.renderShortTermResult(container, marketRegime, signals, tradePlan);
        } catch (e) {
            container.innerHTML = '<div class="empty-state"><div class="icon">⚠</div><h3>扫描失败</h3><p>' + e.message + '</p></div>';
        }
    },

    renderShortTermResult(container, marketRegime, signals, tradePlan) {
        const regimeColors = { 'bull': 'var(--color-up)', 'bull-weak': 'var(--color-up)', 'recover': 'var(--accent-blue)', 'range': 'var(--hold-color)', 'pullback': 'var(--accent-gold)', 'bear': 'var(--color-down)', 'unknown': 'var(--text-muted)' };
        const regiNames = { 'bull': '多头市场', 'bull-weak': '偏多市场', 'recover': '弱反弹', 'range': '震荡市场', 'pullback': '回调阶段', 'bear': '空头市场', 'unknown': '无法判断' };
        const isBear = marketRegime.regime === 'bear';
        const rc = regimeColors[marketRegime.regime] || 'var(--text-muted)';
        const rn = regiNames[marketRegime.regime] || '未知';
        const sorted = [...signals].sort((a, b) => (b.score || 0) - (a.score || 0));

        const sigRows = sorted.map((sig, idx) => {
            const sigCls = { 'strong-buy': 'signal-strong-buy', 'buy': 'signal-buy', 'watch': 'signal-hold', 'avoid': 'signal-reduce', 'danger': 'signal-sell', 'forbidden': 'signal-sell', 'nodata': '', 'error': '' };
            const displaySignal = isBear && (sig.signal === 'buy' || sig.signal === 'strong-buy') ? 'forbidden' : sig.signal;
            const displayText = isBear && (sig.signal === 'buy' || sig.signal === 'strong-buy') ? '空头拒绝' : sig.signalText;
            const scoreClass = sig.score >= 60 ? 'score-high' : sig.score >= 40 ? 'score-mid' : 'score-low';
            const m = sig.metrics || {};
            return '<tr>' +
                '<td class="rank-pos"><span class="rank-num ' + (idx < 3 ? 'rank-num-top' : 'rank-num-normal') + '">' + (idx + 1) + '</span></td>' +
                '<td><div class="rank-fund-name">' + sig.name + '</div><div class="rank-fund-code">' + sig.code + '</div></td>' +
                '<td><span class="score-badge-sm ' + scoreClass + '" style="width:auto;padding:0 8px;">' + (sig.score || 0) + '</span></td>' +
                '<td><span class="signal-tag ' + (sigCls[displaySignal] || '') + '" style="font-size:12px;">' + displayText + '</span></td>' +
                '<td>' + (m.ret5 || '--') + '</td><td>' + (m.ret20 || '--') + '</td><td>' + (m.rsi || '--') + '</td><td>' + (m.macd || '--') + '</td>' +
                '<td style="max-width:180px;white-space:normal;font-size:12px;color:var(--text-secondary);">' + (sig.entryCondition || sig.action || '--') + '</td>' +
            '</tr>';
        }).join('');

        let planHtml = '';
        if (tradePlan && tradePlan.plan && tradePlan.plan.length > 0) {
            const planRows = tradePlan.plan.map((p, i) =>
                '<div style="background:var(--bg-card);border-radius:var(--radius-sm);padding:12px 16px;border:1px solid var(--accent-blue);margin-bottom:8px;">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' +
                '<div><span class="rank-num rank-num-top" style="width:24px;height:24px;font-size:12px;display:inline-flex;margin-right:8px;">' + (i+1) + '</span>' +
                '<strong style="font-size:15px;">' + p.name + '</strong><span style="font-size:12px;color:var(--text-muted);margin-left:8px;">' + p.code + '</span></div>' +
                '<div><span class="signal-tag signal-buy" style="margin-right:8px;">' + p.signalText + '</span>' +
                '<strong style="color:var(--color-up);font-size:16px;">' + p.allocPct + '%</strong>' +
                '<span style="font-size:12px;color:var(--text-muted);margin-left:6px;">¥' + (p.amount||0).toLocaleString() + '</span></div></div>' +
                '<div style="display:flex;gap:16px;font-size:12px;color:var(--text-muted);margin-top:6px;padding-left:36px;flex-wrap:wrap;">' +
                    '<span style="color:var(--color-down);">止损: ' + (p.stopLoss || '-5%') + '</span>' +
                    '<span style="color:var(--color-up);">止盈: ' + (p.takeProfit || '+12%') + '</span>' +
                    '<span>' + (p.entryCondition || '') + '</span>' +
                '</div>' +
                (p.reasons && p.reasons.length > 0 ? '<div style="font-size:12px;color:var(--text-secondary);margin-top:4px;padding-left:36px;">✅ ' + p.reasons.join('; ') + '</div>' : '') +
                '</div>'
            ).join('');
            const isForbidden = tradePlan.riskWarning && tradePlan.riskWarning.indexOf('空头') > -1;
            planHtml = '<div class="advice-card" style="margin-bottom:20px;border-color:' + (isForbidden ? 'var(--color-down)' : 'var(--accent-blue)') + ';">' +
                '<div class="advice-header"><div><span class="advice-title">' + (isForbidden ? '⚠ 空头警告' : '📋 交易计划') + '</span>' +
                '<span style="font-size:12px;color:var(--text-muted);margin-left:12px;">基于自选基金 | 周频调仓</span></div></div>' +
                '<div style="padding:0 0 16px 0;">' + planRows + '</div>' +
                '<div class="advice-grid" style="margin-bottom:0;">' +
                '<div class="advice-grid-item"><div class="ag-label">总仓位</div><div class="ag-value" style="color:var(--color-up);">' + (100-(tradePlan.cashPct||50)) + '%</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">现金比例</div><div class="ag-value">' + (tradePlan.cashPct||50) + '%</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">硬止损</div><div class="ag-value down">' + (tradePlan.stopLoss?.hardStop||'-5%') + '</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">止盈</div><div class="ag-value up">' + (tradePlan.stopLoss?.takeProfit||'+12%') + '</div></div></div>' +
                '<div class="advice-risk-note">' + (tradePlan.riskWarning||'短线交易有风险') + '</div></div>';
        } else if (tradePlan && tradePlan.message) {
            planHtml = '<div class="advice-card" style="margin-bottom:20px;border-color:var(--accent-gold);">' +
                '<div class="advice-header"><span class="advice-title">📌 ' + (isBear ? '空头市场，建议空仓' : '暂无信号') + '</span></div>' +
                '<div style="font-size:14px;color:var(--text-secondary);padding:8px 0;line-height:1.8;">' +
                tradePlan.message + '<br>' + (tradePlan.holdingAdvice || '') +
                '</div></div>';
        }

        const rulesBearNote = isBear ? '<div class="advice-risk-note" style="margin-bottom:16px;font-size:14px;padding:16px;background:rgba(231,76,60,0.15);">🚨 <strong>当前为空头市场</strong>，上述所有信号均被拒绝。建议空仓观望，等待大盘站上20日线再考虑交易。</div>' : '';

        container.innerHTML =
            '<div class="advice-card" style="margin-bottom:16px;border-color:' + rc + ';">' +
                '<div class="advice-header"><div><span class="advice-title">📈 市场状态诊断</span>' +
                '<span style="font-size:12px;color:var(--text-muted);margin-left:12px;">这是短线的"闸门"——空头市场时所有买入信号无效</span></div></div>' +
                '<div class="advice-signal-row">' +
                    '<div class="advice-signal-box" style="border-color:' + rc + ';"><div class="advice-signal-label">市场状态</div><div class="advice-signal-value" style="color:' + rc + ';font-size:18px;">' + rn + '</div></div>' +
                    '<div class="advice-signal-box"><div class="advice-signal-label">市场评分</div><div class="advice-signal-value" style="color:' + rc + ';">' + marketRegime.score + '/100</div></div>' +
                    '<div class="advice-signal-box" style="grid-column:span 2;"><div class="advice-signal-label">操作建议</div><div class="advice-signal-value" style="font-size:16px;color:' + rc + ';">' + marketRegime.action + '</div></div>' +
                '</div>' +
                '<div style="font-size:13px;color:var(--text-secondary);padding:8px 0;">' + marketRegime.description + ' | 波动率: ' + (marketRegime.annVol||'--') + ' | 20日线: ' + marketRegime.ma20 + ' | 60日线: ' + marketRegime.ma60 + '</div>' +
            '</div>' +
            rulesBearNote +
            planHtml +
            '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;margin-bottom:20px;">' +
                '<div style="background:var(--bg-card);border-radius:var(--radius-sm);padding:12px 16px;border-left:3px solid var(--color-down);"><div style="font-size:11px;color:var(--text-muted);">硬止损</div><div style="font-size:18px;font-weight:700;color:var(--color-down);">-5%</div><div style="font-size:11px;color:var(--text-muted);">买入价下跌5%立即卖出</div></div>' +
                '<div style="background:var(--bg-card);border-radius:var(--radius-sm);padding:12px 16px;border-left:3px solid var(--color-up);"><div style="font-size:11px;color:var(--text-muted);">止盈目标</div><div style="font-size:18px;font-weight:700;color:var(--color-up);">+12%</div><div style="font-size:11px;color:var(--text-muted);">达到12%收益分批止盈</div></div>' +
                '<div style="background:var(--bg-card);border-radius:var(--radius-sm);padding:12px 16px;border-left:3px solid var(--accent-gold);"><div style="font-size:11px;color:var(--text-muted);">移动止损</div><div style="font-size:18px;font-weight:700;color:var(--accent-gold);">-8%</div><div style="font-size:11px;color:var(--text-muted);">从最高点回撤8%止盈</div></div>' +
                '<div style="background:var(--bg-card);border-radius:var(--radius-sm);padding:12px 16px;border-left:3px solid var(--accent-blue);"><div style="font-size:11px;color:var(--text-muted);">总账户风控</div><div style="font-size:18px;font-weight:700;color:var(--accent-blue);">-15%</div><div style="font-size:11px;color:var(--text-muted);">总回撤达15%停止交易</div></div>' +
            '</div>' +
            '<div style="margin-bottom:8px;display:flex;justify-content:space-between;">' +
                '<span style="font-size:14px;font-weight:600;color:var(--text-primary);">🔍 自选基金信号详情</span>' +
                '<span style="font-size:12px;color:var(--text-muted);">按综合评分降序，仅供参考，不构成投资建议</span>' +
            '</div>' +
            '<div style="overflow-x:auto;margin-bottom:16px;"><table class="ranking-table"><thead><tr>' +
                '<th>#</th><th style="min-width:140px">基金名称</th><th>评分</th><th>信号</th><th>近5日</th><th>近20日</th><th>RSI</th><th>MACD</th><th style="min-width:140px">操作建议</th>' +
            '</tr></thead><tbody>' + sigRows + '</tbody></table></div>' +
            '<div class="advice-risk-note" style="margin-top:16px;">' +
            '<strong>短线交易风险提示</strong>：本系统依据趋势+动量+均线系统生成信号，仅供参考。<br>' +
            '1. 硬止损-5%，到位必执行，不可扛单<br>' +
            '2. 单次亏损控制在总资金的2%以内<br>' +
            '3. 市场处于空头趋势时空仓观望<br>' +
            '4. 本信号建议每周更新一次，盘中不追涨<br>' +
            '5. 新手建议用模拟盘验证策略3个月后再用实盘' +
            '</div>';
    },

    // ============ 持仓配比优化 ============`;

code = code.slice(0, startIdx) + replacement + code.slice(endIdx);
fs.writeFileSync('public/app.js', code, 'utf8');
console.log('Replacement complete. File size:', code.length, 'bytes');
