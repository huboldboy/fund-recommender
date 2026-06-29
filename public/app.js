// =============================================
// 每日基金推荐系统 - Core Application
// =============================================

// ============ API Service ============
const ApiService = {
    baseURL: '',
    async get(endpoint) {
        try {
            const resp = await fetch(this.baseURL + endpoint, { signal: AbortSignal.timeout(15000) });
            const data = await resp.json();
            if (data.success === false) throw new Error(data.message || '请求失败');
            return data;
        } catch (e) {
            if (e.name === 'TimeoutError') throw new Error('请求超时，请检查网络连接');
            throw e;
        }
    },
    async post(endpoint, body) {
        try {
            const resp = await fetch(this.baseURL + endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(20000)
            });
            const data = await resp.json();
            if (data.success === false) throw new Error(data.message || '请求失败');
            return data;
        } catch (e) {
            if (e.name === 'TimeoutError') throw new Error('请求超时');
            throw e;
        }
    },
    // 获取基金排名
    async getRankings(type = 'all', page = 1, sort = 'zzf', size = 50) {
        return this.get(`/api/rank?type=${type}&page=${page}&sort=${sort}&size=${size}`);
    },
    // 获取基金实时估值
    async getRealtimeNav(code) {
        return this.get(`/api/realtime-nav/${code}`);
    },
    // 批量获取实时估值
    async batchNav(codes) {
        return this.post('/api/batch-nav', { codes });
    },
    // 获取历史净值
    async getHistory(code, days = 30) {
        return this.get(`/api/history-nav/${code}?days=${days}`);
    },
    // 搜索基金
    async search(keyword) {
        return this.get(`/api/search?keyword=${encodeURIComponent(keyword)}`);
    },
    // 获取基金详细信息 (5P分析用)
    async getFundDetail(code) {
        return this.get(`/api/fund-detail/${code}`);
    },
    // 测试连接
    async testConnection() {
        try {
            await this.getRankings('all', 1, 'zzf');
            return true;
        } catch { return false; }
    }
};

// ============ Storage Service ============
const StorageService = {
    WATCHLIST_KEY: 'fund_watchlist',
    SETTINGS_KEY: 'fund_settings',
    HISTORY_KEY: 'fund_nav_history',

    getWatchlist() {
        try { return JSON.parse(localStorage.getItem(this.WATCHLIST_KEY)) || []; }
        catch { return []; }
    },
    saveWatchlist(list) {
        localStorage.setItem(this.WATCHLIST_KEY, JSON.stringify(list));
    },
    addToWatchlist(fund) {
        const list = this.getWatchlist();
        if (list.find(f => f.code === fund.code)) return false;
        list.unshift({ code: fund.code, name: fund.name, fundType: fund.fundType || '', addedAt: Date.now() });
        this.saveWatchlist(list);
        return true;
    },
    removeFromWatchlist(code) {
        const list = this.getWatchlist().filter(f => f.code !== code);
        this.saveWatchlist(list);
    },
    isInWatchlist(code) {
        return this.getWatchlist().some(f => f.code === code);
    },
    getSettings() {
        try { return JSON.parse(localStorage.getItem(this.SETTINGS_KEY)) || {}; }
        catch { return {}; }
    },
    saveSettings(settings) {
        localStorage.setItem(this.SETTINGS_KEY, JSON.stringify(settings));
    }
};

// ============ Analysis Engine ============
const AnalysisEngine = {
    // 基础指标计算
    calcMA(prices, period) {
        if (prices.length < period) return prices[prices.length - 1];
        return prices.slice(-period).reduce((a, b) => a + b, 0) / period;
    },

    calcEMA(prices, period) {
        if (prices.length < 2) return prices[0] || 0;
        const k = 2 / (period + 1);
        let ema = prices[0];
        for (let i = 1; i < prices.length; i++) {
            ema = prices[i] * k + ema * (1 - k);
        }
        return ema;
    },

    calcVolatility(changes) {
        const valid = changes.filter(c => !isNaN(c) && isFinite(c));
        if (valid.length < 5) return 0;
        const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
        const variance = valid.reduce((sum, v) => sum + (v - mean) ** 2, 0) / valid.length;
        return Math.sqrt(variance);
    },

    // 计算最大回撤
    calcMaxDrawdown(prices) {
        if (!prices || prices.length < 5) return 0;
        let peak = prices[0], maxDD = 0;
        for (const p of prices) {
            if (p > peak) peak = p;
            const dd = (peak - p) / peak;
            if (dd > maxDD) maxDD = dd;
        }
        return maxDD;
    },

    // 计算年化收益率
    calcAnnualizedReturn(prices, days) {
        if (!prices || prices.length < 2) return 0;
        const first = prices[0], last = prices[prices.length - 1];
        if (first <= 0) return 0;
        const totalReturn = last / first - 1;
        return Math.pow(1 + totalReturn, 365 / days) - 1;
    },

    // 计算回撤恢复天数 (从最大回撤低点恢复到前高的交易日数)
    calcDrawdownRecovery(prices) {
        if (!prices || prices.length < 10) return null;
        let peak = prices[0], peakIdx = 0;
        let trough = prices[0], troughIdx = 0;
        let maxDD = 0;
        for (let i = 1; i < prices.length; i++) {
            if (prices[i] > peak) { peak = prices[i]; peakIdx = i; }
            const dd = (peak - prices[i]) / peak;
            if (dd > maxDD) { maxDD = dd; trough = prices[i]; troughIdx = i; }
        }
        // 寻找恢复点
        if (maxDD < 0.02) return 0;
        let recoveryDays = null;
        for (let i = troughIdx; i < prices.length; i++) {
            if (prices[i] >= peak) { recoveryDays = i - troughIdx; break; }
        }
        return recoveryDays; // null = 尚未恢复
    },

    // 寻找长期支撑位和压力位（用于评估估值区间，非交易信号）
    findSupportResistance(prices) {
        if (prices.length < 20) return { support: null, resistance: null };
        // 使用较长周期（60日）的支撑压力区间
        const lookback = Math.min(60, prices.length);
        const recent = prices.slice(-lookback);
        const min = Math.min(...recent);
        const max = Math.max(...recent);
        const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
        return {
            support: min,
            resistance: max,
            center: avg,
            range: ((max - min) / avg * 100) // 波动区间百分比
        };
    },

    // 分析中期趋势（20/60日线关系）
    analyzeTrendStrength(prices) {
        if (prices.length < 20) return { strength: 0, direction: 'neutral', description: '数据不足' };
        const segment = Math.min(60, prices.length);
        const recent = prices.slice(-segment);

        // 计算均线关系
        const ma20 = this.calcMA(prices, Math.min(20, prices.length));
        const ma60 = prices.length >= 60 ? this.calcMA(prices, 60) : ma20;
        const currentPrice = prices[prices.length - 1];

        // 均线斜率
        const slope20 = prices.length >= 25
            ? (this.calcMA(prices.slice(-20), 5) - this.calcMA(prices.slice(-25, -5), 5)) / 5 * 100
            : 0;

        // 价格与均线关系
        const aboveMA20 = currentPrice > ma20;
        const aboveMA60 = currentPrice > ma60;
        const ma20above60 = ma20 > ma60;

        // 方向判断
        let direction = 'neutral';
        let strength = 0;

        if (aboveMA20 && aboveMA60 && ma20above60) {
            direction = 'up';
            strength = 60 + Math.min(40, Math.abs(slope20) * 500);
        } else if (!aboveMA20 && !aboveMA60 && !ma20above60) {
            direction = 'down';
            strength = 60 + Math.min(40, Math.abs(slope20) * 500);
        } else if (aboveMA20 && !aboveMA60) {
            direction = 'neutral';
            strength = 40;
        } else if (!aboveMA20 && aboveMA60) {
            direction = 'neutral';
            strength = 35;
        } else {
            strength = 30;
        }

        // 涨跌天数比（补充参考）
        let upDays = 0, downDays = 0;
        for (let i = 1; i < recent.length; i++) {
            if (recent[i] > recent[i - 1]) upDays++;
            else if (recent[i] < recent[i - 1]) downDays++;
        }

        const dirText = direction === 'up' ? '震荡上行' : direction === 'down' ? '震荡下行' : '区间震荡';
        const descText = `价格${aboveMA20?'在20日线上方':'在20日线下方'}，${ma20above60?'短期均线在长期均线上方':'短期均线在长期均线下方'}，趋势${dirText}`;

        return { strength: Math.round(strength), direction, upDays, downDays, description: descText };
    },

    // ========== 基金健康度分析（替代原技术分析）==========
    analyzeFund(historyData) {
        if (!historyData || historyData.length < 20) {
            return { rating: 'insufficient', ratingText: '数据不足', summary: '至少需要20个交易日数据才能评估', details: {} };
        }

        const prices = historyData.map(d => d.unitNav);
        const changes = historyData.map(d => d.dailyChange);
        const currentPrice = prices[prices.length - 1];
        const dataDays = historyData.length;

        // === 长期均线系统 ===
        const ma20 = this.calcMA(prices, Math.min(20, prices.length));
        const ma60 = prices.length >= 60 ? this.calcMA(prices, 60) : null;
        const ma120 = prices.length >= 120 ? this.calcMA(prices, 120) : null;

        // === 风险指标 ===
        const volatility = this.calcVolatility(changes);
        const annVol = volatility * Math.sqrt(252); // 年化波动率
        const maxDrawdown = this.calcMaxDrawdown(prices);
        const annReturn = this.calcAnnualizedReturn(prices, dataDays);
        const recoveryDays = this.calcDrawdownRecovery(prices);

        // === 趋势评估 ===
        const trend = this.analyzeTrendStrength(prices);
        const sr = this.findSupportResistance(prices);

        const aboveMA20 = currentPrice > ma20;
        const aboveMA60 = ma60 ? currentPrice > ma60 : true;

        // === 夏普比率（简化版） ===
        const rf = 0.03; // 无风险利率3%
        const sharpe = annVol > 0 ? (annReturn - rf) / annVol : 0;

        // === 卡玛比率 ===
        const calmar = maxDrawdown > 0 ? annReturn / maxDrawdown : 0;

        // ========== 基金健康评分 (0-100) ==========
        let score = 50;
        let reasons = [];

        // 1. 长期趋势健康 (权重30)
        if (trend.direction === 'up' && trend.strength >= 60) {
            score += 20; reasons.push('长期趋势向上，均线系统多头排列');
        } else if (trend.direction === 'up') {
            score += 12; reasons.push('中期趋势偏多，价格在均线上方运行');
        } else if (trend.direction === 'down' && trend.strength >= 60) {
            score -= 20; reasons.push('长期趋势向下，均线系统空头排列');
        } else if (trend.direction === 'down') {
            score -= 12; reasons.push('中期趋势偏弱，价格在均线下方运行');
        } else {
            score += 2; reasons.push('趋势呈震荡格局');
        }

        // 长期均线关系
        if (ma60 && aboveMA20 && aboveMA60 && currentPrice > ma20 && currentPrice > ma60) {
            score += 10; reasons.push('价格在20/60日均线上方，中长期趋势健康');
        } else if (ma60 && !aboveMA20 && !aboveMA60) {
            score -= 10; reasons.push('价格跌破20/60日均线，中期走势承压');
        }

        // 2. 风险水平评估 (权重25)
        if (annVol < 0.15) {
            score += 15; reasons.push(`年化波动率${(annVol*100).toFixed(1)}%，波动较低，持有体验好`);
        } else if (annVol < 0.22) {
            score += 8; reasons.push(`年化波动率${(annVol*100).toFixed(1)}%，波动适中`);
        } else if (annVol < 0.30) {
            score += 0; reasons.push(`年化波动率${(annVol*100).toFixed(1)}%，波动偏高，注意仓位`);
        } else {
            score -= 10; reasons.push(`年化波动率${(annVol*100).toFixed(1)}%，波动较大，需评估自身承受能力`);
        }

        // 3. 最大回撤评估 (权重20)
        if (maxDrawdown < 0.10) {
            score += 15; reasons.push(`最大回撤${(maxDrawdown*100).toFixed(1)}%，回撤控制优秀`);
        } else if (maxDrawdown < 0.18) {
            score += 8; reasons.push(`最大回撤${(maxDrawdown*100).toFixed(1)}%，回撤在合理范围`);
        } else if (maxDrawdown < 0.28) {
            score -= 5; reasons.push(`最大回撤${(maxDrawdown*100).toFixed(1)}%，回撤幅度较大`);
        } else {
            score -= 15; reasons.push(`最大回撤${(maxDrawdown*100).toFixed(1)}%，回撤较大，需高度关注`);
        }

        // 4. 收益风险性价比 (权重15)
        if (sharpe > 1.0) {
            score += 15; reasons.push(`夏普比率${sharpe.toFixed(2)}，风险调整收益良好`);
        } else if (sharpe > 0.5) {
            score += 8; reasons.push(`夏普比率${sharpe.toFixed(2)}，风险调整收益中等`);
        } else if (sharpe > 0) {
            score += 0;
        } else {
            score -= 10; reasons.push(`夏普比率${sharpe.toFixed(2)}，风险调整后收益为负`);
        }

        // 5. 回撤恢复能力 (权重10)
        if (recoveryDays !== null && recoveryDays < 30) {
            score += 8; reasons.push(`回撤恢复${recoveryDays}个交易日，恢复能力较强`);
        } else if (recoveryDays !== null && recoveryDays < 90) {
            score += 4; reasons.push(`回撤恢复${recoveryDays}个交易日，恢复能力中等`);
        } else if (recoveryDays !== null && recoveryDays >= 90) {
            score -= 5; reasons.push(`回撤恢复需${recoveryDays}个交易日以上，恢复偏慢`);
        } else if (recoveryDays === null && maxDrawdown > 0.15) {
            score -= 5; reasons.push('回撤尚未恢复，需关注后续走势');
        }

        // === 评级 ===
        let rating, ratingText, strategy, holdHorizon;
        if (score >= 75) {
            rating = 'excellent'; ratingText = '★ 优质基金';
            strategy = '适合作为核心持仓长期持有，建议按月定投';
            holdHorizon = '长期持有（3年以上）';
        } else if (score >= 63) {
            rating = 'good'; ratingText = '良好基金';
            strategy = '可作为配置选择，建议逢低分批建仓+定投';
            holdHorizon = '中长期（1-3年）';
        } else if (score >= 50) {
            rating = 'fair'; ratingText = '一般基金';
            strategy = '适合少量配置或卫星仓位，关注后续表现';
            holdHorizon = '中期持有（6个月-1年），定期检视';
        } else if (score >= 38) {
            rating = 'watch'; ratingText = '需关注';
            strategy = '建议暂不加仓，持有观察或考虑置换更优选择';
            holdHorizon = '短期持有，高度关注';
        } else {
            rating = 'poor'; ratingText = '不推荐';
            strategy = '不建议新买入，现有持仓建议逐步置换为更优质基金';
            holdHorizon = '建议择机退出';
        }

        return {
            rating, ratingText, score,
            summary: reasons.slice(0, 3).join('；'),
            strategy: strategy,
            holdHorizon: holdHorizon,
            details: {
                currentPrice: currentPrice.toFixed(4),
                ma20: ma20.toFixed(4),
                ma60: ma60 ? ma60.toFixed(4) : '--',
                ma120: ma120 ? ma120.toFixed(4) : '--',
                trendDir: trend.direction === 'up' ? '震荡上行' : (trend.direction === 'down' ? '震荡下行' : '区间震荡'),
                trendStrength: trend.strength + '%',
                trendDesc: trend.description || '--',
                volatility: (annVol * 100).toFixed(1) + '%',
                maxDrawdown: (maxDrawdown * 100).toFixed(1) + '%',
                annReturn: (annReturn * 100).toFixed(2) + '%',
                sharpe: sharpe.toFixed(2),
                calmar: calmar.toFixed(2),
                recoveryDays: recoveryDays !== null ? recoveryDays + '天' : (maxDrawdown > 0.15 ? '尚未恢复' : '--'),
                support: sr.support !== null ? sr.support.toFixed(4) : '--',
                resistance: sr.resistance !== null ? sr.resistance.toFixed(4) : '--',
                range: sr.range !== null ? sr.range.toFixed(1) + '%' : '--',
                dataDays: dataDays
            }
        };
    },

    // ========== 基金综合诊断报告（替代原每日买卖建议）==========
    generateFundAssessment(historyData, fundInfo, fivePResult = null) {
        const analysis = this.analyzeFund(historyData);
        if (!analysis.details.currentPrice) {
            return { assessment: analysis, fundPlan: null, error: '数据不足' };
        }

        const details = analysis.details;
        const score = analysis.score;
        const rating = analysis.rating;

        // ===== 评估细分 =====
        let reasons = [];

        // 核心结论
        reasons.push('【综合诊断】基金健康评分' + score + '分，评级：' + analysis.ratingText);

        // 趋势判断
        reasons.push('【趋势分析】' + details.trendDesc);

        // 风险提示
        const annVol = parseFloat(details.volatility);
        if (annVol > 25) {
            reasons.push('【风险提示】该基金年化波动率' + details.volatility + '，波动较大，请确保与自身风险承受能力匹配');
        } else if (annVol > 18) {
            reasons.push('【风险提示】该基金年化波动率' + details.volatility + '，波动中等偏上，建议合理控制仓位');
        } else {
            reasons.push('【风险提示】该基金年化波动率' + details.volatility + '，波动相对温和');
        }

        // 夏普
        const sharpe = parseFloat(details.sharpe);
        if (sharpe > 1) {
            reasons.push('【性价比】夏普比率' + details.sharpe + '，每单位风险获得的回报较好');
        } else if (sharpe < 0) {
            reasons.push('【性价比】夏普比率' + details.sharpe + '，风险调整后收益为负，需关注');
        }

        // 回撤
        reasons.push('【风控能力】最大回撤' + details.maxDrawdown + '，' +
            (details.recoveryDays !== '--' && details.recoveryDays !== '尚未恢复'
                ? '回撤恢复期' + details.recoveryDays
                : details.recoveryDays));

        // 策略建议
        reasons.push('【策略建议】' + analysis.strategy);
        reasons.push('【建议持有期】' + analysis.holdHorizon);

        // 5P基本面增强
        let fivePEnhanced = false;
        let fivePScore = null;
        let fivePRating = '';
        if (fivePResult && fivePResult.total) {
            fivePEnhanced = true;
            fivePScore = fivePResult.total;
            fivePRating = fivePResult.rating + ' ' + fivePResult.starText;

            reasons.push('【5P基本面评级】' + fivePRating + '，综合评分' + fivePScore + '分');
            reasons.push('  ▶ 最强维度: ' + fivePResult.strongest.nameCN + ' (' + fivePResult.strongest.score + '分)');
            reasons.push('  ▶ 待改进: ' + fivePResult.weakest.nameCN + ' (' + fivePResult.weakest.score + '分)');
            reasons.push('  ▶ ' + fivePResult.conclusion);
        }

        // ===== 投资策略细化 =====
        let dcaAdvice = '';
        let actionAdvice = '';
        let watchSignals = [];

        if (rating === 'excellent' || rating === 'good') {
            dcaAdvice = '建议采用「周定投」或「双周定投」策略。定投金额可根据个人月收入10-20%设定。无需择时，坚持定投至少3年。';
            actionAdvice = '推荐作为核心持仓配置。已持有者继续持有并坚持定投；未持有者可一次性建仓30-50%底仓后开启定投。';
            watchSignals = [
                '基金经理变更（新经理需观察6个月）',
                '连续2个季度跑输同类中位数',
                '基金规模剧烈变化（翻倍或腰斩）',
                '投资风格出现明显漂移'
            ];
        } else if (rating === 'fair') {
            dcaAdvice = '可采用「双周定投」或「月定投」，建议设置止盈目标（如年化15-20%），达到后部分止盈。';
            actionAdvice = '适合作为卫星配置（占总投资10-20%）。注意控制仓位，不建议超过投资总额的20%。';
            watchSignals = [
                '关注后续季度的业绩能否改善',
                '评估费率是否合理',
                '与同类基金比较，如持续落后6个月考虑置换'
            ];
        } else {
            dcaAdvice = '不建议定投。如已持有，建议等待反弹机会逐步置换为更优质基金。';
            actionAdvice = '现有持仓建议控制在总资产的10%以内，优先考虑转换到评级更高的基金。';
            watchSignals = [
                '如果连续3个季度跑输基准，建议坚决置换',
                '注意清盘风险（规模<5000万）',
                '不要因为"亏了所以不卖"而持有'
            ];
        }

        const today = new Date();
        const dateStr = today.getFullYear() + '-' +
            String(today.getMonth() + 1).padStart(2, '0') + '-' +
            String(today.getDate()).padStart(2, '0');

        return {
            assessment: analysis,
            fundPlan: {
                date: dateStr,
                rating: rating,
                ratingText: analysis.ratingText,
                score: score,
                strategy: analysis.strategy,
                holdHorizon: analysis.holdHorizon,
                dcaAdvice: dcaAdvice,
                actionAdvice: actionAdvice,
                watchSignals: watchSignals,
                reasons: reasons,
                details: {
                    annReturn: details.annReturn,
                    volatility: details.volatility,
                    maxDrawdown: details.maxDrawdown,
                    sharpe: details.sharpe,
                    calmar: details.calmar,
                    recoveryDays: details.recoveryDays,
                    trendDir: details.trendDir,
                    trendStrength: details.trendStrength,
                    support: details.support,
                    resistance: details.resistance,
                    ma20: details.ma20,
                    ma60: details.ma60
                },
                fiveP: fivePEnhanced ? {
                    totalScore: fivePScore,
                    rating: fivePRating,
                    dims: fivePResult.dims,
                    strongDim: fivePResult.strongest.nameCN,
                    weakDim: fivePResult.weakest.nameCN,
                    conclusion: fivePResult.conclusion
                } : null
            }
        };
    },

    // 基金初步筛选评分（仅用于排序推荐列表，非交易信号）
    calcRecommendScore(fund) {
        let score = 50;
        const reasons = [];

        // 多周期综合评估（避免追涨杀跌，看长期相对表现）
        // 近1周权重较低（避免追逐短期热点）
        if (fund.weeklyReturn > 8) { score += 3; }
        else if (fund.weeklyReturn > 5) { score += 2; }
        else if (fund.weeklyReturn > 0) { score += 1; }

        // 近1月适当参考
        if (fund.monthlyReturn > 15) { score += 5; reasons.push('近1月表现强劲'); }
        else if (fund.monthlyReturn > 8) { score += 3; reasons.push('近1月表现较好'); }
        else if (fund.monthlyReturn > 0) { score += 1; }

        // 近3月权重更高（趋势持续性）
        if (fund.quarterlyReturn > 20) { score += 8; reasons.push('近3月表现优秀'); }
        else if (fund.quarterlyReturn > 10) { score += 5; reasons.push('近3月表现良好'); }
        else if (fund.quarterlyReturn > 0) { score += 2; }

        // 今年以来（长期表现）
        if (fund.thisYearReturn > 30) { score += 10; reasons.push('今年以来表现优异'); }
        else if (fund.thisYearReturn > 15) { score += 7; reasons.push('今年以来表现较好'); }
        else if (fund.thisYearReturn > 5) { score += 3; }
        else if (fund.thisYearReturn < -10) { score -= 5; }

        // 稳定性调整：单日涨跌过大扣分（异常波动）
        if (Math.abs(fund.dailyReturn) > 6) { score -= 8; reasons.push('单日波动异常'); }
        else if (Math.abs(fund.dailyReturn) > 4) { score -= 3; }

        return { score: Math.max(0, Math.min(98, score)), reasons: reasons.slice(0, 3) };
    }
};


// ============ 5P 综合分析引擎 (Morningstar 5P Framework) ============
const FivePAnalyzer = {
    // 头部基金公司评分（基于规模+业绩+投研团队综合评估）
    TOP_COMPANIES: {
        '易方达':92,'华夏':90,'广发':88,'南方':88,'富国':87,'嘉实':86,
        '博时':85,'招商':86,'汇添富':87,'工银':84,'华安':83,'国泰':82,
        '中欧':85,'景顺长城':86,'银华':82,'鹏华':82,'天弘':78,'交银':84,
        '兴全':89,'兴证全球':88,'万家':83,'浦银安盛':80,'建信':80,
        '平安':78,'国投瑞银':81,'大成':82,'华宝':80,'摩根':79,
        '中信保诚':79,'银河':78,'长城':79,'长信':77,'海富通':78,
        '泉果':85,'财通资管':80,'睿远':88,'西部利得':78,'国金':77,
        '浙商':79,'蜂巢':76,'同泰':72,'恒越':75,'华泰柏瑞':82,
        '中信建投':80,'中金':82,'民生加银':78,'诺安':79,'泓德':83,
        '前海开源':82,'永赢':80,'信达澳亚':80,'创金合信':78,'中庚':84,
        '东方红':87,'泰达宏利':77,'兴银':76,'上投摩根':79,'新华':76
    },
    // 知名基金经理（基于长期业绩记录，非推荐）
    STAR_MANAGERS: ['张坤','葛兰','刘彦春','朱少醒','谢治宇','董承非',
        '周蔚文','萧楠','傅鹏博','赵诣','崔宸龙','刘格菘',
        '杨锐文','冯明远','李晓星','胡宜斌','何帅','傅友兴',
        '林英睿','丘栋荣','曹名长','徐彦','周应波','曲扬','赵枫',
        '陈光明','张锋','杨浩','王崇','归凯','孙伟','方建',
        '鲍无可','姜诚','刘旭','綦缚鹏','董辰','周海栋','李游',
        '郑泽鸿','唐晓斌','杨金金','黄海','万民远','马芳','王平',
        '盛丰衍','孙蒙','许仲翔','田汉卿','罗国庆','陆彬','姚志鹏',
        '李耀柱','张弘弢','徐猛','胡洁','艾小军'],

    calcFundAge(establishDate) {
        if (!establishDate) return null;
        const d = new Date(establishDate);
        if (isNaN(d.getTime())) return null;
        return (Date.now() - d.getTime()) / (365.25*24*60*60*1000);
    },

    // ==== 维度一: 公司 (Parent) — 权重15% ====
    analyzeParent(detail) {
        const items = []; const details = [];
        let repScore = 50;
        if (detail.company) {
            let found = false;
            for (const [name,score] of Object.entries(this.TOP_COMPANIES)) {
                if (detail.company.includes(name)) { repScore=score; found=true; break; }
            }
            if (!found) repScore=60;
            details.push(`基金公司"${detail.company}"${found?'为行业头部/知名公司，综合实力强':'具有一定市场影响力'}`);
        } else { details.push('基金公司信息暂缺，无法评估'); }
        items.push({name:'公司声誉',score:repScore,weight:30});

        let sizeScore=50;
        if (detail.fundSize!==null && detail.fundSize!==undefined) {
            const s=detail.fundSize;
            if(s>100){sizeScore=55; details.push(`规模${s.toFixed(1)}亿，偏大可能影响操作灵活性`);}
            else if(s>50){sizeScore=75; details.push(`规模${s.toFixed(1)}亿，规模适中运作良好`);}
            else if(s>10){sizeScore=90; details.push(`规模${s.toFixed(1)}亿，规模理想操作灵活`);}
            else if(s>5){sizeScore=75; details.push(`规模${s.toFixed(1)}亿，规模偏小`);}
            else if(s>2){sizeScore=55; details.push(`规模${s.toFixed(1)}亿，较小注意流动性`);}
            else {sizeScore=30; details.push(`规模${s.toFixed(1)}亿，过小存在清盘风险`);}
        }
        items.push({name:'基金规模',score:sizeScore,weight:30});

        let ageScore=50;
        const age=this.calcFundAge(detail.establishDate);
        if(age!==null){
            if(age>10){ageScore=90; details.push(`成立${age.toFixed(1)}年，运作成熟`);}
            else if(age>5){ageScore=80; details.push(`成立${age.toFixed(1)}年，经历多轮周期`);}
            else if(age>3){ageScore=65; details.push(`成立${age.toFixed(1)}年，尚需验证`);}
            else if(age>1){ageScore=50; details.push(`成立${age.toFixed(1)}年，次新基金`);}
            else{ageScore=35; details.push(`不足1年，历史数据有限`);}
        } else { details.push('成立时间未知'); }
        items.push({name:'成立年限',score:ageScore,weight:20});

        let prodScore = detail.company && Object.keys(this.TOP_COMPANIES).some(n=>detail.company.includes(n)) ? 80 : 55;
        items.push({name:'产品线',score:prodScore,weight:20});

        const total = items.reduce((s,i)=>s+i.score*i.weight,0)/100;
        return {total:Math.round(total),items,details};
    },

    // ==== 维度二: 团队 (People) — 权重25% ====
    analyzePeople(detail, historyData) {
        const items=[]; const details=[];
        let expScore=50;
        const age=this.calcFundAge(detail.establishDate);

        // 经验评估：明星经理 + 基金年龄作为经验代理
        if(detail.manager){
            const isStar=this.STAR_MANAGERS.includes(detail.manager);
            // 用数据覆盖天数判断经理是否经历了完整周期
            const dataYears = historyData && historyData.length > 20
                ? historyData.length / 252 : 0;
            const effectiveExp = Math.max(age || 0, dataYears);

            if(isStar){
                expScore=92;
                details.push(`基金经理"${detail.manager}"为知名经理，长期业绩经过市场验证`);
            } else if(effectiveExp > 8){
                expScore=85;
                details.push(`基金经理"${detail.manager}"，管理经验丰富（${effectiveExp.toFixed(1)}年）`);
            } else if(effectiveExp > 5){
                expScore=78;
                details.push(`基金经理"${detail.manager}"，有较丰富管理经验（${effectiveExp.toFixed(1)}年）`);
            } else if(effectiveExp > 3){
                expScore=65;
                details.push(`基金经理"${detail.manager}"，有一定管理经验（${effectiveExp.toFixed(1)}年）`);
            } else if(effectiveExp > 1){
                expScore=55;
                details.push(`基金经理"${detail.manager}"，管理经验尚浅（${effectiveExp.toFixed(1)}年）`);
            } else {
                expScore=45;
                details.push(`基金经理"${detail.manager}"，新任经理需观察`);
            }
        }else{details.push('经理信息暂缺');}
        items.push({name:'经理经验',score:expScore,weight:30});

        // 稳定性评估：关注业绩一致性和回撤控制
        let stabScore=60;
        if(historyData&&historyData.length>60){
            const yr1=historyData.slice(-60);
            const half1=yr1.slice(0,30), half2=yr1.slice(30);
            if(half1.length>5&&half2.length>5){
                const r1=(half1[half1.length-1].unitNav-half1[0].unitNav)/half1[0].unitNav;
                const r2=(half2[half2.length-1].unitNav-half2[0].unitNav)/half2[0].unitNav;
                const diff = Math.abs(r1-r2);
                if(Math.sign(r1)===Math.sign(r2)&&diff<0.08){
                    stabScore=85; details.push('近半年业绩一致性较好，管理稳定');
                } else if(Math.sign(r1)===Math.sign(r2)&&diff<0.15){
                    stabScore=70; details.push('近半年表现基本稳定');
                } else {stabScore=55; details.push('近半年表现波动较大，需关注管理稳定性');}
            }
        } else {stabScore=50; details.push('历史数据有限，稳定性评估不充分');}
        items.push({name:'管理稳定',score:stabScore,weight:25});

        // 历史业绩评估
        let histScore=55;
        if(historyData&&historyData.length>20){
            const first=historyData[0].unitNav, last=historyData[historyData.length-1].unitNav;
            const days=historyData.length;
            const annRet=Math.pow(last/first,365/days)-1;
            if(annRet>0.18){histScore=90; details.push(`长期年化收益${(annRet*100).toFixed(1)}%，业绩优秀`);}
            else if(annRet>0.12){histScore=80; details.push(`长期年化收益${(annRet*100).toFixed(1)}%，业绩良好`);}
            else if(annRet>0.06){histScore=65; details.push(`长期年化收益${(annRet*100).toFixed(1)}%，业绩中等`);}
            else if(annRet>0){histScore=50; details.push(`长期年化收益${(annRet*100).toFixed(1)}%，业绩平平`);}
            else{histScore=35; details.push(`长期年化收益${(annRet*100).toFixed(1)}%，业绩不佳`);}
        }
        items.push({name:'历史业绩',score:histScore,weight:30});

        // 回撤控制
        let ddScore=60;
        if(historyData&&historyData.length>20){
            const prices=historyData.map(d=>d.unitNav);
            const maxDD=AnalysisEngine.calcMaxDrawdown(prices);
            if(maxDD<0.08){ddScore=88; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，风控能力优秀`);}
            else if(maxDD<0.15){ddScore=78; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤控制良好`);}
            else if(maxDD<0.22){ddScore=65; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤幅度中等`);}
            else if(maxDD<0.30){ddScore=50; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤较大`);}
            else{ddScore=35; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤控制需加强`);}
        }
        items.push({name:'回撤控制',score:ddScore,weight:15});

        const total=items.reduce((s,i)=>s+i.score*i.weight,0)/100;
        return {total:Math.round(total),items,details};
    },

    // ==== 维度三: 流程 (Process) — 权重20% ====
    analyzeProcess(detail, historyData) {
        const items=[]; const details=[];

        let allocScore=60;
        if(detail.assetAllocation&&detail.assetAllocation.length>0){
            // 新格式: [{"name":"股票占净比","data":[93.15,93.6,...]}, ...]
            const stockItem = detail.assetAllocation.find(s => s.name && s.name.includes('股票'));
            const stockRatio = stockItem && stockItem.data && stockItem.data.length > 0 ? stockItem.data[stockItem.data.length-1] : null;
            if(stockRatio!==null){
                if(stockRatio>90){allocScore=55; details.push(`股票仓位${stockRatio.toFixed(1)}%，偏高需注意波动`);}
                else if(stockRatio>70){allocScore=70; details.push(`股票仓位${stockRatio.toFixed(1)}%，配置积极`);}
                else if(stockRatio>40){allocScore=80; details.push(`股票仓位${stockRatio.toFixed(1)}%，配置均衡`);}
                else if(stockRatio>10){allocScore=70; details.push(`股票仓位${stockRatio.toFixed(1)}%，偏稳健`);}
                else{allocScore=60; details.push(`股票仓位${stockRatio.toFixed(1)}%，偏向固定收益`);}
            }else{details.push('资产配置数据可用，但缺少股票占比');}
        }else{details.push('资产配置数据暂缺');}
        items.push({name:'资产配置',score:allocScore,weight:30});

        let concScore=60;
        if(detail.stockHoldings&&detail.stockHoldings.length>0){
            const hasRatio = detail.stockHoldings.some(h => h.ratio || h.jz || h.amount);
            if (hasRatio) {
                let totalRatio=0;
                detail.stockHoldings.forEach(h=>{totalRatio+=h.jz||h.amount||h.ratio||0;});
                if(totalRatio>70){concScore=45; details.push(`前十大持仓${totalRatio.toFixed(1)}%，集中度偏高`);}
                else if(totalRatio>50){concScore=65; details.push(`前十大持仓${totalRatio.toFixed(1)}%，集中度适中`);}
                else if(totalRatio>30){concScore=80; details.push(`前十大持仓${totalRatio.toFixed(1)}%，分散合理`);}
                else{concScore=60; details.push(`前十大持仓${totalRatio.toFixed(1)}%，过于分散`);}
            } else {
                concScore=65; details.push(`前十大持仓${detail.stockHoldings.length}只股票，持仓结构正常`);
            }
        }else{details.push('持仓数据暂缺');}
        items.push({name:'持仓集中度',score:concScore,weight:25});

        let styleScore=60;
        if(detail.fundStyle){
            styleScore=75; details.push('投资风格可识别');
        }else if(historyData&&historyData.length>30){
            const changes=[];
            for(let i=1;i<historyData.length;i++){
                changes.push((historyData[i].unitNav-historyData[i-1].unitNav)/historyData[i-1].unitNav);
            }
            const mean=changes.reduce((a,b)=>a+b,0)/changes.length;
            const variance=changes.reduce((s,v)=>s+(v-mean)**2,0)/changes.length;
            const vol=Math.sqrt(variance);
            if(vol<0.015){styleScore=70; details.push('波动较低，风格偏稳健');}
            else if(vol<0.025){styleScore=65; details.push('波动适中，风格稳定');}
            else{styleScore=55; details.push('波动较高，风格可能积极');}
        }
        items.push({name:'风格稳定',score:styleScore,weight:25});

        let stratScore=65;
        if(detail.fundTypeFull){
            stratScore=70; details.push(`策略类型"${detail.fundTypeFull}"清晰`);
        }
        items.push({name:'策略清晰',score:stratScore,weight:20});

        const total=items.reduce((s,i)=>s+i.score*i.weight,0)/100;
        return {total:Math.round(total),items,details};
    },

    // ==== 维度四: 业绩 (Performance) — 权重30% ====
    analyzePerformance(historyData) {
        const items=[]; const details=[];
        if(!historyData||historyData.length<10){
            items.push({name:'总回报',score:50,weight:25},{name:'风险调整',score:50,weight:25},
                {name:'回撤控制',score:50,weight:25},{name:'稳定性',score:50,weight:25});
            return {total:50,items,details:['数据不足，无法有效评估业绩'],metrics:{}};
        }

        const prices=historyData.map(d=>d.unitNav);
        const changes=[];
        for(let i=1;i<prices.length;i++){
            changes.push((prices[i]-prices[i-1])/prices[i-1]);
        }

        const firstP=prices[0], lastP=prices[prices.length-1];
        const days=historyData.length;
        const annRet=Math.pow(lastP/firstP,365/days)-1;

        const rMean=changes.reduce((a,b)=>a+b,0)/changes.length;
        const variance=changes.reduce((s,v)=>s+(v-rMean)**2,0)/changes.length;
        const dailyVol=Math.sqrt(variance);
        const annVol=dailyVol*Math.sqrt(252);

        const maxDD=AnalysisEngine.calcMaxDrawdown(prices);

        const rf=0.03;
        const sharpe=annVol>0?(annRet-rf)/annVol:0;
        const calmar=maxDD>0?annRet/maxDD:0;

        let retScore=50;
        if(annRet>0.25){retScore=92; details.push(`年化收益${(annRet*100).toFixed(1)}%，业绩优异`);}
        else if(annRet>0.18){retScore=85; details.push(`年化收益${(annRet*100).toFixed(1)}%，业绩优秀`);}
        else if(annRet>0.12){retScore=75; details.push(`年化收益${(annRet*100).toFixed(1)}%，业绩良好`);}
        else if(annRet>0.06){retScore=60; details.push(`年化收益${(annRet*100).toFixed(1)}%，业绩中等`);}
        else if(annRet>0){retScore=45; details.push(`年化收益${(annRet*100).toFixed(1)}%，收益偏低（注意：未与基准比较）`);}
        else{retScore=30; details.push(`年化收益${(annRet*100).toFixed(1)}%，负收益（需与同类基金比较再定论）`);}
        items.push({name:'总回报',score:retScore,weight:30});

        let riskAdjScore=50;
        if(sharpe>1.5){riskAdjScore=90; details.push(`夏普比率${sharpe.toFixed(2)}，风险调整收益优秀`);}
        else if(sharpe>1){riskAdjScore=80; details.push(`夏普比率${sharpe.toFixed(2)}，风险调整收益良好`);}
        else if(sharpe>0.5){riskAdjScore=65; details.push(`夏普比率${sharpe.toFixed(2)}，风险调整收益中等`);}
        else if(sharpe>0){riskAdjScore=50; details.push(`夏普比率${sharpe.toFixed(2)}，风险调整收益一般`);}
        else{riskAdjScore=30; details.push(`夏普比率${sharpe.toFixed(2)}，风险调整后收益为负`);}
        items.push({name:'风险调整',score:riskAdjScore,weight:25});

        let ddScore=50;
        if(maxDD<0.05){ddScore=92; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤极小风控优秀`);}
        else if(maxDD<0.10){ddScore=85; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤控制很好`);}
        else if(maxDD<0.15){ddScore=75; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤可控`);}
        else if(maxDD<0.20){ddScore=65; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤幅度中等`);}
        else if(maxDD<0.30){ddScore=50; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤较大`);}
        else{ddScore=30; details.push(`最大回撤${(maxDD*100).toFixed(1)}%，回撤风险高`);}
        items.push({name:'回撤控制',score:ddScore,weight:25});

        let stabScore=60;
        const period=Math.min(60,changes.length);
        const recentChanges=changes.slice(-period);
        const half=Math.floor(period/2);
        const h1=recentChanges.slice(0,half), h2=recentChanges.slice(half);
        if(h1.length>5&&h2.length>5){
            const r1=h1.reduce((a,b)=>a+b,0)/h1.length*252;
            const r2=h2.reduce((a,b)=>a+b,0)/h2.length*252;
            if(r1>0&&r2>0&&Math.abs(r1-r2)<0.05){
                stabScore=85; details.push('收益稳定性好，各时期表现均衡');
            }else if(r1>0&&r2>0){stabScore=70; details.push('收益基本稳定');
            }else if(r1<0&&r2<0){stabScore=40; details.push('近期持续低迷');
            }else{stabScore=55; details.push('收益稳定性一般，存在波动');}
        }
        items.push({name:'收益稳定',score:stabScore,weight:20});

        const total=items.reduce((s,i)=>s+i.score*i.weight,0)/100;
        const metrics={annRet:(annRet*100).toFixed(1)+'%',annVol:(annVol*100).toFixed(1)+'%',
            maxDD:(maxDD*100).toFixed(1)+'%',sharpe:sharpe.toFixed(2),calmar:calmar.toFixed(2)};
        return {total:Math.round(total),items,details,metrics};
    },

    // ==== 维度五: 价格 (Price) — 权重10% ====
    analyzePrice(detail) {
        const items=[]; const details=[];
        const mr=detail.fee?.manageRate, tr=detail.fee?.trusteeRate, sr=detail.fee?.serviceRate;

        let mgmtScore=50;
        if(mr!==null&&mr!==undefined&&mr>0){
            if(mr<0.003){mgmtScore=90; details.push(`估算费率约${(mr*100).toFixed(2)}%，费率很低（参考值，非完整费率）`);}
            else if(mr<0.006){mgmtScore=85; details.push(`估算费率约${(mr*100).toFixed(2)}%，费率较低`);}
            else if(mr<0.010){mgmtScore=72; details.push(`估算费率约${(mr*100).toFixed(2)}%，费率适中`);}
            else if(mr<0.012){mgmtScore=60; details.push(`估算费率约${(mr*100).toFixed(2)}%，费率略高（注意：此为申购费，管理费可能另有不同）`);}
            else if(mr<0.015){mgmtScore=45; details.push(`估算费率约${(mr*100).toFixed(2)}%，费率偏高`);}
            else{mgmtScore=30; details.push(`估算费率约${(mr*100).toFixed(2)}%，费率较高（定投需考虑费率对复利的影响）`);}
        }else{details.push('费率信息有限，采用行业均值参考（股票型管理费约1.5%/年+托管费0.25%/年）'); mgmtScore=55;}
        items.push({name:'综合费率',score:mgmtScore,weight:40});

        // 费率竞争力: 与行业平均比较
        let compScore=55;
        if(mr!==null&&mr!==undefined&&mr>0){
            const pct=mr*100;
            if(pct<0.3){compScore=90; details.push(`实际费率${pct.toFixed(2)}%，远低于同类平均`);}
            else if(pct<0.6){compScore=80; details.push(`实际费率${pct.toFixed(2)}%，低于同类平均`);}
            else if(pct<1.0){compScore=65; details.push(`实际费率${pct.toFixed(2)}%，处于同类中等水平`);}
            else if(pct<1.2){compScore=55; details.push(`实际费率${pct.toFixed(2)}%，接近同类平均`);}
            else if(pct<1.5){compScore=40; details.push(`实际费率${pct.toFixed(2)}%，高于同类平均`);}
            else{compScore=30; details.push(`实际费率${pct.toFixed(2)}%，显著高于同类`);}
        }else{compScore=55; details.push('费率参考行业均值(股票型约1.5%/年)');}
        items.push({name:'费率竞争力',score:compScore,weight:30});

        // 成本意识: 长期复利影响评估
        let costScore=55;
        const effectiveRate=mr!==null&&mr!==undefined&&mr>0?mr:0.015;
        if(effectiveRate<0.003){costScore=85; details.push('费率极低，长期复利侵蚀小');}
        else if(effectiveRate<0.008){costScore=75; details.push('费率较低，长期成本可控');}
        else if(effectiveRate<0.012){costScore=60; details.push('费率中等，长期有一定成本影响');}
        else{costScore=45; details.push('费率偏高，长期对复利回报有明显侵蚀（每年1.5%费率，20年将侵蚀约25%的最终收益）');}
        items.push({name:'长期成本',score:costScore,weight:30});

        const total=items.reduce((s,i)=>s+i.score*i.weight,0)/100;
        return {total:Math.round(total),items,details,combinedRate:mr||0.015};
    },

    // ==== 综合5P评级 ====
    analyzeAll(detail, historyData) {
        const parent=this.analyzeParent(detail);
        const people=this.analyzePeople(detail, historyData);
        const process=this.analyzeProcess(detail, historyData);
        const performance=this.analyzePerformance(historyData);
        const price=this.analyzePrice(detail);

        const weights={parent:15,people:25,process:20,performance:30,price:10};
        const total = Math.round(
            (parent.total*weights.parent + people.total*weights.people +
             process.total*weights.process + performance.total*weights.performance +
             price.total*weights.price) / 100
        );

        let stars, starText, rating;
        if(total>=90){stars=5; rating='五星'; starText='★★★★★';}
        else if(total>=80){stars=4.5; rating='四星半'; starText='★★★★½';}
        else if(total>=70){stars=4; rating='四星'; starText='★★★★☆';}
        else if(total>=60){stars=3.5; rating='三星半'; starText='★★★½';}
        else if(total>=50){stars=3; rating='三星'; starText='★★★☆☆';}
        else if(total>=40){stars=2; rating='两星'; starText='★★☆☆☆';}
        else{stars=1; rating='一星'; starText='★☆☆☆☆';}

        const dims={
            parent:{name:'公司(Parent)',nameCN:'公司实力',score:parent.total,items:parent.items,details:parent.details,color:'#2196F3'},
            people:{name:'团队(People)',nameCN:'管理团队',score:people.total,items:people.items,details:people.details,color:'#4CAF50'},
            process:{name:'流程(Process)',nameCN:'投资流程',score:process.total,items:process.items,details:process.details,color:'#FF9800'},
            performance:{name:'业绩(Performance)',nameCN:'业绩表现',score:performance.total,items:performance.items,details:performance.details,color:'#E91E63'},
            price:{name:'价格(Price)',nameCN:'费率成本',score:price.total,items:price.items,details:price.details,color:'#9C27B0'}
        };

        let conclusion='';
        if(total>=80) conclusion='该基金综合质量优秀，在各方面表现突出，适合作为核心配置选择。';
        else if(total>=65) conclusion='该基金综合质量良好，在多数维度表现不错，是值得考虑的配置选项。';
        else if(total>=50) conclusion='该基金综合质量中等，有亮点也有不足，适合作为卫星配置或有特定偏好的选择。';
        else conclusion='该基金综合质量有待提升，建议重点关注评分较低维度的改善情况。';

        const sorted=Object.entries(dims).sort((a,b)=>b[1].score-a[1].score);
        const strongest=sorted[0][1], weakest=sorted[sorted.length-1][1];

        return {total,stars,starText,rating,conclusion,strongest,weakest,dims,weights,
            performanceMetrics:performance.metrics||{}};
    }
};


// ============ 5P 雷达图绘制 ============
const FivePVisualizer = {
    drawRadar(canvasId, dims, totalScore) {
        const canvas=document.getElementById(canvasId);
        if(!canvas)return;
        const ctx=canvas.getContext('2d');
        const dpr=window.devicePixelRatio||1;
        const rect=canvas.parentElement.getBoundingClientRect();
        const size=Math.min(rect.width-4,320);
        canvas.width=size*dpr; canvas.height=size*dpr;
        canvas.style.width=size+'px'; canvas.style.height=size+'px';
        ctx.scale(dpr,dpr);

        const cx=size/2, cy=size/2, radius=size*0.38;
        const dimNames=Object.values(dims).map(d=>d.nameCN);
        const scores=Object.values(dims).map(d=>d.score);
        const colors=Object.values(dims).map(d=>d.color);
        const count=dimNames.length;
        const angleStep=(Math.PI*2)/count;
        const startAngle=-Math.PI/2;

        for(let layer=1;layer<=5;layer++){
            const r=radius*layer/5;
            ctx.beginPath();
            for(let i=0;i<=count;i++){
                const idx=i%count;
                const angle=startAngle+idx*angleStep;
                const x=cx+r*Math.cos(angle);
                const y=cy+r*Math.sin(angle);
                i===0?ctx.moveTo(x,y):ctx.lineTo(x,y);
            }
            ctx.closePath();
            ctx.strokeStyle='rgba(90,112,133,0.2)';
            ctx.lineWidth=1;
            ctx.stroke();
            const labelVal=layer*20;
            ctx.fillStyle='rgba(90,112,133,0.5)';
            ctx.font='9px sans-serif';
            ctx.textAlign='center';
            ctx.fillText(labelVal,cx+radius*layer/5*Math.cos(startAngle)+12,cy+radius*layer/5*Math.sin(startAngle)+3);
        }

        for(let i=0;i<count;i++){
            const angle=startAngle+i*angleStep;
            ctx.beginPath();
            ctx.moveTo(cx,cy);
            ctx.lineTo(cx+radius*Math.cos(angle),cy+radius*Math.sin(angle));
            ctx.strokeStyle='rgba(90,112,133,0.3)';
            ctx.lineWidth=1;
            ctx.stroke();
        }

        ctx.beginPath();
        for(let i=0;i<=count;i++){
            const idx=i%count;
            const angle=startAngle+idx*angleStep;
            const r=(scores[idx]/100)*radius;
            const x=cx+r*Math.cos(angle);
            const y=cy+r*Math.sin(angle);
            i===0?ctx.moveTo(x,y):ctx.lineTo(x,y);
        }
        ctx.closePath();
        const grad=ctx.createRadialGradient(cx,cy,0,cx,cy,radius);
        grad.addColorStop(0,'rgba(33,150,243,0.15)');
        grad.addColorStop(1,'rgba(33,150,243,0.05)');
        ctx.fillStyle=grad;
        ctx.fill();

        ctx.beginPath();
        for(let i=0;i<=count;i++){
            const idx=i%count;
            const angle=startAngle+idx*angleStep;
            const r=(scores[idx]/100)*radius;
            const x=cx+r*Math.cos(angle);
            const y=cy+r*Math.sin(angle);
            i===0?ctx.moveTo(x,y):ctx.lineTo(x,y);
        }
        ctx.closePath();
        ctx.strokeStyle='rgba(33,150,243,0.7)';
        ctx.lineWidth=2;
        ctx.stroke();

        for(let i=0;i<count;i++){
            const angle=startAngle+i*angleStep;
            const r=(scores[i]/100)*radius;
            const x=cx+r*Math.cos(angle);
            const y=cy+r*Math.sin(angle);
            ctx.beginPath();
            ctx.arc(x,y,4,0,Math.PI*2);
            ctx.fillStyle=colors[i];
            ctx.fill();
            ctx.strokeStyle='#fff';
            ctx.lineWidth=2;
            ctx.stroke();
        }

        ctx.font='13px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
        ctx.textAlign='center';
        ctx.textBaseline='middle';
        for(let i=0;i<count;i++){
            const angle=startAngle+i*angleStep;
            const labelR=radius+28;
            const lx=cx+labelR*Math.cos(angle);
            const ly=cy+labelR*Math.sin(angle);
            ctx.fillStyle=colors[i];
            ctx.fillText(dimNames[i],lx,ly);
            ctx.font='11px sans-serif';
            ctx.fillStyle='rgba(232,237,242,0.7)';
            const scoreR=radius+44;
            const sx=cx+scoreR*Math.cos(angle);
            const sy=cy+scoreR*Math.sin(angle);
            ctx.fillText(scores[i]+'分',sx,sy);
            ctx.font='13px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
        }

        ctx.fillStyle='rgba(232,237,242,0.15)';
        ctx.beginPath();
        ctx.arc(cx,cy,28,0,Math.PI*2);
        ctx.fill();
        ctx.fillStyle='#e8edf2';
        ctx.font='bold 20px sans-serif';
        ctx.textAlign='center';
        ctx.textBaseline='middle';
        ctx.fillText(totalScore,cx,cy-2);
        ctx.fillStyle='rgba(232,237,242,0.5)';
        ctx.font='9px sans-serif';
        ctx.textBaseline='top';
        ctx.fillText('总分',cx,cy+12);
    }
};


// ============ 投资组合配置建议器 ============
const PortfolioOptimizer = {
    // 基于5P评分 + 基金类型分类 + 分散化原则生成配置建议
    calcAllocation(funds, fivePResults, totalAmount, riskLevel = '中等') {
        if (!funds || funds.length === 0) return [];
        if (!fivePResults || Object.keys(fivePResults).length === 0) return [];

        // 风险等级对应的股债比例 (核心资产配置)
        const RISK_MODELS = {
            '保守': { equityPct: 20, bondPct: 50, hybridPct: 30, cashReserve: 0.15 },
            '稳健': { equityPct: 40, bondPct: 30, hybridPct: 30, cashReserve: 0.10 },
            '中等': { equityPct: 55, bondPct: 20, hybridPct: 25, cashReserve: 0.05 },
            '积极': { equityPct: 70, bondPct: 10, hybridPct: 20, cashReserve: 0.03 },
            '进取': { equityPct: 85, bondPct: 5, hybridPct: 10, cashReserve: 0.02 }
        };

        const model = RISK_MODELS[riskLevel] || RISK_MODELS['中等'];
        const cashReservePct = model.cashReserve;
        const investAmount = totalAmount * (1 - cashReservePct);

        // 对每只基金进行分类和质量评分
        const items = [];
        for (const f of funds) {
            const fp = fivePResults[f.code];
            if (!fp) continue;

            // 根据基金信息推断类型
            const name = f.name || '';
            let fundCategory = 'hybrid'; // 默认混合型
            if (name.includes('债券') || name.includes('债') || name.includes('纯债') || name.includes('信用债')) {
                fundCategory = 'bond';
            } else if (name.includes('货币') || name.includes('现金') || name.includes('短债')) {
                fundCategory = 'money';
            } else if (name.includes('指数') || name.includes('ETF') || name.includes('沪深300') || name.includes('中证')) {
                fundCategory = 'index';
            } else if (name.includes('股票') || name.includes('股') || name.includes('成长') || name.includes('价值') || name.includes('蓝筹')) {
                fundCategory = 'equity';
            } else if (f.fundType === 'gp' || f.fundType === '股票型') {
                fundCategory = 'equity';
            } else if (f.fundType === 'zq' || f.fundType === '债券型') {
                fundCategory = 'bond';
            } else if (f.fundType === 'zs' || f.fundType === '指数型') {
                fundCategory = 'index';
            }

            // 质量权重 = 5P总分 (0-100)
            let baseWeight = Math.max(10, fp.total);

            // 业绩好的基金给予更多权重
            const perfDim = fp.dims && fp.dims.performance;
            if (perfDim && perfDim.metrics) {
                const metrics = perfDim.metrics;
                if (metrics.sharpe) {
                    const s = parseFloat(metrics.sharpe);
                    if (s > 1) baseWeight *= 1.15;
                    else if (s > 0.5) baseWeight *= 1.05;
                    else if (s < 0) baseWeight *= 0.7;
                }
            }

            items.push({
                code: f.code,
                name: f.name,
                category: fundCategory,
                fivePScore: fp.total,
                starText: fp.starText || '',
                weight: Math.max(1, baseWeight),
                dims: fp.dims
            });
        }

        if (items.length === 0) return [];

        // 按类型分组
        const byCategory = {};
        for (const item of items) {
            if (!byCategory[item.category]) byCategory[item.category] = [];
            byCategory[item.category].push(item);
        }

        // 确定各类别的目标比例
        let categoryTargets = {};
        if (byCategory.equity) categoryTargets.equity = model.equityPct;
        if (byCategory.bond) categoryTargets.bond = model.bondPct;
        if (byCategory.index) {
            // 指数基金归入权益类
            categoryTargets.index = Math.min(model.equityPct * 0.4, 30);
            // 从权益中减去指数占用的比例
            if (categoryTargets.equity) categoryTargets.equity -= categoryTargets.index;
        }
        if (byCategory.hybrid) categoryTargets.hybrid = model.hybridPct;
        if (byCategory.money) categoryTargets.money = Math.min(10, model.bondPct * 0.3);

        // 归一化
        const catTotal = Object.values(categoryTargets).reduce((s, v) => s + v, 0);
        if (catTotal > 0) {
            for (const k of Object.keys(categoryTargets)) {
                categoryTargets[k] = categoryTargets[k] / catTotal * 100;
            }
        }

        // 同类内按质量评分分配
        const result = [];
        for (const [cat, items] of Object.entries(byCategory)) {
            const catPct = categoryTargets[cat] || 0;
            if (catPct <= 0 || items.length === 0) continue;

            // 同类内按质量权重分配
            const totalWeight = items.reduce((s, i) => s + i.weight, 0);
            let allocated = 0;
            const sorted = items.sort((a, b) => b.fivePScore - a.fivePScore);

            for (let i = 0; i < sorted.length; i++) {
                const item = sorted[i];
                let pct = catPct * (item.weight / totalWeight);
                // 单只基金不超过30%
                pct = Math.min(pct, 30);
                // 最少保留3%（如果有多只）
                if (sorted.length > 1 && i === sorted.length - 1 && items.length > 1) {
                    pct = Math.max(0, catPct - allocated);
                }
                allocated += pct;

                result.push({
                    code: item.code,
                    name: item.name,
                    category: cat,
                    fivePScore: item.fivePScore,
                    starText: item.starText,
                    allocPct: Math.round(pct),
                    amount: Math.round(investAmount * pct / 100),
                    dims: item.dims
                });
            }
        }

        // 按比例降序
        result.sort((a, b) => b.allocPct - a.allocPct);
        return result;
    }
};

// ============ 短线信号系统（基于自选基金） ============
// 核心原则：市场状态决定能不能做，基金信号决定做什么
// 市场状态是闸门：空头市场时所有信号无效，建议空仓
// 止盈：盈利15%回落至10%止盈 / 止损：亏损5%离场
// 适用：用户自选的任何基金（均可参考趋势信号）
const ShortTermTrader = {
    // 类别名称映射
    CATEGORY_NAMES: {
        'broad': '宽基',
        'sector': '行业',
        'cross': '跨境',
        'commodity': '商品',
        'bond': '债券',
        'hybrid': '混合',
        'equity': '股票',
        'index': '指数'
    },

    // ---- 技术指标（专用于ETF，与AnalysisEngine无关）----

    calcRSI(prices, period = 14) {
        if (!prices || prices.length < period + 1) return null;
        let gains = 0, losses = 0;
        for (let i = prices.length - period; i < prices.length; i++) {
            const diff = prices[i] - prices[i - 1];
            if (diff >= 0) gains += diff;
            else losses -= diff;
        }
        if (losses === 0) return gains === 0 ? 50 : 100;
        return 100 - 100 / (1 + gains / losses);
    },

    calcMACD(prices) {
        if (!prices || prices.length < 26) return null;
        const ema = (p, n) => {
            if (p.length < 2) return p[0] || 0;
            const k = 2 / (n + 1);
            let e = p[0];
            for (let i = 1; i < p.length; i++) e = p[i] * k + e * (1 - k);
            return e;
        };
        const dif = ema(prices, 12) - ema(prices, 26);
        const recentPrices = prices.slice(-9);
        let deaSum = 0;
        for (let i = 0; i < recentPrices.length && i < prices.length; i++) {
            const idx = prices.length - recentPrices.length + i;
            deaSum += ema(prices.slice(0, idx + 1), 12) - ema(prices.slice(0, idx + 1), 26);
        }
        const dea = deaSum / Math.min(9, recentPrices.length);
        return { dif, dea, histogram: (dif - dea) * 2 };
    },

    calcMA(prices, period) {
        if (!prices || prices.length < period) return prices ? prices[prices.length - 1] : 0;
        return prices.slice(-period).reduce((a, b) => a + b, 0) / period;
    },

    calcVolatility(prices) {
        if (!prices || prices.length < 10) return 0;
        const changes = [];
        for (let i = 1; i < prices.length; i++) changes.push((prices[i] - prices[i - 1]) / prices[i - 1]);
        const mean = changes.reduce((a, b) => a + b, 0) / changes.length;
        const variance = changes.reduce((s, v) => s + (v - mean) ** 2, 0) / changes.length;
        return Math.sqrt(variance);
    },

    // ---- 市场状态识别 ----
    detectMarketRegime(benchmarkData) {
        // 最低20个交易日即可评估（原为60，但API返回数据有限）
        if (!benchmarkData || benchmarkData.length < 20) {
            return { regime: 'unknown', score: 50, description: '数据不足（需至少20个交易日）' };
        }
        const prices = benchmarkData.map(d => d.unitNav);
        const currentPrice = prices[prices.length - 1];
        const dataDays = benchmarkData.length;
        const ma20 = this.calcMA(prices, Math.min(20, prices.length));
        // MA60: 如果数据不够60天，用MA20替代并标记
        const hasMA60 = dataDays >= 45;
        const ma60 = hasMA60 ? this.calcMA(prices, Math.min(60, prices.length)) : ma20;
        const ma10 = this.calcMA(prices, Math.min(10, prices.length));

        // 均线斜率（用10日线）
        const slope10 = prices.length >= 12
            ? (ma10 - this.calcMA(prices.slice(0, -5), 10)) / 5
            : 0;

        const aboveMA20 = currentPrice > ma20 * 1.001;
        const aboveMA60 = hasMA60 ? currentPrice > ma60 * 1.001 : aboveMA20;
        const ma20above60 = hasMA60 ? ma20 > ma60 : (currentPrice > ma20 * 1.005);
        const aboveMA10 = currentPrice > ma10;

        // 短期趋势（近5个交易日方向）
        const recent5 = prices.slice(-5);
        const shortUp = recent5[recent5.length - 1] > recent5[0];

        // 判断市场状态
        let regime, score, description, action;
        const qualityNote = dataDays < 45 ? '（基于有限数据评估）' : '';

        if (aboveMA20 && aboveMA60 && ma20above60 && aboveMA10 && shortUp) {
            regime = 'bull';
            score = 85;
            description = '多头市场：指数站上均线，短期趋势向上' + qualityNote;
            action = '积极做多，可维持较高仓位';
        } else if (aboveMA20 && aboveMA60 && ma20above60) {
            regime = 'bull-weak';
            score = 70;
            description = '偏多市场：指数在均线上方，但短期动能减弱' + qualityNote;
            action = '谨慎做多，控制仓位';
        } else if (aboveMA10 && aboveMA20 && !aboveMA60) {
            regime = 'recover';
            score = 55;
            description = '弱反弹：短期站上10日线，但中期仍在低位' + qualityNote;
            action = '轻仓参与或观望';
        } else if (!aboveMA20 && !aboveMA60 && !shortUp) {
            regime = 'bear';
            score = 25;
            description = '空头市场：指数跌破均线，短期趋势向下' + qualityNote;
            action = '建议空仓，等待趋势反转信号';
        } else if (!aboveMA20 && aboveMA10) {
            regime = 'pullback';
            score = 40;
            description = '回调阶段：短期反弹但未站上20日线' + qualityNote;
            action = '减仓防守，站上20日线再考虑';
        } else if (!aboveMA10 && !aboveMA20) {
            regime = 'bear';
            score = 30;
            description = '偏空市场：指数在短期均线下方运行' + qualityNote;
            action = '空仓或极轻仓';
        } else {
            regime = 'range';
            score = 50;
            description = '震荡市场：方向不明' + qualityNote;
            action = '轻仓短线操作，快进快出';
        }

        // 波动率评估
        const vol = this.calcVolatility(prices);
        const annVol = vol * Math.sqrt(252);

        return {
            regime, score, description, action,
            currentPrice: currentPrice.toFixed(4),
            ma20: ma20.toFixed(4),
            ma60: ma60 ? ma60.toFixed(4) : '--',
            ma10: ma10.toFixed(4),
            slope10: (slope10 * 100).toFixed(3) + '%',
            annVol: (annVol * 100).toFixed(1) + '%',
            aboveMA20, aboveMA60,
            dataDays: dataDays,
            hasMA60: hasMA60
        };
    },

    // ---- 对单只自选基金做短线分析（含市场闸门） ----
    analyzeWatchlistFund(historyData, fundInfo, marketRegime) {
        if (!historyData || historyData.length < 20) {
            return { score: 0, signal: 'nodata', signalText: '数据不足', action: '需至少20个交易日数据' };
        }

        const prices = historyData.map(d => d.unitNav);
        const changes = [];
        for (let i = 1; i < prices.length; i++) changes.push((prices[i] - prices[i - 1]) / prices[i - 1]);
        const currentPrice = prices[prices.length - 1];
        const volatility = this.calcVolatility(prices);
        const annVol = volatility * Math.sqrt(252);

        // ===== 市场闸门 =====
        // 空头市场：直接否决所有买入信号
        const marketBlocked = marketRegime && (marketRegime.regime === 'bear');
        const marketWeak = marketRegime && (marketRegime.regime === 'pullback' || marketRegime.regime === 'recover');

        // ===== 因子计算 =====
        const ret5 = prices.length >= 5 ? (prices[prices.length - 1] / prices[prices.length - 5] - 1) * 100 : 0;
        const ret10 = prices.length >= 10 ? (prices[prices.length - 1] / prices[prices.length - 10] - 1) * 100 : 0;
        const ret20 = prices.length >= 20 ? (prices[prices.length - 1] / prices[prices.length - 20] - 1) * 100 : 0;

        // 因子1：动量
        const momentumScore = ret5 * 0.5 + ret10 * 0.3 + ret20 * 0.2;
        const momentumNorm = this._normalizeMomentum(momentumScore);

        // 因子2：均线
        const ma5 = this.calcMA(prices, 5);
        const ma10 = this.calcMA(prices, 10);
        const ma20 = this.calcMA(prices, Math.min(20, prices.length));
        const ma60 = prices.length >= 60 ? this.calcMA(prices, 60) : ma20;
        const aboveMA5 = currentPrice > ma5;
        const aboveMA10 = currentPrice > ma10;
        const aboveMA20 = currentPrice > ma20;
        const aboveMA60 = currentPrice > ma60;
        const ma5above10 = ma5 > ma10;
        const ma10above20 = ma10 > ma20;

        let maScore = 0;
        if (aboveMA5 && aboveMA10 && aboveMA20 && aboveMA60 && ma5above10 && ma10above20) maScore = 95;
        else if (aboveMA5 && aboveMA10 && aboveMA20) maScore = 75;
        else if (aboveMA5 && aboveMA10) maScore = 60;
        else if (aboveMA5) maScore = 45;
        else if (!aboveMA5 && !aboveMA10 && !aboveMA20 && !aboveMA60) maScore = 10;
        else if (!aboveMA5 && !aboveMA10) maScore = 25;
        else maScore = 40;

        // 因子3：RSI
        const rsi = this.calcRSI(prices, 14);
        let rsiScore = 50;
        if (rsi !== null) {
            if (rsi < 25) rsiScore = 85;
            else if (rsi < 35) rsiScore = 70;
            else if (rsi < 45) rsiScore = 60;
            else if (rsi > 75) rsiScore = 20;
            else if (rsi > 65) rsiScore = 35;
            else if (rsi > 55) rsiScore = 50;
            else rsiScore = 55;
        }

        // 因子4：MACD
        const macd = this.calcMACD(prices);
        let macdScore = 50;
        if (macd) {
            if (macd.histogram > 0 && macd.dif > macd.dea) macdScore = 85;
            else if (macd.histogram > 0) macdScore = 65;
            else if (macd.histogram < 0 && macd.dif < macd.dea) macdScore = 20;
            else macdScore = 40;
        }

        // ===== 综合评分 =====
        const weights = { momentum: 35, ma: 25, rsi: 20, macd: 20 };
        let totalScore = (momentumNorm * weights.momentum + maScore * weights.ma +
                          rsiScore * weights.rsi + macdScore * weights.macd) / 100;

        // 市场闸门生效
        if (marketBlocked) {
            totalScore = Math.min(totalScore, 15); // 空头市场，最高15分
        } else if (marketWeak) {
            totalScore = Math.min(totalScore, 55); // 弱势市场，最高55分
        }

        totalScore = Math.max(0, Math.min(100, totalScore));

        // ===== 信号生成 =====
        let signal, signalText, action;
        if (marketBlocked) {
            signal = 'forbidden';
            signalText = '空仓';
            action = '空头市场禁止交易';
        } else if (totalScore >= 75) {
            signal = 'strong-buy';
            signalText = '强势买入';
            action = '趋势强劲，可建仓';
        } else if (totalScore >= 60) {
            signal = 'buy';
            signalText = '建议买入';
            action = '逢低分批介入';
        } else if (totalScore >= 45) {
            signal = 'watch';
            signalText = '关注等待';
            action = '暂不入场，关注';
        } else if (totalScore >= 30) {
            signal = 'avoid';
            signalText = '不建议';
            action = '弱势，回避';
        } else {
            signal = 'danger';
            signalText = '回避';
            action = '趋势向下，坚决回避';
        }

        // ===== 止盈止损位 =====
        const stopLossPrice = currentPrice * 0.95;  // 止损-5%
        const takeProfitPrice = currentPrice * 1.12; // 止盈+12%
        const trailingStopPrice = currentPrice * 0.92; // 移动止损-8%

        // ===== 进场条件 =====
        let entryCondition = '观望';
        const reasons = [];
        if (signal === 'strong-buy' || signal === 'buy') {
            // 判断最佳进场方式
            if (aboveMA5 && aboveMA10 && ma5above10) {
                entryCondition = '5日线上方，回踩5日线时可介入';
                reasons.push('均线多头排列，回踩5日线买入');
            } else if (!aboveMA5 && aboveMA10) {
                entryCondition = '已跌破5日线，等待重新站上5日线再介入';
                reasons.push('短期调整，等站上5日线');
            } else {
                entryCondition = '可现价介入，止损设在-5%';
                reasons.push('趋势向上，现价介入');
            }
        } else if (signal === 'watch' && rsi !== null && rsi < 30) {
            entryCondition = 'RSI超卖区，若出现放量阳线可试探性介入';
            reasons.push('RSI超卖('+rsi.toFixed(1)+')，超跌反弹机会');
        }

        // 判断是否连续下跌（冰点机会）
        const recent3 = prices.slice(-3);
        const allDown3 = recent3.length === 3 && recent3[2] < recent3[1] && recent3[1] < recent3[0];
        if (allDown3 && rsi !== null && rsi < 35 && !marketBlocked) {
            reasons.push('连续3日下跌+RSI偏低，可能为情绪冰点');
            totalScore = Math.max(totalScore, 50);
            if (signal === 'watch' || signal === 'avoid') {
                signal = 'watch';
                signalText = '冰点关注';
                action = '连续下跌后可能出现反弹';
                entryCondition = '冰点机会：放量止跌时可试探建仓';
            }
        }

        if (reasons.length === 0) {
            if (marketBlocked) reasons.push('市场为空头趋势，该基金即使走强也难以独善其身');
            else if (totalScore >= 60) reasons.push('短期趋势偏多，可积极参与');
            else if (totalScore >= 45) reasons.push('短期趋势中性，等待明确信号');
            else reasons.push('短期趋势偏弱，不建议介入');
        }

        return {
            score: Math.round(totalScore),
            signal, signalText, action,
            currentPrice: currentPrice.toFixed(4),
            stopLoss: stopLossPrice.toFixed(4),
            takeProfit: takeProfitPrice.toFixed(4),
            trailingStop: trailingStopPrice.toFixed(4),
            stopLossPct: '-5%',
            takeProfitPct: '+12%',
            entryCondition,
            reasons: reasons.slice(0, 3),
            metrics: {
                ret5: ret5.toFixed(2) + '%',
                ret10: ret10.toFixed(2) + '%',
                ret20: ret20.toFixed(2) + '%',
                rsi: rsi !== null ? rsi.toFixed(1) : '--',
                macd: macd ? (macd.histogram > 0 ? '金叉' : '死叉') : '--',
                ma5: ma5.toFixed(4),
                rsi: rsi !== null ? rsi.toFixed(1) : '--',
                macdSignal: macd ? (macd.histogram > 0 ? '多头' : '空头') : '--',
                maStatus: aboveMA5 && aboveMA10 && aboveMA20 ? '多头排列' : (!aboveMA5 && !aboveMA10 ? '空头排列' : '震荡'),
                vol: (annVol * 100).toFixed(1) + '%',
                currentPrice: currentPrice.toFixed(4)
            }
        };
    },

    // 辅助：将动量值归一化到0-100分
    _normalizeMomentum(mom) {
        // mom 是百分比值，如 3.5 表示 3.5%
        if (mom > 15) return 95;
        if (mom > 10) return 85;
        if (mom > 6) return 75;
        if (mom > 3) return 65;
        if (mom > 1) return 55;
        if (mom > 0) return 50;
        if (mom > -2) return 40;
        if (mom > -5) return 30;
        if (mom > -10) return 20;
        return 10;
    },

    // ---- 扫描自选基金列表生成短线信号 ----
    analyzeAllWatchlist(watchlist, marketRegime) {
        if (!watchlist || watchlist.length === 0) {
            return { marketRegime, signals: [], message: '自选列表为空，请先添加基金' };
        }
        return {
            marketRegime,
            signals: [], // 实际信号在外部填充
            totalFunds: watchlist.length,
            generatedAt: new Date().toLocaleString('zh-CN')
        };
    },

    // ---- 从自选基金生成交易计划 ----
    generateWatchlistPlan(analyzedFunds, totalCapital = 100000) {
        if (!analyzedFunds || analyzedFunds.length === 0) {
            return { plan: null, message: '无可用基金数据', holdingAdvice: '请先添加自选基金' };
        }

        // 过滤出可买入的（score >= 60 且不是forbidden）
        const candidates = analyzedFunds
            .filter(f => f.score && f.score >= 60 && f.signal !== 'forbidden' && f.signal !== 'nodata')
            .sort((a, b) => b.score - a.score);

        const allForbidden = analyzedFunds.some(f => f.signal === 'forbidden');

        if (candidates.length === 0) {
            let msg = allForbidden
                ? '市场为空头趋势，所有基金信号被否决，建议空仓观望'
                : '当前自选基金中无符合短线买入条件的品种';
            return { plan: null, message: msg, holdingAdvice: '空仓观望，等待机会' };
        }

        // 最多选3只，单只不超过30%仓位，总仓位不超过70%
        const selected = candidates.slice(0, 3);
        const totalScore = selected.reduce((s, e) => s + e.score, 0);
        let allocated = 0;
        const positions = selected.map((f, idx) => {
            let pct = Math.round(Math.min(f.score / totalScore * 70, 30));
            if (idx === selected.length - 1) pct = Math.min(70 - allocated, 30);
            allocated += pct;
            return {
                code: f.code,
                name: f.name || f.code,
                score: f.score,
                signal: f.signal,
                signalText: f.signalText,
                allocPct: pct,
                amount: Math.round(totalCapital * pct / 100),
                stopLoss: f.stopLoss,
                takeProfit: f.takeProfit,
                entryCondition: f.entryCondition || '现价介入',
                reasons: f.reasons || []
            };
        });

        return {
            plan: positions,
            cashPct: 100 - allocated,
            totalCapital,
            stopLoss: { hardStop: '-5%', takeProfit: '+12%', trailingStop: '-8%' },
            riskWarning: allForbidden
                ? '⚠️ 当前市场为空头趋势，以上信号可能被趋势拖累，请极度谨慎'
                : '⚠️ 短线交易风险较高，严格执行-5%止损，总账户回撤达15%时停止交易'
        };
    }
};


// ============ Chart Renderer ============
const ChartRenderer = {
    drawPriceChart(canvasId, historyData, analysis) {
        const canvas = document.getElementById(canvasId);
        if (!canvas || !historyData || historyData.length < 3) return;
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.parentElement.getBoundingClientRect();
        const w = rect.width - 4;
        const h = 200;
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
        ctx.scale(dpr, dpr);

        const prices = historyData.map(d => d.unitNav);
        const minP = Math.min(...prices);
        const maxP = Math.max(...prices);
        const range = maxP - minP || 1;
        const padL = 50, padR = 10, padT = 10, padB = 20;
        const chartW = w - padL - padR;
        const chartH = h - padT - padB;

        const x = i => padL + i / (prices.length - 1) * chartW;
        const y = v => padT + (1 - (v - minP) / range) * chartH;

        // Grid
        ctx.strokeStyle = 'rgba(42,63,85,0.5)';
        ctx.lineWidth = 0.5;
        for (let i = 0; i <= 4; i++) {
            const gy = padT + i / 4 * chartH;
            ctx.beginPath(); ctx.moveTo(padL, gy); ctx.lineTo(w - padR, gy); ctx.stroke();
            const val = (minP + (1 - i / 4) * range).toFixed(4);
            ctx.fillStyle = '#5a7085'; ctx.font = '10px sans-serif'; ctx.textAlign = 'right';
            ctx.fillText(val, padL - 4, gy + 3);
        }

        // Area fill
        const grad = ctx.createLinearGradient(0, padT, 0, padT + chartH);
        const isUp = prices[prices.length - 1] >= prices[0];
        grad.addColorStop(0, isUp ? 'rgba(231,76,60,0.2)' : 'rgba(39,174,96,0.2)');
        grad.addColorStop(1, isUp ? 'rgba(231,76,60,0.02)' : 'rgba(39,174,96,0.02)');
        ctx.beginPath();
        prices.forEach((p, i) => { i === 0 ? ctx.moveTo(x(i), y(p)) : ctx.lineTo(x(i), y(p)); });
        ctx.lineTo(x(prices.length - 1), padT + chartH);
        ctx.lineTo(x(0), padT + chartH);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        // Price line
        ctx.beginPath();
        prices.forEach((p, i) => { i === 0 ? ctx.moveTo(x(i), y(p)) : ctx.lineTo(x(i), y(p)); });
        ctx.strokeStyle = isUp ? '#e74c3c' : '#27ae60';
        ctx.lineWidth = 2;
        ctx.stroke();

        // MA lines — 使用MA20/MA60长期均线
        const mas = [
            { v: analysis?.details?.ma20, c: '#2196F3', l: 'MA20' },
            { v: analysis?.details?.ma60, c: '#9C27B0', l: 'MA60' }
        ];
        mas.forEach(ma => {
            if (!ma.v || ma.v === '--') return;
            const mv = parseFloat(ma.v);
            if (mv > 0) {
                ctx.beginPath();
                ctx.setLineDash([4, 3]);
                ctx.strokeStyle = ma.c;
                ctx.lineWidth = 1;
                ctx.moveTo(padL, y(mv));
                ctx.lineTo(w - padR, y(mv));
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.fillStyle = ma.c;
                ctx.font = '10px sans-serif';
                ctx.textAlign = 'left';
                ctx.fillText(ma.l + ' ' + ma.v, w - padR - 100, y(mv) - 4);
            }
        });

        // Date labels
        ctx.fillStyle = '#5a7085';
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        const labelCount = Math.min(5, prices.length);
        for (let i = 0; i < labelCount; i++) {
            const idx = Math.floor(i * (prices.length - 1) / (labelCount - 1));
            ctx.fillText((historyData[idx]?.date || '').slice(5), x(idx), padT + chartH + 14);
        }

        // Latest price
        ctx.fillStyle = isUp ? '#e74c3c' : '#27ae60';
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(prices[prices.length - 1].toFixed(4), x(prices.length - 1), y(prices[prices.length - 1]) - 6);
    }
};
// ============ UI Controller ============
const UIController = {
    toastTimeout: null,
    refreshInterval: null,
    wRefreshInterval: null,
    funds: [],
    watchlistData: [],
    searchResultsData: null,
    _rankingCache: null,     // 5P排名缓存
    _portfolioOpen: false,    // 持仓配比面板是否打开
    _fivePDetailCache: {},   // 单个基金的5P结果缓存

    init() {
        this.setupTabs();
        this.setupRecommendEvents();
        this.setupWatchlistEvents();
        this.setupRankingEvents();
        this.setupAnalysisEvents();
        this.startAutoRefresh();
        this.loadRecommendations();
        this.updateWatchlistBadge();
    },

    setupTabs() {
        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
                document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
                btn.classList.add('active');
                const tab = document.getElementById('tab-' + btn.dataset.tab);
                if (tab) {
                    tab.classList.add('active');
                    if (btn.dataset.tab === 'watchlist') this.loadWatchlist();
                    if (btn.dataset.tab === 'analysis') this.updateAnalysisSelect();
                    if (btn.dataset.tab === 'recommend') this.backToRecommend();
                    if (btn.dataset.tab === 'ranking') this.loadRanking();
                    if (btn.dataset.tab === 'shortterm') this.runShortTermScan();
                }
            });
        });
    },

    setupRecommendEvents() {
        document.getElementById('refreshRankBtn').addEventListener('click', () => this.loadRecommendations());
        document.getElementById('fundTypeFilter').addEventListener('change', () => this.loadRecommendations());
        document.getElementById('sortFilter').addEventListener('change', () => this.renderRecommendations());

        // 搜索相关
        document.getElementById('searchBtn').addEventListener('click', () => this.searchFunds());
        document.getElementById('backToRecommendBtn').addEventListener('click', () => this.backToRecommend());
        document.getElementById('searchInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') this.searchFunds();
        });
    },

    setupWatchlistEvents() {
        document.getElementById('refreshWatchlistBtn').addEventListener('click', () => this.loadWatchlist());
    },

    setupAnalysisEvents() {
        document.getElementById('runAnalysisBtn').addEventListener('click', () => this.runAnalysis());
    },

    setupRankingEvents() {
        const loadBtn = document.getElementById('loadRankingBtn');
        if (loadBtn) loadBtn.addEventListener('click', () => this.loadRanking());
        const filter = document.getElementById('rankingTypeFilter');
        if (filter) filter.addEventListener('change', () => this.loadRanking());
    },

    startAutoRefresh() {
        // 推荐页数据自动刷新 (5分钟，基金非短线工具不需要频繁刷新)
        setInterval(() => {
            if (document.getElementById('tab-recommend')?.classList.contains('active')) {
                this.loadRecommendations(true);
            }
        }, 300000); // 5分钟

        // 自选页估值刷新 (2分钟)
        setInterval(() => {
            if (document.getElementById('tab-watchlist')?.classList.contains('active')) {
                this.loadWatchlist(true);
            }
        }, 120000); // 2分钟
    },

    async loadRecommendations(silent = false) {
        if (!silent) {
            document.getElementById('recommendList').innerHTML = '<div class="loading"><div class="spinner"></div><p>正在获取最新基金数据...</p></div>';
        }
        try {
            const type = document.getElementById('fundTypeFilter').value;
            const result = await ApiService.getRankings(type, 1, 'zzf');
            if (result.data && result.data.length > 0) {
                this.funds = result.data;
                this.renderRecommendations();
                this.updateStatus(true);
                document.getElementById('updateTime').textContent = '更新: ' + new Date().toLocaleTimeString('zh-CN');
            } else {
                throw new Error('未获取到数据');
            }
        } catch (e) {
            if (!silent) {
                document.getElementById('recommendList').innerHTML =
                    '<div class="empty-state"><div class="icon">⚠️</div><h3>数据获取失败</h3><p>' +
                    e.message + '</p><br><button class="btn btn-primary" onclick="UIController.loadRecommendations()">重新加载</button></div>';
            }
            this.updateStatus(false);
        }
    },

    renderRecommendations() {
        const container = document.getElementById('recommendList');
        const sortBy = document.getElementById('sortFilter').value;
        const type = document.getElementById('fundTypeFilter').value;

        let filtered = [...this.funds];

        // 按类型筛选 (服务端已筛选, 但本地再过滤一下)
        if (type !== 'all') {
            // 有些基金类型字段可能为空，保留显示
        }

        // 评分并排序
        let scored = filtered.map(f => {
            const analysis = AnalysisEngine.calcRecommendScore(f);
            return { ...f, _score: analysis.score, _reasons: analysis.reasons };
        });

        // 排序
        switch (sortBy) {
            case 'score': scored.sort((a, b) => b._score - a._score); break;
            case 'daily': scored.sort((a, b) => b.dailyReturn - a.dailyReturn); break;
            case 'weekly': scored.sort((a, b) => b.weeklyReturn - a.weeklyReturn); break;
            case 'monthly': scored.sort((a, b) => b.monthlyReturn - a.monthlyReturn); break;
        }

        // 限制显示数量
        scored = scored.slice(0, 50);

        if (scored.length === 0) {
            container.innerHTML = '<div class="empty-state"><div class="icon">🔍</div><h3>暂无数据</h3><p>当前筛选条件下没有找到基金</p></div>';
            return;
        }

        container.innerHTML = '<div class="fund-grid">' + scored.map(f => this.renderFundCard(f)).join('') + '</div>';
    },

    renderFundCard(f) {
        const isWatchlist = StorageService.isInWatchlist(f.code);
        const scoreClass = f._score >= 70 ? 'score-high' : (f._score >= 50 ? 'score-mid' : 'score-low');
        const dailyText = f.dailyReturn >= 0 ? '+' + f.dailyReturn.toFixed(2) + '%' : f.dailyReturn.toFixed(2) + '%';
        const weeklyText = f.weeklyReturn >= 0 ? '+' + f.weeklyReturn.toFixed(2) + '%' : f.weeklyReturn.toFixed(2) + '%';
        const monthlyText = f.monthlyReturn >= 0 ? '+' + f.monthlyReturn.toFixed(2) + '%' : f.monthlyReturn.toFixed(2) + '%';
        const dailyClass = f.dailyReturn >= 0 ? 'up' : 'down';
        const weeklyClass = f.weeklyReturn >= 0 ? 'up' : 'down';
        const monthlyClass = f.monthlyReturn >= 0 ? 'up' : 'down';

        const reasons = f._reasons && f._reasons.length > 0
            ? '<div class="reason-box">💡 ' + f._reasons.join('；') + '</div>' : '';

        return '<div class="fund-card">' +
            '<div class="score-badge ' + scoreClass + '">' + f._score + '</div>' +
            '<div class="card-header">' +
                '<div><div class="fund-name" onclick="UIController.showFundDetail(\'' + f.code + '\')">' + f.name + '</div>' +
                '<div class="fund-code">' + f.code + ' | ' + (f.fundType || '--') + (f.riskLevel ? ' | ' + f.riskLevel : '') + '</div></div>' +
                '<div class="card-actions">' +
                    '<button class="btn btn-sm ' + (isWatchlist ? 'btn-remove' : 'btn-add') + '" ' +
                        'onclick="UIController.toggleWatchlist(\'' + f.code + '\',\'' + f.name.replace(/'/g, "\\'") + '\',\'' + (f.fundType || '') + '\')">' +
                        (isWatchlist ? '移除自选' : '+ 加入自选') + '</button>' +
                '</div>' +
            '</div>' +
            '<div class="card-body">' +
                '<div class="metrics">' +
                    '<div class="metric"><div class="label">近1日</div><div class="value ' + dailyClass + '">' + dailyText + '</div></div>' +
                    '<div class="metric"><div class="label">近1周</div><div class="value ' + weeklyClass + '">' + weeklyText + '</div></div>' +
                    '<div class="metric"><div class="label">近1月</div><div class="value ' + monthlyClass + '">' + monthlyText + '</div></div>' +
                '</div>' +
                reasons +
            '</div></div>';
    },

    toggleWatchlist(code, name, fundType) {
        if (StorageService.isInWatchlist(code)) {
            StorageService.removeFromWatchlist(code);
            this.showToast('已移除自选: ' + name, 'info');
        } else {
            StorageService.addToWatchlist({ code, name, fundType });
            this.showToast('已加入自选: ' + name, 'success');
        }
        this.renderRecommendations();
        // 如果搜索结果显示中，刷新搜索结果
        if (document.getElementById('searchResults').style.display === 'block') {
            this.enrichSearchResults();
        }
        this.updateWatchlistBadge();
        this.updateAnalysisSelect();
    },

    // ============ 搜索功能 ============
    async searchFunds() {
        const input = document.getElementById('searchInput');
        const keyword = input.value.trim();
        if (!keyword) {
            this.showToast('请输入基金代码或名称', 'error');
            return;
        }

        const resultsDiv = document.getElementById('searchResults');
        resultsDiv.style.display = 'block';
        resultsDiv.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在搜索...</p></div>';

        document.getElementById('recommendFilterBar').style.display = 'none';
        document.getElementById('recommendList').style.display = 'none';
        document.getElementById('backToRecommendBtn').style.display = 'inline-flex';

        try {
            const result = await ApiService.search(keyword);
            if (result.data && result.data.length > 0) {
                this.searchResultsData = result.data;
                await this.enrichSearchResults();
            } else {
                resultsDiv.innerHTML = '<div class="empty-state"><div class="icon">🔍</div><h3>未找到相关基金</h3><p>尝试使用基金代码或名称中的关键词搜索，如 "白酒"、"沪深300"、"000001"</p></div>';
            }
        } catch (e) {
            resultsDiv.innerHTML = '<div class="empty-state"><div class="icon">⚠️</div><h3>搜索失败</h3><p>' + e.message + '</p></div>';
        }
    },

    async enrichSearchResults() {
        const resultsDiv = document.getElementById('searchResults');
        const codes = this.searchResultsData.map(f => f.code);

        let navMap = {};
        try {
            const navResult = await ApiService.batchNav(codes);
            if (navResult.data) {
                navResult.data.forEach(n => { navMap[n.code] = n; });
            }
        } catch {}

        const enriched = this.searchResultsData.map(f => {
            const nav = navMap[f.code] || {};
            const estChange = nav.estimatedChange;
            const changeText = estChange !== undefined && estChange !== null
                ? (estChange >= 0 ? '+' + estChange.toFixed(2) + '%' : estChange.toFixed(2) + '%') : '--';
            const changeClass = estChange >= 0 ? 'up' : 'down';
            return {
                code: f.code,
                name: f.name,
                abbr: f.abbr,
                typeName: f.fundType || f.type || '--',
                estChange: estChange,
                changeText: changeText,
                changeClass: changeClass,
                estimatedNav: nav.estimatedNav
            };
        });

        resultsDiv.innerHTML =
            '<div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' +
            '<span style="font-size:14px;color:var(--text-secondary)">找到 <strong style="color:var(--accent-blue)">' +
            enriched.length + '</strong> 只相关基金</span>' +
            '</div>' +
            '<div class="fund-grid">' + enriched.map(f => this.renderSearchCard(f)).join('') + '</div>';
    },

    renderSearchCard(f) {
        const isWatchlist = StorageService.isInWatchlist(f.code);
        const safeName = f.name.replace(/'/g, "\\'");
        const safeCode = f.code.replace(/'/g, "\\'");
        const safeType = (f.typeName || '').replace(/'/g, "\\'");

        return '<div class="fund-card">' +
            '<div class="card-header">' +
                '<div>' +
                    '<div class="fund-name" onclick="UIController.searchAnalyzeFund(\'' + safeCode + '\',\'' + safeName + '\')">' + f.name + '</div>' +
                    '<div class="fund-code">' + f.code + ' | ' + f.typeName + '</div>' +
                '</div>' +
                '<div class="card-actions">' +
                    '<button class="btn btn-sm btn-analysis" onclick="UIController.searchAnalyzeFund(\'' + safeCode + '\',\'' + safeName + '\')">分析</button>' +
                    '<button class="btn btn-sm ' + (isWatchlist ? 'btn-remove' : 'btn-add') + '" ' +
                    'onclick="UIController.searchToggleWatchlist(\'' + safeCode + '\',\'' + safeName + '\',\'' + safeType + '\')">' +
                    (isWatchlist ? '移除自选' : '+ 加入自选') + '</button>' +
                '</div>' +
            '</div>' +
            (f.estimatedNav ? '<div class="card-body"><div class="metrics">' +
                '<div class="metric"><div class="label">实时估值</div><div class="value">' + (f.estimatedNav ? f.estimatedNav.toFixed(4) : '--') + '</div></div>' +
                '<div class="metric"><div class="label">日涨跌幅</div><div class="value ' + f.changeClass + '">' + f.changeText + '</div></div>' +
            '</div></div>' : '') +
        '</div>';
    },

    searchToggleWatchlist(code, name, fundType) {
        if (StorageService.isInWatchlist(code)) {
            StorageService.removeFromWatchlist(code);
            this.showToast('已移除自选: ' + name, 'info');
        } else {
            StorageService.addToWatchlist({ code, name, fundType });
            this.showToast('已加入自选: ' + name, 'success');
        }
        if (this.searchResultsData) {
            this.enrichSearchResults();
        }
        this.updateWatchlistBadge();
        this.updateAnalysisSelect();
    },

    searchAnalyzeFund(code, name) {
        const select = document.getElementById('analysisFundSelect');
        const exists = [...select.options].some(o => o.value === code);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = code;
            opt.textContent = name + ' (' + code + ')';
            select.appendChild(opt);
        }
        select.value = code;
        document.querySelector('[data-tab="analysis"]').click();
        this.runAnalysis();
    },

    backToRecommend() {
        document.getElementById('searchResults').style.display = 'none';
        document.getElementById('searchResults').innerHTML = '';
        document.getElementById('backToRecommendBtn').style.display = 'none';
        document.getElementById('recommendFilterBar').style.display = 'flex';
        document.getElementById('recommendList').style.display = 'block';
        document.getElementById('searchInput').value = '';
        this.searchResultsData = null;
    },

    updateWatchlistBadge() {
        const count = StorageService.getWatchlist().length;
        const badge = document.getElementById('watchlistCount');
        if (count > 0) {
            badge.textContent = count;
            badge.style.display = 'inline';
        } else {
            badge.style.display = 'none';
        }
    },

    async loadWatchlist(silent = false) {
        const container = document.getElementById('watchlistContent');
        const list = StorageService.getWatchlist();

        if (list.length === 0) {
            container.innerHTML = '<div class="empty-state"><div class="icon">❤️</div><h3>还没有自选基金</h3><p>在"基金推荐"页面点击"加入自选"添加你关注的基金</p></div>';
            return;
        }

        if (!silent) {
            container.innerHTML = '<div class="loading"><div class="spinner"></div><p>获取实时估值中...</p></div>';
        }

        try {
            const codes = list.map(f => f.code);
            const result = await ApiService.batchNav(codes);
            const navData = result.data || [];

            // 合并数据
            this.watchlistData = list.map(f => {
                const nav = navData.find(n => n.code === f.code) || {};
                return { ...f, ...nav };
            });

            this.renderWatchlist();

            // 更新状态
            this.updateStatus(true);
            const timeText = navData.length > 0 && navData[0].estimateTime
                ? '估值时间: ' + navData[0].estimateTime : '';
            document.getElementById('updateTime').textContent = '更新: ' + new Date().toLocaleTimeString('zh-CN') + ' ' + timeText;
        } catch (e) {
            if (!silent) {
                container.innerHTML = '<div class="empty-state"><div class="icon">⚠️</div><h3>获取估值失败</h3><p>' +
                    e.message + '</p><br><button class="btn btn-primary" onclick="UIController.loadWatchlist()">重试</button></div>';
            }
        }
    },

    renderWatchlist() {
        const container = document.getElementById('watchlistContent');

        if (this.watchlistData.length === 0) {
            container.innerHTML = '<div class="loading"><div class="spinner"></div><p>暂无数据</p></div>';
            return;
        }

        // 对每个基金进行分析
        const rows = this.watchlistData.map(f => {
            const change = f.estimatedChange;
            const changeText = change !== undefined && change !== null
                ? (change >= 0 ? '+' + change.toFixed(2) + '%' : change.toFixed(2) + '%') : '--';
            const changeClass = change >= 0 ? 'up' : 'down';
            const navText = f.estimatedNav ? f.estimatedNav.toFixed(4) : (f.unitNav ? f.unitNav.toFixed(4) : '--');

            return '<tr>' +
                '<td><a class="fund-name-link" onclick="UIController.showFundDetail(\'' + f.code + '\')">' + f.name + '</a><br><span style="font-size:11px;color:var(--text-muted)">' + f.code + '</span></td>' +
                '<td style="font-weight:600;font-size:15px;">' + navText + '</td>' +
                '<td class="' + changeClass + '" style="font-weight:600;font-size:15px;">' + changeText + '</td>' +
                '<td style="display:flex;gap:4px;">' +
                    '<button class="btn btn-sm btn-analysis" onclick="UIController.showDailyAdvice(\'' + f.code + '\')" title="查看基金诊断报告">诊断</button>' +
                    '<button class="btn btn-sm btn-remove" onclick="UIController.removeFromWatchlist(\'' + f.code + '\')">移除</button>' +
                '</td>' +
            '</tr>';
        }).join('');

        container.innerHTML =
            '<div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' +
            '<span style="font-size:13px;color:var(--text-secondary)">点击"诊断"按钮获取基金综合诊断报告（基于长期趋势+晨星5P框架）</span>' +
            '<span style="font-size:12px;color:var(--text-muted)">数据来源: 天天基金</span>' +
            '</div>' +
            '<div id="dailyAdviceContainer" style="margin-bottom:16px;display:none;"></div>' +
            '<div style="overflow-x:auto"><table class="watchlist-table">' +
            '<thead><tr>' +
                '<th style="min-width:160px">基金名称</th>' +
                '<th>最新净值</th>' +
                '<th>日涨跌幅</th>' +
                '<th style="min-width:110px">操作</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    },
    // ============ 基金诊断报告（替代原每日买卖建议）===========
    async showDailyAdvice(code) {
        const container = document.getElementById('dailyAdviceContainer');
        container.style.display = 'block';
        container.innerHTML = '<div class="loading" style="padding:30px;"><div class="spinner"></div><p>正在获取数据并生成基金诊断报告...</p></div>';
        container.scrollIntoView({ behavior: 'smooth', block: 'start' });
        const list = StorageService.getWatchlist();
        const fund = list.find(f => f.code === code);
        const fundName = fund ? fund.name : code;
        try {
            const [histResult, detailResult] = await Promise.all([
                ApiService.getHistory(code, 120),
                ApiService.getFundDetail(code)
            ]);
            if (!histResult.data || histResult.data.length < 20) {
                container.innerHTML = '<div class="advice-card"><div class="advice-header"><span>'+fundName+' ('+code+')</span><button class="btn btn-sm btn-outline" onclick="UIController.closeDailyAdvice()">关闭</button></div><div class="empty-state" style="padding:20px;"><p>历史数据不足，至少需要20个交易日数据才能生成有意义的评估</p></div></div>';
                return;
            }
            // 5P分析
            let fivePResult = null;
            if (detailResult && detailResult.success && detailResult.data) {
                fivePResult = FivePAnalyzer.analyzeAll(detailResult.data, histResult.data);
            }
            const fundResult = AnalysisEngine.generateFundAssessment(histResult.data, fund, fivePResult);
            window._dailyAdviceCode = code;
            window._dailyAdviceName = fundName;
            window._fivePResult = fivePResult;
            container.innerHTML = this.renderFundAssessment(fundResult, fundName, code);
            // 如果有5P数据，绘制雷达图
            if (fivePResult && fivePResult.dims) {
                setTimeout(() => {
                    FivePVisualizer.drawRadar('fivep-radar-advice', fivePResult.dims, fivePResult.total);
                }, 150);
            }
        } catch (e) {
            container.innerHTML = '<div class="advice-card"><div class="advice-header"><span>'+fundName+' ('+code+')</span><button class="btn btn-sm btn-outline" onclick="UIController.closeDailyAdvice()">关闭</button></div><div class="empty-state" style="padding:20px;"><p>获取数据失败: '+e.message+'</p></div></div>';
        }
    },

    renderFundAssessment(result, fundName, code) {
        const plan = result.fundPlan;
        if (!plan) {
            return '<div class="advice-card"><div class="advice-header"><span>'+fundName+' ('+code+')</span><button class="btn btn-sm btn-outline" onclick="UIController.closeDailyAdvice()">关闭</button></div><div class="empty-state" style="padding:20px;"><p>数据不足，无法生成评估</p></div></div>';
        }

        // 评级颜色映射
        const ratingColors = {
            'excellent': 'var(--color-up)',
            'good': 'var(--accent-blue)',
            'fair': 'var(--hold-color)',
            'watch': 'var(--accent-gold)',
            'poor': 'var(--color-down)',
            'insufficient': 'var(--text-muted)'
        };
        const ratingColor = ratingColors[plan.rating] || 'var(--text-muted)';
        const reasonHtml = plan.reasons.map(r => '<li>'+r+'</li>').join('');

        // 5P显示
        let fivePHtml = '';
        if (plan.fiveP) {
            const fp = plan.fiveP;
            const dims = fp.dims;
            fivePHtml = '<div class="fivep-section">' +
                '<div class="fivep-header">📊 晨星5P综合评级 <span class="fivep-rating-badge">'+fp.rating+'</span></div>' +
                '<div class="fivep-content">' +
                    '<div class="fivep-radar-col">' +
                        '<canvas id="fivep-radar-advice" style="width:100%;max-width:300px;height:300px;"></canvas>' +
                    '</div>' +
                    '<div class="fivep-dims-col">' +
                        '<div class="fivep-dims-list">' +
                            Object.values(dims).map(d => {
                                const barW = Math.max(4, (d.score/100)*100);
                                const barColor = d.score>=70?'var(--color-up)':d.score>=50?'var(--hold-color)':'var(--color-down)';
                                return '<div class="fivep-dim-item">' +
                                    '<div class="fivep-dim-header"><span class="fivep-dim-name" style="color:'+d.color+'">'+d.nameCN+'</span><span class="fivep-dim-score">'+d.score+'分</span></div>' +
                                    '<div class="fivep-bar-bg"><div class="fivep-bar-fill" style="width:'+barW+'%;background:'+barColor+'"></div></div>' +
                                '</div>';
                            }).join('')
                        '</div>' +
                        '<div class="fivep-conclusion">'+fp.conclusion+'</div>' +
                    '</div>' +
                '</div>' +
            '</div>';
        }

        // 关注信号列表
        const watchHtml = plan.watchSignals && plan.watchSignals.length > 0
            ? '<div class="advice-reason-section"><div class="advice-reason-title">需要关注的信号</div>' +
              '<ul class="advice-reason-list">' + plan.watchSignals.map(s => '<li>⚠️ ' + s + '</li>').join('') + '</ul></div>'
            : '';

        return '<div class="advice-card">' +
            '<div class="advice-header"><div><span class="advice-title">基金诊断报告</span><span class="advice-date">'+plan.date+'</span></div>' +
            '<div style="display:flex;gap:8px;"><button class="btn btn-sm btn-primary" onclick="UIController.runAdviceAnalysis(\''+code+'\')">详细分析</button>' +
            '<button class="btn btn-sm btn-outline" onclick="UIController.closeDailyAdvice()">关闭</button></div></div>' +
            '<div class="advice-summary"><div class="advice-fund-info">'+fundName+' ('+code+')</div></div>' +

            '<div class="advice-signal-row">' +
                '<div class="advice-signal-box" style="border-color:'+ratingColor+'"><div class="advice-signal-label">基金评级</div><div class="advice-signal-value" style="color:'+ratingColor+';font-size:18px;">'+plan.ratingText+'</div></div>' +
                '<div class="advice-signal-box"><div class="advice-signal-label">健康评分</div><div class="advice-signal-value" style="color:'+ratingColor+'">'+plan.score+'/100</div></div>' +
                '<div class="advice-signal-box"><div class="advice-signal-label">策略建议</div><div class="advice-signal-value" style="font-size:15px;color:var(--accent-blue);">'+(plan.rating==='excellent'?'长期持有':plan.rating==='good'?'定投持有':plan.rating==='fair'?'谨慎持有':'关注置换')+'</div></div>' +
                '<div class="advice-signal-box"><div class="advice-signal-label">建议持有期</div><div class="advice-signal-value" style="font-size:15px;">'+plan.holdHorizon+'</div></div>' +
            '</div>' +

            '<div class="advice-grid">' +
                '<div class="advice-grid-item"><div class="ag-label">年化收益率</div><div class="ag-value">'+(plan.details.annReturn||'--')+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">年化波动率</div><div class="ag-value">'+(plan.details.volatility||'--')+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">最大回撤</div><div class="ag-value down">'+(plan.details.maxDrawdown||'--')+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">夏普比率</div><div class="ag-value">'+(plan.details.sharpe||'--')+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">趋势方向</div><div class="ag-value">'+(plan.details.trendDir||'--')+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">回撤恢复</div><div class="ag-value">'+(plan.details.recoveryDays||'--')+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">MA20</div><div class="ag-value">'+(plan.details.ma20||'--')+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">MA60</div><div class="ag-value">'+(plan.details.ma60||'--')+'</div></div>' +
            '</div>' +

            // 定投策略
            '<div class="advice-reason-section" style="border-left-color:var(--accent-blue);">' +
                '<div class="advice-reason-title">定投策略建议</div>' +
                '<p style="font-size:14px;color:var(--text-primary);line-height:1.8;">💰 ' + plan.dcaAdvice + '</p>' +
            '</div>' +

            '<div class="advice-reason-section" style="border-left-color:var(--accent-gold);">' +
                '<div class="advice-reason-title">操作建议</div>' +
                '<p style="font-size:14px;color:var(--text-primary);line-height:1.8;">📋 ' + plan.actionAdvice + '</p>' +
            '</div>' +

            // 5P分析区域
            fivePHtml +

            // 关注信号
            watchHtml +

            '<div class="advice-reason-section"><div class="advice-reason-title">诊断依据</div><ol class="advice-reason-list">'+reasonHtml+'</ol></div>' +

            '<div class="advice-risk-note">⚠️ 以上诊断基于基金历史数据及晨星5P框架分析，仅供参考，不构成投资建议。基金有风险，投资需谨慎。过往业绩不代表未来表现。</div>' +
        '</div>';
    },

    async runAdviceAnalysis(code) {
        const select = document.getElementById('analysisFundSelect');
        const exists = [...select.options].some(o => o.value === code);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = code;
            opt.textContent = (window._dailyAdviceName || code) + ' (' + code + ')';
            select.appendChild(opt);
        }
        select.value = code;
        document.querySelector('[data-tab="analysis"]').click();
        this.runAnalysis();
    },

    closeDailyAdvice() {
        const container = document.getElementById('dailyAdviceContainer');
        container.style.display = 'none';
        container.innerHTML = '';
    },

    // ============ 5P排行榜 ============
    async loadRanking() {
        const container = document.getElementById('rankingResult');
        if (!container) return;
        container.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在获取数据并计算5P评分排名...</p></div>';

        try {
            const type = document.getElementById('rankingTypeFilter').value;
            const result = await ApiService.getRankings(type, 1, 'zzf', 80);
            if (!result.data || result.data.length === 0) {
                container.innerHTML = '<div class="empty-state"><div class="icon">🔍</div><h3>暂无数据</h3><p>当前筛选条件下没有找到基金</p></div>';
                return;
            }

            const allFunds = result.data;

            // 预评分: 用收益数据快速过滤出候选
            const prelimScored = allFunds.map(f => ({
                ...f,
                _prelim: AnalysisEngine.calcRecommendScore(f).score
            })).sort((a, b) => b._prelim - a._prelim);

            // 取前20个进行详细5P分析
            const candidates = prelimScored.slice(0, 20);

            // 并行获取详细数据 (5个一批)
            const fivePResults = {};
            const batchSize = 5;
            for (let i = 0; i < candidates.length; i += batchSize) {
                const batch = candidates.slice(i, i + batchSize);
                const promises = batch.map(async (f) => {
                    try {
                        const [histRes, detailRes] = await Promise.all([
                            ApiService.getHistory(f.code, 90),
                            ApiService.getFundDetail(f.code)
                        ]);
                        if (histRes.data && histRes.data.length >= 5 && detailRes.success && detailRes.data) {
                            const fp = FivePAnalyzer.analyzeAll(detailRes.data, histRes.data);
                            fivePResults[f.code] = {
                                ...fp,
                                name: f.name,
                                fundType: f.fundType || '',
                                dailyReturn: f.dailyReturn,
                                weeklyReturn: f.weeklyReturn,
                                monthlyReturn: f.monthlyReturn,
                                company: detailRes.data.company || '',
                                manager: detailRes.data.manager || ''
                            };
                        } else {
                            // 数据不足时用预评分填充
                            fivePResults[f.code] = {
                                total: Math.round(f._prelim * 0.6 + 20),
                                stars: 3, rating: '三星', starText: '★★★☆☆',
                                dims: null,
                                name: f.name, fundType: f.fundType || '',
                                dailyReturn: f.dailyReturn,
                                weeklyReturn: f.weeklyReturn,
                                monthlyReturn: f.monthlyReturn
                            };
                        }
                    } catch {
                        fivePResults[f.code] = {
                            total: Math.round(f._prelim * 0.6 + 15),
                            stars: 2, rating: '两星', starText: '★★☆☆☆',
                            dims: null,
                            name: f.name, fundType: f.fundType || '',
                            dailyReturn: f.dailyReturn,
                            weeklyReturn: f.weeklyReturn,
                            monthlyReturn: f.monthlyReturn
                        };
                    }
                });
                await Promise.all(promises);
                // 更新进度
                const progress = Math.min(100, Math.round((i + batchSize) / candidates.length * 100));
                container.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在计算5P评分... ' + progress + '%</p></div>';
            }

            this._rankingCache = fivePResults;
            this.renderRanking(candidates, fivePResults);
        } catch (e) {
            container.innerHTML = '<div class="empty-state"><div class="icon">⚠️</div><h3>获取排名失败</h3><p>' + e.message + '</p></div>';
        }
    },

    renderRanking(candidates, fivePResults) {
        const container = document.getElementById('rankingResult');
        if (!container) return;

        // 按5P总分排序
        const ranked = candidates
            .map(f => ({
                ...f,
                _5p: fivePResults[f.code]
            }))
            .filter(f => f._5p)
            .sort((a, b) => b._5p.total - a._5p.total);

        if (ranked.length === 0) {
            container.innerHTML = '<div class="empty-state"><div class="icon">🔍</div><h3>暂无排名数据</h3></div>';
            return;
        }

        // 星级显示
        const starDisplay = (s) => {
            if (s >= 90) return '<span class="star-rating" style="color:#f39c12;">★★★★★</span><span class="star-label">五星</span>';
            if (s >= 80) return '<span class="star-rating" style="color:#f39c12;">★★★★½</span><span class="star-label">四星半</span>';
            if (s >= 70) return '<span class="star-rating" style="color:#f39c12;">★★★★☆</span><span class="star-label">四星</span>';
            if (s >= 60) return '<span class="star-rating" style="color:#f39c12;">★★★½</span><span class="star-label">三星半</span>';
            if (s >= 50) return '<span class="star-rating" style="color:#e67e22;">★★★☆☆</span><span class="star-label">三星</span>';
            if (s >= 40) return '<span class="star-rating" style="color:#95a5a6;">★★☆☆☆</span><span class="star-label">两星</span>';
            return '<span class="star-rating" style="color:#95a5a6;">★☆☆☆☆</span><span class="star-label">一星</span>';
        };

        const rows = ranked.map((f, idx) => {
            const fp = f._5p;
            const dims = fp.dims;
            const scoreClass = fp.total >= 70 ? 'score-high' : (fp.total >= 50 ? 'score-mid' : 'score-low');

            // 维度小条
            let dimBars = '';
            if (dims) {
                dimBars = Object.values(dims).map(d =>
                    '<div class="rank-dim-mini"><span class="rank-dim-dot" style="background:'+d.color+'"></span>' +
                    '<span class="rank-dim-bar-bg"><span class="rank-dim-bar-fill" style="width:'+Math.max(4, d.score)+'%;background:'+d.color+'"></span></span>' +
                    '<span class="rank-dim-val">'+d.score+'</span></div>'
                ).join('');
            }

            const retClass = f.weeklyReturn >= 0 ? 'up' : 'down';
            const retText = f.weeklyReturn >= 0 ? '+' + f.weeklyReturn.toFixed(2) + '%' : f.weeklyReturn.toFixed(2) + '%';
            const isWatchlist = StorageService.isInWatchlist(f.code);
            const safeName = (f.name || '').replace(/'/g, "\\'");
            const safeCode = f.code.replace(/'/g, "\\'");

            return '<tr class="rank-row">' +
                '<td class="rank-pos"><span class="rank-num rank-num-' + (idx < 3 ? 'top' : 'normal') + '">' + (idx + 1) + '</span></td>' +
                '<td class="rank-fund">' +
                    '<div class="rank-fund-name" onclick="UIController.searchAnalyzeFund(\'' + safeCode + '\',\'' + safeName + '\')">' + f.name + '</div>' +
                    '<div class="rank-fund-code">' + f.code + (fp.company ? ' | ' + fp.company.replace('基金管理有限公司','') : '') + '</div>' +
                '</td>' +
                '<td><span class="score-badge-sm ' + scoreClass + '">' + fp.total + '</span></td>' +
                '<td class="rank-stars">' + starDisplay(fp.total) + '</td>' +
                '<td>' + (fp.manager || '--') + '</td>' +
                '<td class="' + retClass + '">' + retText + '</td>' +
                '<td class="rank-dims">' + dimBars + '</td>' +
                '<td><button class="btn btn-sm ' + (isWatchlist ? 'btn-remove' : 'btn-add') + '" ' +
                    'onclick="UIController.toggleWatchlist(\'' + safeCode + '\',\'' + safeName + '\',\'' + (f.fundType || '') + '\')">' +
                    (isWatchlist ? '已加' : '+ 自选') + '</button></td>' +
            '</tr>';
        }).join('');

        container.innerHTML =
            '<div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' +
            '<span style="font-size:13px;color:var(--text-secondary)">基于晨星5P框架，共分析 <strong style="color:var(--accent-blue)">' + ranked.length + '</strong> 只基金</span>' +
            '<span style="font-size:11px;color:var(--text-muted)">数据来源: 天天基金 | 评分仅供参考</span></div>' +
            '<div style="overflow-x:auto"><table class="ranking-table">' +
            '<thead><tr>' +
                '<th>#</th>' +
                '<th style="min-width:180px">基金名称</th>' +
                '<th>5P分</th>' +
                '<th style="min-width:80px">评级</th>' +
                '<th>经理</th>' +
                '<th>近1周</th>' +
                '<th style="min-width:160px">5P各维度</th>' +
                '<th style="min-width:60px">操作</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    },

    // ============ 短线信号系统（基于自选基金） ============
    // 市场状态是闸门：空头市场时所有买入信号被否决
    // 扫描用户自选基金列表，为每只基金生成短线买卖信号

    // 多级基准数据获取：自动判断市场状态
    async _detectMarketRegime() {
        // 默认：未知状态
        const unknown = { regime: 'unknown', score: 50, description: '数据获取中', action: '请稍后重试', annVol: '--', ma20: '--', ma60: '--' };

        // 备选基准代码列表（按优先级）
        const benchCodes = [
            { code: '510300', name: '沪深300ETF' },
            { code: '000300', name: '沪深300指数' },
            { code: '110020', name: '沪深300ETF联接' },
            { code: '160706', name: '沪深300LOF' },
        ];

        // 第一轮：尝试获取基准历史数据
        for (const bc of benchCodes) {
            try {
                const result = await ApiService.getHistory(bc.code, 120);
                if (result.data && result.data.length >= 30) {
                    const regime = ShortTermTrader.detectMarketRegime(result.data);
                    regime.source = bc.name;
                    return regime;
                }
            } catch (e) { /* 继续下一个 */ }
        }

        // 第二轮：用天天基金排名数据推断市场状态（备选方案）
        try {
            const rankResult = await ApiService.getRankings('all', 1, 'zzf', 100);
            if (rankResult.data && rankResult.data.length >= 20) {
                // 用排名靠前的基金的整体表现来推断市场
                const funds = rankResult.data;
                let positiveCount = 0;
                let weeklyReturns = [];
                for (const f of funds) {
                    if (f.weeklyReturn !== undefined && f.weeklyReturn !== null) {
                        weeklyReturns.push(f.weeklyReturn);
                        if (f.weeklyReturn > 0) positiveCount++;
                    }
                }
                const total = weeklyReturns.length;
                const posRatio = positiveCount / total;
                const avgReturn = weeklyReturns.reduce((a, b) => a + b, 0) / total;

                // 市场判断逻辑
                let regime, score, desc, action;
                if (posRatio > 0.7 && avgReturn > 2) {
                    regime = 'bull'; score = 80; desc = '多头市场：大部分基金近1周为正收益，市场赚钱效应明显'; action = '积极做多';
                } else if (posRatio > 0.55 && avgReturn > 0.5) {
                    regime = 'bull-weak'; score = 65; desc = '偏多市场：超半数基金上涨，但力度一般'; action = '谨慎做多';
                } else if (posRatio > 0.45 && avgReturn > -0.5) {
                    regime = 'range'; score = 50; desc = '震荡市场：涨跌互现，方向不明'; action = '轻仓短线';
                } else if (posRatio > 0.3 || avgReturn > -2) {
                    regime = 'pullback'; score = 38; desc = '回调阶段：多数基金下跌，市场情绪偏弱'; action = '减仓防守';
                } else {
                    regime = 'bear'; score = 25; desc = '空头市场：大部分基金普跌，市场系统性风险'; action = '空仓观望';
                }

                return {
                    regime, score,
                    description: desc + '（基于排名数据估算）',
                    action, tempWarning: '⚠ 基准数据不可用',
                    annVol: (Math.abs(avgReturn) * 0.8).toFixed(1) + '%',
                    ma20: '--', ma60: '--'
                };
            }
        } catch (e) {}

        return unknown;
    },

    async runShortTermScan() {
        const container = document.getElementById('shortTermResult');
        if (!container) return;
        container.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在判断市场状态并扫描自选基金...</p></div>';
        try {
            let marketRegime = await this._detectMarketRegime();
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
                '<div style="font-size:13px;color:var(--text-secondary);padding:8px 0;">' + (marketRegime.description||'') + (marketRegime.tempWarning ? ' | <span style="color:var(--accent-gold)">' + marketRegime.tempWarning + '</span>' : '') + ' | 波动率: ' + (marketRegime.annVol||'--') + ' | 20日线: ' + (marketRegime.ma20||'--') + ' | 60日线: ' + (marketRegime.ma60||'--') + '</div>' +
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

    // ============ 持仓配比优化 ============    // ============ 持仓配比优化 ============
    togglePortfolioSettings() {
        const section = document.getElementById('portfolioSection');
        if (!section) return;
        this._portfolioOpen = !this._portfolioOpen;
        section.style.display = this._portfolioOpen ? 'block' : 'none';
        if (this._portfolioOpen) {
            this.renderPortfolioSettings();
        }
    },

    renderPortfolioSettings() {
        const section = document.getElementById('portfolioSection');
        const list = StorageService.getWatchlist();
        const savedAmount = StorageService.getSettings().portfolioAmount || 100000;

        if (list.length < 2) {
            section.innerHTML = '<div class="portfolio-card"><div class="portfolio-title">📊 持仓配比优化</div><div class="empty-state" style="padding:30px;"><p>请至少添加2只自选基金，以生成最优持仓配比</p></div></div>';
            return;
        }

        const savedRisk = StorageService.getSettings().portfolioRisk || '中等';

        section.innerHTML = '<div class="portfolio-card">' +
            '<div class="portfolio-title">📊 资产配置建议</div>' +
            '<div class="portfolio-desc">基于晨星5P评分 + 大类资产配置原则，为你的自选基金生成建议配置比例。核心原则：<strong>资产配置决定90%以上的投资回报</strong>。</div>' +
            '<div class="portfolio-input-row">' +
                '<label>账户总金额 (元)</label>' +
                '<input type="number" id="portfolioAmountInput" value="' + savedAmount + '" min="1000" step="10000" style="padding:8px 12px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:var(--radius-sm);color:var(--text-primary);font-size:15px;width:180px;outline:none;">' +
                '<label>风险偏好</label>' +
                '<select id="portfolioRiskSelect" style="padding:8px 12px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:var(--radius-sm);color:var(--text-primary);font-size:14px;outline:none;">' +
                    '<option value="保守"' + (savedRisk==='保守'?' selected':'') + '>保守（股20%+债50%）</option>' +
                    '<option value="稳健"' + (savedRisk==='稳健'?' selected':'') + '>稳健（股40%+债30%）</option>' +
                    '<option value="中等"' + (savedRisk==='中等'?' selected':'') + '>中等（股55%+债20%）</option>' +
                    '<option value="积极"' + (savedRisk==='积极'?' selected':'') + '>积极（股70%+债10%）</option>' +
                    '<option value="进取"' + (savedRisk==='进取'?' selected':'') + '>进取（股85%+债5%）</option>' +
                '</select>' +
                '<button class="btn btn-primary" id="calcPortfolioBtn" onclick="UIController.calcPortfolio()">生成建议</button>' +
            '</div>' +
            '<div id="portfolioResult"></div>' +
        '</div>';

        // 绑定回车
        const input = document.getElementById('portfolioAmountInput');
        if (input) {
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.calcPortfolio(); });
        }

        // 自动计算
        setTimeout(() => this.calcPortfolio(), 300);
    },

    async calcPortfolio() {
        const resultDiv = document.getElementById('portfolioResult');
        if (!resultDiv) return;
        resultDiv.innerHTML = '<div class="loading" style="padding:20px;"><div class="spinner" style="width:24px;height:24px;"></div><p>正在计算最优配比...</p></div>';

        const input = document.getElementById('portfolioAmountInput');
        const totalAmount = parseInt(input ? input.value : 100000) || 100000;
        const riskSelect = document.getElementById('portfolioRiskSelect');
        const riskLevel = riskSelect ? riskSelect.value : '中等';

        // 保存设置
        const settings = StorageService.getSettings();
        settings.portfolioAmount = totalAmount;
        settings.portfolioRisk = riskLevel;
        StorageService.saveSettings(settings);

        const list = StorageService.getWatchlist();
        if (list.length < 2) {
            resultDiv.innerHTML = '<div class="empty-state" style="padding:20px;"><p>至少需要2只自选基金</p></div>';
            return;
        }

        try {
            // 获取每只基金的5P评分
            const fivePResults = {};
            const batchSize = 3;

            for (let i = 0; i < list.length; i += batchSize) {
                const batch = list.slice(i, i + batchSize);
                const promises = batch.map(async (f) => {
                    try {
                        const [histRes, detailRes] = await Promise.all([
                            ApiService.getHistory(f.code, 90),
                            ApiService.getFundDetail(f.code)
                        ]);
                        if (histRes.data && histRes.data.length >= 5 && detailRes.success && detailRes.data) {
                            fivePResults[f.code] = FivePAnalyzer.analyzeAll(detailRes.data, histRes.data);
                        } else {
                            // 降级: 使用简易评分
                            fivePResults[f.code] = {
                                total: 55, stars: 3,
                                starText: '★★★☆☆', rating: '三星',
                                performanceMetrics: {},
                                dims: null
                            };
                        }
                    } catch {
                        fivePResults[f.code] = { total: 50, stars: 3, starText: '★★★☆☆', rating: '三星', performanceMetrics: {}, dims: null };
                    }
                });
                await Promise.all(promises);
            }

            // 调用优化器，传入风险偏好
            const allocation = PortfolioOptimizer.calcAllocation(list, fivePResults, totalAmount, riskLevel);

            if (!allocation || allocation.length === 0) {
                resultDiv.innerHTML = '<div class="empty-state" style="padding:20px;"><p>无法生成配比，请检查自选基金数据</p></div>';
                return;
            }

            this.renderPortfolioResult(resultDiv, allocation, totalAmount);
        } catch (e) {
            resultDiv.innerHTML = '<div class="empty-state" style="padding:20px;"><p>计算失败: ' + e.message + '</p></div>';
        }
    },

    renderPortfolioResult(container, allocation, totalAmount) {
        // 汇总统计
        const totalAlloc = allocation.reduce((s, i) => s + i.allocPct, 0);
        const totalAmt = allocation.reduce((s, i) => s + (i.amount || 0), 0);

        // 风格分布
        const highQuality = allocation.filter(i => i.fivePScore >= 70).length;
        const midQuality = allocation.filter(i => i.fivePScore >= 50 && i.fivePScore < 70).length;

        // 按类别统计
        const byCategory = {};
        for (const item of allocation) {
            const cat = item.category || '其他';
            if (!byCategory[cat]) byCategory[cat] = 0;
            byCategory[cat] += item.allocPct;
        }
        const catNames = {'equity':'股票型','bond':'债券型','hybrid':'混合型','index':'指数型','money':'货币型'};
        const catSummary = Object.entries(byCategory)
            .map(([k, v]) => '<span class="port-summary-item"><span class="port-summary-label">'+(catNames[k]||k)+'</span><span class="port-summary-value">'+v+'%</span></span>')
            .join('');

        const rows = allocation.map((item, idx) => {
            const pct = item.allocPct;
            const barW = Math.max(4, pct);
            const scoreClass = item.fivePScore >= 70 ? 'score-high' : (item.fivePScore >= 50 ? 'score-mid' : 'score-low');
            const amtStr = '¥' + (item.amount || 0).toLocaleString('zh-CN');
            const safeName = item.name.replace(/'/g, "\\'");

            // 维度迷你条（简化为5P总分标记）
            let dimStr = '';
            if (item.dims) {
                dimStr = Object.values(item.dims).map(d =>
                    '<span class="port-dim-dot" style="background:'+d.color+'" title="'+d.nameCN+':'+d.score+'分"></span>'
                ).join('');
            }
            const catLabel = catNames[item.category] || '--';

            return '<tr>' +
                '<td><span class="rank-num rank-num-' + (idx < 3 ? 'top' : 'normal') + '" style="width:22px;height:22px;font-size:11px;">' + (idx + 1) + '</span></td>' +
                '<td><div class="port-fund-name">' + item.name + '</div><div class="rank-fund-code">' + item.code + '</div></td>' +
                '<td><span style="font-size:12px;color:var(--text-muted)">' + catLabel + '</span></td>' +
                '<td><span class="score-badge-sm ' + scoreClass + '">' + item.fivePScore + '</span></td>' +
                '<td><div class="port-bar-bg"><div class="port-bar-fill" style="width:' + barW + '%"></div></div></td>' +
                '<td class="port-pct">' + pct + '%</td>' +
                '<td class="port-amt">' + amtStr + '</td>' +
                '<td class="port-dims">' + dimStr + '</td>' +
            '</tr>';
        }).join('');

        // 根据风险等级确定现金留存比例
        const riskSelect = document.getElementById('portfolioRiskSelect');
        const riskLevel = riskSelect ? riskSelect.value : '中等';
        const cashPct = riskLevel === '保守' ? 0.10 : riskLevel === '进取' ? 0.02 : 0.05;
        const cashReserve = Math.round(totalAmount * cashPct);
        const investAmount = totalAmount - cashReserve;

        container.innerHTML =
            '<div class="portfolio-result">' +
            '<div class="port-summary">' +
                catSummary +
                '<span class="port-summary-item"><span class="port-summary-label">基金数量</span><span class="port-summary-value">' + allocation.length + ' 只</span></span>' +
                '<span class="port-summary-item"><span class="port-summary-label">可投资金</span><span class="port-summary-value port-amt">¥' + investAmount.toLocaleString('zh-CN') + '</span></span>' +
                '<span class="port-summary-item"><span class="port-summary-label">留现金</span><span class="port-summary-value" style="color:var(--text-muted)">¥' + cashReserve.toLocaleString('zh-CN') + '</span></span>' +
            '</div>' +
            '<div style="overflow-x:auto"><table class="portfolio-table">' +
            '<thead><tr>' +
                '<th>#</th><th style="min-width:130px">基金</th><th>类型</th><th>5P分</th><th style="min-width:100px">配置比例</th><th>占比</th><th>金额</th><th>5P</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
            '<div class="port-note">' +
                '<p><strong>配置原则:</strong> 基于大类资产配置模型（' + riskLevel + '型：股债比按风险偏好设定），同类基金中优先选择5P评分高的基金。</p>' +
                '<p><strong>定投建议:</strong> 将总投资金额÷12，作为每月定投金额。按比例分配到各基金，每月自动定投。</p>' +
                '<p><strong>再平衡:</strong> 每半年检视一次配置比例，偏离超过10%时调整回目标比例。</p>' +
            '</div>' +
            '<div class="advice-risk-note">⚠️ 以上配比基于大类资产配置原则生成，仅供参考。基金有风险，投资需谨慎。</div>' +
        '</div>';
    },

    removeFromWatchlist(code) {
        StorageService.removeFromWatchlist(code);
        this.showToast('已从自选移除', 'info');
        this.loadWatchlist();
        this.updateWatchlistBadge();
        this.updateAnalysisSelect();
    },

    updateAnalysisSelect() {
        const select = document.getElementById('analysisFundSelect');
        const prevVal = select.value;
        const list = StorageService.getWatchlist();
        select.innerHTML = list.length === 0
            ? '<option value="">-- 请先添加自选基金 --</option>'
            : list.map(f => '<option value="' + f.code + '">' + f.name + ' (' + f.code + ')</option>');
        if (prevVal && [...select.options].some(o => o.value === prevVal)) {
            select.value = prevVal;
        }
    },

    async runAnalysis() {
        const code = document.getElementById('analysisFundSelect').value;
        if (!code) { this.showToast('请先选择要分析的基金', 'error'); return; }
        UIController._analysisCode = code;
        const resultDiv = document.getElementById('analysisResult');
        resultDiv.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在获取数据并进行5P综合分析...</p></div>';
        try {
            const [hr, detailResult] = await Promise.all([
                ApiService.getHistory(code, 120),
                ApiService.getFundDetail(code)
            ]);
            if (!hr.data || hr.data.length < 20) {
                resultDiv.innerHTML = '<div class="empty-state"><div class="icon">⚠️</div><h3>数据不足</h3><p>该基金的历史数据不足以进行分析（至少需要20个交易日）</p></div>';
                return;
            }
            // 5P分析
            let fivePResult = null;
            if (detailResult && detailResult.success && detailResult.data) {
                fivePResult = FivePAnalyzer.analyzeAll(detailResult.data, hr.data);
            }
            const dR = AnalysisEngine.generateFundAssessment(hr.data, null, fivePResult);
            const analysis = dR.assessment;
            const plan = dR.fundPlan;
            const list = StorageService.getWatchlist();
            const fund = list.find(f => f.code === code);
            const detailName = detailResult?.data?.fS_name || null;
            const fundName = fund ? fund.name : (detailName || code);

            // 评级映射
            const ratingColors = {
                'excellent': 'var(--color-up)',
                'good': 'var(--accent-blue)',
                'fair': 'var(--hold-color)',
                'watch': 'var(--accent-gold)',
                'poor': 'var(--color-down)',
                'insufficient': 'var(--text-muted)'
            };
            const ratingColor = ratingColors[analysis.rating] || 'var(--text-muted)';

            const details = analysis.details;
            const priceIsUp = details.annReturn && !details.annReturn.startsWith('-');

            // 生成指标项
            const metricsHtml = [
                {label:'年化收益',val:details.annReturn||'--',cls:priceIsUp?'up':'down'},
                {label:'年化波动率',val:details.volatility||'--',cls:''},
                {label:'最大回撤',val:details.maxDrawdown||'--',cls:'down'},
                {label:'夏普比率',val:details.sharpe||'--',cls:''},
                {label:'卡玛比率',val:details.calmar||'--',cls:''},
                {label:'趋势方向',val:details.trendDir||'--',cls:details.trendDir==='震荡上行'?'up':details.trendDir==='震荡下行'?'down':''},
                {label:'趋势强度',val:details.trendStrength||'--',cls:''},
                {label:'回撤恢复',val:details.recoveryDays||'--',cls:''},
                {label:'MA20',val:details.ma20||'--',cls:''},
                {label:'MA60',val:details.ma60||'--',cls:''},
                {label:'支撑位',val:details.support||'--',cls:'down'},
                {label:'压力位',val:details.resistance||'--',cls:'up'}
            ].map(m => '<div class="detail-item"><div class="label">'+m.label+'</div><div class="value '+(m.cls||'')+'">'+m.val+'</div></div>').join('');

            resultDiv.innerHTML = '<div class="analysis-panel">' +
                '<div class="analysis-header">' +
                    '<div><h3 style="font-size:18px;cursor:pointer;" onclick="UIController.showDailyAdvice(\''+code+'\')">'+fundName+' <span style="font-size:12px;color:var(--accent-blue);font-weight:400;">查看完整诊断 →</span></h3>' +
                    '<span style="font-size:13px;color:var(--text-muted)">'+code+'</span></div>' +
                    '<div><span class="signal-tag '+(analysis.rating==='excellent'||analysis.rating==='good'?'signal-buy':analysis.rating==='poor'?'signal-sell':'signal-hold')+'" style="font-size:16px;padding:6px 20px;background:none;border:2px solid '+ratingColor+';color:'+ratingColor+'">★ '+analysis.ratingText+'</span></div>' +
                '</div>' +
                // 评价摘要
                '<div style="background:var(--bg-secondary);border-radius:var(--radius-sm);padding:16px;margin-bottom:16px;border-left:3px solid '+ratingColor+';">' +
                    '<div style="font-size:14px;line-height:1.8;color:var(--text-secondary);">' +
                        '<strong style="color:var(--text-primary);">综合评分：'+analysis.score+'分</strong> — '+analysis.summary+
                    '</div>' +
                '</div>' +
                // 策略建议
                '<div class="action-advice-box">' +
                    '<div class="action-header" style="color:'+ratingColor+'">🎯 投资策略</div>' +
                    '<div class="action-main-row">' +
                        '<div class="action-box '+(analysis.rating==='excellent'||analysis.rating==='good'?'hold-box':analysis.rating==='poor'?'sell-box':'hold-box')+'">' +
                            '<div class="action-label">基金评级</div><div class="action-result" style="color:'+ratingColor+'">'+analysis.ratingText+'</div></div>' +
                        '<div class="action-box '+(analysis.rating==='excellent'||analysis.rating==='good'?'hold-box':analysis.rating==='poor'?'sell-box':'hold-box')+'">' +
                            '<div class="action-label">健康评分</div><div class="action-result" style="color:'+(analysis.score>=60?'var(--color-up)':analysis.score>=40?'var(--hold-color)':'var(--color-down)')+'">'+analysis.score+'/100</div></div>' +
                    '</div>' +
                    '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;padding:12px 16px;background:var(--bg-card);border-radius:var(--radius-sm);line-height:1.8;">' +
                        '<div><strong>📌 操作建议：</strong>'+plan.actionAdvice+'</div>' +
                        '<div style="margin-top:8px;"><strong>💰 定投策略：</strong>'+plan.dcaAdvice+'</div>' +
                        '<div style="margin-top:8px;"><strong>📅 建议持有期：</strong>'+analysis.holdHorizon+'</div>' +
                    '</div>' +
                '</div>' +

                // 净值走势图
                '<div class="chart-container">' +
                    '<div class="chart-title">📈 净值走势（MA20/MA60均线）</div>' +
                    '<canvas id="analysisChart_'+code+'" style="width:100%;height:200px;"></canvas>' +
                    '<div class="chart-legend">' +
                        '<span class="chart-legend-item"><span class="chart-legend-dot" style="background:'+(priceIsUp?'#e74c3c':'#27ae60')+'"></span>净值</span>' +
                        '<span class="chart-legend-item"><span class="chart-legend-dot" style="background:#2196F3"></span>MA20</span>' +
                        '<span class="chart-legend-item"><span class="chart-legend-dot" style="background:#9C27B0"></span>MA60</span>' +
                    '</div>' +
                '</div>' +

                // 分析理由
                '<div style="background:var(--bg-secondary);border-radius:var(--radius-sm);padding:16px;margin-bottom:20px;">' +
                    '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">💡 诊断理由</div>' +
                    '<ol style="margin:0;padding-left:20px;font-size:14px;line-height:2;color:var(--text-secondary);">'+
                        plan.reasons.map(r => '<li>'+r+'</li>').join('') +
                    '</ol>' +
                '</div>' +

                // 5P分析
                (fivePResult ? '<div class="fivep-section analysis-fivep">' +
                    '<div class="fivep-header">📊 晨星5P综合评级 <span class="fivep-rating-badge">'+fivePResult.rating+' '+fivePResult.starText+'</span> <span class="fivep-total-score" style="color:'+(fivePResult.total>=70?'var(--color-up)':fivePResult.total>=50?'var(--hold-color)':'var(--color-down)')+'">'+fivePResult.total+'分</span></div>' +
                    '<div class="fivep-conclusion-text">'+fivePResult.conclusion+'</div>' +
                    '<div class="fivep-content">' +
                        '<div class="fivep-radar-col">'+
                            '<canvas id="analysisFivePRadar" style="width:100%;max-width:260px;height:260px;"></canvas>'+
                        '</div>'+
                        '<div class="fivep-dims-col">'+
                            '<div class="fivep-dims-list">'+
                                Object.values(fivePResult.dims).map(d => {
                                    const barW = Math.max(4, (d.score/100)*100);
                                    const barColor = d.score>=70?'var(--color-up)':d.score>=50?'var(--hold-color)':'var(--color-down)';
                                    return '<div class="fivep-dim-item">'+
                                        '<div class="fivep-dim-header"><span class="fivep-dim-name" style="color:'+d.color+'">'+d.nameCN+'</span><span class="fivep-dim-score">'+d.score+'分</span></div>'+
                                        '<div class="fivep-bar-bg"><div class="fivep-bar-fill" style="width:'+barW+'%;background:'+barColor+'"></div></div>'+
                                        '<div class="fivep-dim-detail">'+d.details.slice(0,2).join('；')+'</div>'+
                                    '</div>';
                                }).join('')+
                            '</div>'+
                        '</div>'+
                    '</div>'+
                    (detailResult?.data ? '<div class="fivep-fund-info">'+
                        '<span>🏢 '+(detailResult.data.company||'--')+'</span>'+
                        '<span>👤 '+(detailResult.data.manager||'--')+'</span>'+
                        '<span>💰 规模'+(detailResult.data.fundSize!==null?detailResult.data.fundSize.toFixed(1)+'亿':'--')+'</span>'+
                        '<span>📅 '+(detailResult.data.establishDate||'--')+'成立</span>'+
                        '<span>📋 '+(detailResult.data.riskLevel||'--')+'</span>'+
                    '</div>' : '')+
                '</div>' : '') +

                // 关键指标详情
                '<h4 style="font-size:14px;color:var(--text-secondary);margin-bottom:12px;">📊 关键指标</h4>' +
                '<div class="detail-grid">' + metricsHtml + '</div>' +

                '<div style="margin-top:20px;padding:12px;background:rgba(243,156,18,0.1);border-radius:var(--radius-sm);font-size:12px;color:var(--accent-gold);">' +
                    '⚠️ 以上分析基于基金历史数据和晨星5P框架，仅供参考，不构成投资建议。基金有风险，投资需谨慎。过往业绩不代表未来表现。' +
                '</div>' +
            '</div>';

            setTimeout(function(){
                ChartRenderer.drawPriceChart('analysisChart_'+code, hr.data, analysis);
                if (fivePResult && fivePResult.dims) {
                    FivePVisualizer.drawRadar('analysisFivePRadar', fivePResult.dims, fivePResult.total);
                }
            }, 150);
        } catch (e) {
            resultDiv.innerHTML = '<div class="empty-state"><div class="icon">⚠️</div><h3>分析失败</h3><p>'+e.message+'</p></div>';
        }
    },

    showFundDetail(code) {
        // 切到分析tab并选择该基金
        document.querySelector('[data-tab="analysis"]').click();
        const select = document.getElementById('analysisFundSelect');
        if ([...select.options].some(o => o.value === code)) {
            select.value = code;
            this.runAnalysis();
        }
    },

    showToast(message, type = 'info') {
        // 移除旧toast
        document.querySelectorAll('.toast').forEach(t => t.remove());
        const toast = document.createElement('div');
        toast.className = 'toast ' + type;
        toast.textContent = message;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 3000);
    },

    updateStatus(online) {
        const dot = document.getElementById('statusDot');
        const text = document.getElementById('statusText');
        dot.className = 'status-dot ' + (online ? 'online' : 'offline');
        text.textContent = online ? '数据源已连接' : '数据源异常';
    }
};

// ============ Init ============
document.addEventListener('DOMContentLoaded', () => UIController.init());



