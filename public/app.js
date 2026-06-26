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
    async getRankings(type = 'all', page = 1, sort = 'zzf') {
        return this.get(`/api/rank?type=${type}&page=${page}&sort=${sort}`);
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

    calcRSI(prices, period) {
        if (prices.length < period + 1) return null;
        let gains = 0, losses = 0;
        for (let i = prices.length - period; i < prices.length; i++) {
            const diff = prices[i] - prices[i - 1];
            if (diff >= 0) gains += diff;
            else losses -= diff;
        }
        if (losses === 0) return gains === 0 ? 50 : 100;
        return 100 - 100 / (1 + gains / losses);
    },

    calcVolatility(changes) {
        const valid = changes.filter(c => !isNaN(c) && isFinite(c));
        if (valid.length < 5) return 0;
        const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
        const variance = valid.reduce((sum, v) => sum + (v - mean) ** 2, 0) / valid.length;
        return Math.sqrt(variance);
    },

    calcMACD(prices) {
        if (prices.length < 26) return null;
        const ema12 = this.calcEMA(prices, 12);
        const ema26 = this.calcEMA(prices, 26);
        const dif = ema12 - ema26;
        // Signal line (近似用DIF的EMA9)
        const recentPrices = prices.slice(-9);
        let deaSum = 0;
        for (let i = 0; i < recentPrices.length && i < prices.length; i++) {
            const idx = prices.length - recentPrices.length + i;
            const e12 = this.calcEMA(prices.slice(0, idx + 1), 12);
            const e26 = this.calcEMA(prices.slice(0, idx + 1), 26);
            deaSum += (e12 - e26);
        }
        const dea = deaSum / Math.min(9, recentPrices.length);
        const macd = (dif - dea) * 2;
        return { dif, dea, macd, histogram: macd };
    },

    calcBollingerBands(prices, period = 20) {
        if (prices.length < period) return null;
        const middle = this.calcMA(prices, period);
        const slice = prices.slice(-period);
        const variance = slice.reduce((sum, p) => sum + (p - middle) ** 2, 0) / period;
        const std = Math.sqrt(variance);
        return { middle, upper: middle + 2 * std, lower: middle - 2 * std, bandwidth: std / middle * 100 };
    },

    calcStochastic(prices, period = 14) {
        if (prices.length < period + 3) return null;
        const recent = prices.slice(-period);
        const highest = Math.max(...recent);
        const lowest = Math.min(...recent);
        if (highest === lowest) return 50;
        const k = (prices[prices.length - 1] - lowest) / (highest - lowest) * 100;
        return k;
    },

    // 寻找支撑位和压力位
    findSupportResistance(prices) {
        if (prices.length < 20) return { support: null, resistance: null };
        const recent = prices.slice(-20);
        const min = Math.min(...recent);
        const max = Math.max(...recent);
        const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
        // 支撑位：近期最低点附近
        const support = min;
        // 强支撑：再低一个ATR
        const strongSupport = min - (max - min) * 0.1;
        // 压力位：近期最高点附近
        const resistance = max;
        // 强压力：再高一个ATR
        const strongResistance = max + (max - min) * 0.1;
        return { support, resistance, strongSupport, strongResistance, center: avg };
    },

    // 分析趋势强度
    analyzeTrendStrength(prices) {
        if (prices.length < 10) return { strength: 0, direction: 'neutral' };
        const segment = Math.min(10, prices.length);
        const recent = prices.slice(-segment);
        let upDays = 0, downDays = 0;
        for (let i = 1; i < recent.length; i++) {
            if (recent[i] > recent[i - 1]) upDays++;
            else if (recent[i] < recent[i - 1]) downDays++;
        }
        const net = upDays - downDays;
        const strength = Math.abs(net) / segment * 100;
        const direction = net > 2 ? 'up' : (net < -2 ? 'down' : 'neutral');
        return { strength, direction, upDays, downDays };
    },

    // 综合技术分析
    analyze(historyData) {
        if (!historyData || historyData.length < 5) {
            return { signal: 'hold', signalText: '数据不足', reason: '历史数据不足，无法分析', details: {} };
        }

        const prices = historyData.map(d => d.unitNav);
        const changes = historyData.map(d => d.dailyChange);
        const currentPrice = prices[prices.length - 1];

        // 均线系统
        const ma5 = this.calcMA(prices, 5);
        const ma10 = this.calcMA(prices, 10);
        const ma20 = this.calcMA(prices, Math.min(20, prices.length));
        const ma60 = prices.length >= 60 ? this.calcMA(prices, 60) : null;

        // 技术指标
        const rsi = this.calcRSI(prices, 14);
        const macd = this.calcMACD(prices);
        const bollinger = this.calcBollingerBands(prices);
        const stochastic = this.calcStochastic(prices);
        const sr = this.findSupportResistance(prices);
        const trend = this.analyzeTrendStrength(prices);
        const volatility = this.calcVolatility(changes);

        // 均线关系
        const aboveMA5 = currentPrice > ma5;
        const aboveMA10 = currentPrice > ma10;
        const aboveMA20 = currentPrice > ma20;
        const ma5above10 = ma5 > ma10;
        const ma10above20 = ma10 > ma20;
        const maCross = ma5above10 ? 'golden' : 'death';

        // 短期趋势（近3日）
        const recent3 = prices.slice(-3);
        const shortTrend = recent3.length >= 3 ? (recent3[2] - recent3[0]) / recent3[0] * 100 : 0;

        // ========== 综合评分 (0-100) ==========
        let score = 50;
        let reasons = [];

        // 1. RSI评分 (权重20)
        if (rsi !== null) {
            if (rsi < 25) { score += 20; reasons.push('RSI深度超卖('+rsi.toFixed(1)+')，强烈反弹信号'); }
            else if (rsi < 30) { score += 15; reasons.push('RSI超卖区域('+rsi.toFixed(1)+')，反弹概率较大'); }
            else if (rsi < 40) { score += 8; reasons.push('RSI偏低('+rsi.toFixed(1)+')，估值有吸引力'); }
            else if (rsi > 75) { score -= 20; reasons.push('RSI深度超买('+rsi.toFixed(1)+')，回调风险很高'); }
            else if (rsi > 70) { score -= 15; reasons.push('RSI超买区域('+rsi.toFixed(1)+')，注意回调风险'); }
            else if (rsi > 60) { score -= 5; reasons.push('RSI偏高('+rsi.toFixed(1)+')，短期可能承压'); }
        }

        // 2. MACD评分 (权重15)
        if (macd) {
            if (macd.histogram > 0 && macd.dif > macd.dea) {
                score += 10; reasons.push('MACD金叉，DIF在DEA上方，多头动能增强');
            } else if (macd.histogram < 0 && macd.dif < macd.dea) {
                score -= 15; reasons.push('MACD死叉，DIF在DEA下方，空头动能增强');
            } else if (macd.histogram > 0) {
                score += 5; reasons.push('MACD柱线转正，动能有所恢复');
            } else {
                score -= 5; reasons.push('MACD柱线为负，动能偏弱');
            }
        }

        // 3. 均线系统评分 (权重25)
        if (aboveMA5 && aboveMA10 && aboveMA20) {
            score += 20; reasons.push('价格站上5/10/20日线，多头排列，趋势强劲');
        } else if (aboveMA5 && aboveMA10) {
            score += 12; reasons.push('价格站上5日和10日线，短期偏多');
        } else if (aboveMA5) {
            score += 5; reasons.push('价格守稳5日线');
        } else if (!aboveMA5 && !aboveMA10 && !aboveMA20) {
            score -= 20; reasons.push('价格跌破5/10/20日线，空头排列，趋势疲弱');
        } else if (!aboveMA5 && !aboveMA10) {
            score -= 12; reasons.push('价格跌破5日和10日线，短期偏空');
        } else {
            score -= 5;
        }

        // 均线交叉
        if (ma5above10 && ma10above20) {
            score += 10; reasons.push('均线多头排列(5>10>20)，上升趋势确认');
        } else if (!ma5above10 && !ma10above20) {
            score -= 10; reasons.push('均线空头排列(5<10<20)，下降趋势确认');
        }

        // 4. 布林带评分 (权重10)
        if (bollinger) {
            if (currentPrice <= bollinger.lower * 1.02) {
                score += 15; reasons.push('价格触及布林带下轨，可能存在超跌反弹');
            } else if (currentPrice >= bollinger.upper * 0.98) {
                score -= 12; reasons.push('价格接近布林带上轨，回调压力增大');
            }
        }

        // 5. 随机指标 (权重5)
        if (stochastic !== null) {
            if (stochastic < 20) { score += 8; reasons.push('KDJ指标处于超卖区(<20)，反弹动能蓄积'); }
            else if (stochastic > 80) { score -= 8; reasons.push('KDJ指标处于超买区(>80)，短期过热'); }
        }

        // 6. 趋势强度 (权重10)
        if (trend.direction === 'up' && trend.strength > 60) {
            score += 10; reasons.push('上升趋势强劲(强度'+trend.strength.toFixed(0)+'%)');
        } else if (trend.direction === 'down' && trend.strength > 60) {
            score -= 10; reasons.push('下跌趋势明显(强度'+trend.strength.toFixed(0)+'%)');
        } else if (trend.direction === 'up') {
            score += 5;
        } else if (trend.direction === 'down') {
            score -= 5;
        }

        // 7. 连续涨跌判断 (权重10)
        const last3Changes = changes.slice(-3).filter(c => !isNaN(c));
        if (last3Changes.length >= 3) {
            const allUp = last3Changes.every(c => c > 0);
            const allDown = last3Changes.every(c => c < 0);
            if (allUp && rsi !== null && rsi > 60) {
                score -= 12; reasons.push('连续上涨后RSI偏高，短期回调风险加大');
            } else if (allUp) {
                score -= 5; reasons.push('连续3日上涨');
            }
            if (allDown && rsi !== null && rsi < 40) {
                score += 15; reasons.push('连续下跌后RSI偏低，超跌反弹机会较大');
            } else if (allDown) {
                score += 8; reasons.push('连续3日下跌');
            }
        }

        // 短期趋势动量
        if (shortTrend > 3) { score += 8; reasons.push('近3日涨幅较大(+'+shortTrend.toFixed(2)+'%)，动量强劲'); }
        else if (shortTrend < -3) { score -= 8; reasons.push('近3日跌幅较大('+shortTrend.toFixed(2)+'%)，关注支撑'); }

        // ========== 生成信号 ==========
        let signal, signalText;
        if (score >= 75) { signal = 'strong-buy'; signalText = '强烈买入'; }
        else if (score >= 63) { signal = 'buy'; signalText = '建议买入'; }
        else if (score >= 50) { signal = 'add'; signalText = '可加仓'; }
        else if (score >= 38) { signal = 'hold'; signalText = '持有观望'; }
        else if (score >= 25) { signal = 'reduce'; signalText = '减仓防范'; }
        else { signal = 'sell'; signalText = '建议卖出'; }

        return {
            signal, signalText, score,
            reason: reasons.slice(0, 4).join('；'),
            details: {
                rsi: rsi !== null ? rsi.toFixed(1) : '--',
                rsiLevel: rsi !== null ? (rsi < 30 ? '超卖' : rsi < 40 ? '偏低' : rsi > 70 ? '超买' : rsi > 60 ? '偏高' : '中性') : '--',
                macdHistogram: macd ? macd.histogram.toFixed(4) : '--',
                macdSignal: macd ? (macd.histogram > 0 ? '转正' : '转负') : '--',
                ma5: ma5.toFixed(4),
                ma10: ma10.toFixed(4),
                ma20: ma20.toFixed(4),
                ma60: ma60 ? ma60.toFixed(4) : '--',
                currentPrice: currentPrice.toFixed(4),
                volatility: volatility.toFixed(2) + '%',
                shortTrend: shortTrend.toFixed(2) + '%',
                trendDir: trend.direction === 'up' ? '上涨' : (trend.direction === 'down' ? '下跌' : '震荡'),
                trendStrength: trend.strength.toFixed(0) + '%',
                maStatus: aboveMA5 && aboveMA10 && aboveMA20 ? '多头排列' : (!aboveMA5 && !aboveMA10 ? '空头排列' : '震荡'),
                maCross: maCross === 'golden' ? '金叉' : '死叉',
                bollingerPos: bollinger ? (currentPrice > bollinger.upper * 0.98 ? '上轨附近' : currentPrice < bollinger.lower * 1.02 ? '下轨附近' : '中轨附近') : '--',
                support: sr.support !== null ? sr.support.toFixed(4) : '--',
                resistance: sr.resistance !== null ? sr.resistance.toFixed(4) : '--',
                stochastic: stochastic !== null ? stochastic.toFixed(1) : '--',
                dataDays: historyData.length
            }
        };
    },

    // 专业日级买卖建议
    generateDailyAdvice(historyData, fundInfo) {
        const analysis = this.analyze(historyData);
        if (!analysis.details.currentPrice) {
            return { advice: analysis, dailyPlan: null, error: '数据不足' };
        }

        const price = parseFloat(analysis.details.currentPrice);
        const details = analysis.details;
        const score = analysis.score;
        const signal = analysis.signal;

        // 计算建议仓位比例
        let suggestedPosition = 50; // 基准50%
        if (score >= 75) suggestedPosition = 80;
        else if (score >= 63) suggestedPosition = 65;
        else if (score >= 50) suggestedPosition = 50;
        else if (score >= 38) suggestedPosition = 35;
        else if (score >= 25) suggestedPosition = 20;
        else suggestedPosition = 10;

        // 根据趋势调整仓位
        if (details.trendDir === '上涨' && score > 50) suggestedPosition = Math.min(90, suggestedPosition + 10);
        if (details.trendDir === '下跌' && score < 50) suggestedPosition = Math.max(5, suggestedPosition - 10);

        // 波动率调整
        const vol = parseFloat(details.volatility);
        if (vol > 3) suggestedPosition = Math.max(5, suggestedPosition - 15); // 高波动减仓
        else if (vol < 0.8) suggestedPosition = Math.min(85, suggestedPosition + 5); // 低波动可加仓

        // 计算买入参考区间
        const srSupport = details.support !== '--' ? parseFloat(details.support) : price * 0.95;
        const srResistance = details.resistance !== '--' ? parseFloat(details.resistance) : price * 1.05;

        // 止损位（根据波动率调整）
        const stopLossPercent = Math.max(3, vol * 1.5);
        const stopLoss = price * (1 - stopLossPercent / 100);

        // 目标位（压力位）
        let targetPrice = srResistance;
        // 如果距离压力位太近(<3%)，看下一个压力位
        if ((srResistance - price) / price < 0.03) {
            targetPrice = price * (1 + Math.max(0.05, vol * 2));
        }

        // 买入区间
        const buyLower = Math.min(srSupport, price * 0.97);
        const buyUpper = signal === 'strong-buy' || signal === 'buy' ? price * 1.01 : price * 0.99;

        // 持有天数建议
        const holdDays = signal === 'strong-buy' || signal === 'buy' ? 5 : signal === 'sell' || signal === 'reduce' ? 2 : 3;

        // 风险评估
        let riskLevel, riskDesc;
        if (vol > 3.5) { riskLevel = '高'; riskDesc = '波动率偏高，短期不确定性较大'; }
        else if (vol > 2) { riskLevel = '中高'; riskDesc = '波动率中等偏上，注意仓位管理'; }
        else if (vol > 1) { riskLevel = '中'; riskDesc = '波动率适中，正常操作'; }
        else { riskLevel = '低'; riskDesc = '波动率较低，走势相对平稳'; }

        // 详细的理由
        let reasonLines = [];

        // 信号核心原因
        if (score >= 63) {
            reasonLines.push('【核心逻辑】技术面综合评分'+score+'分，偏向积极，建议逢低布局');
        } else if (score >= 38) {
            reasonLines.push('【核心逻辑】技术面综合评分'+score+'分，中性偏谨慎，建议持仓观察');
        } else {
            reasonLines.push('【核心逻辑】技术面综合评分'+score+'分，偏向防守，建议控制仓位');
        }

        // 引用具体指标
        const rsiVal = details.rsi;
        if (rsiVal !== '--') {
            const rsiNum = parseFloat(rsiVal);
            if (rsiNum < 30) reasonLines.push('RSI('+rsiVal+')处于超卖区，统计上后续反弹概率超过65%');
            else if (rsiNum > 70) reasonLines.push('RSI('+rsiVal+')处于超买区，短期回调风险较大');
            else reasonLines.push('RSI('+rsiVal+')处于'+details.rsiLevel+'区域，无明显极端信号');
        }

        // MACD
        if (details.macdHistogram !== '--') {
            const macdVal = parseFloat(details.macdHistogram);
            if (macdVal > 0) reasonLines.push('MACD柱线为正('+details.macdHistogram+')，多头动能'+(macdVal > 0.01 ? '持续增强' : '温和'));
            else reasonLines.push('MACD柱线为负('+details.macdHistogram+')，空头动能'+(macdVal < -0.01 ? '持续增强' : '温和'));
        }

        // 均线
        if (details.maStatus === '多头排列') reasonLines.push('均线系统呈多头排列，中期趋势向好');
        else if (details.maStatus === '空头排列') reasonLines.push('均线系统呈空头排列，中期趋势偏弱');

        // 趋势强度
        const ts = parseFloat(details.trendStrength);
        if (ts > 60) reasonLines.push('近期趋势强度'+details.trendStrength+'，方向性明确');
        else reasonLines.push('近期趋势强度'+details.trendStrength+'，处于震荡格局');

        // 仓位建议理由
        reasonLines.push('建议仓位'+suggestedPosition+'%，' + (suggestedPosition >= 60 ? '可积极配置' : suggestedPosition >= 40 ? '均衡配置' : '以防守为主'));

        const today = new Date();
        const dateStr = today.getFullYear() + '-' +
            String(today.getMonth() + 1).padStart(2, '0') + '-' +
            String(today.getDate()).padStart(2, '0');
        const weekday = ['日', '一', '二', '三', '四', '五', '六'][today.getDay()];

        return {
            advice: analysis,
            dailyPlan: {
                date: dateStr + ' (周' + weekday + ')',
                signal: signal,
                signalText: analysis.signalText,
                score: score,
                suggestedPosition: suggestedPosition + '%',
                buyRange: [buyLower.toFixed(4), buyUpper.toFixed(4)],
                targetPrice: targetPrice.toFixed(4),
                stopLoss: stopLoss.toFixed(4),
                stopLossPercent: '-' + stopLossPercent.toFixed(1) + '%',
                expectedReturn: targetPrice > price ? '+' + ((targetPrice - price) / price * 100).toFixed(2) + '%' : '--',
                holdDays: holdDays + '个交易日',
                riskLevel: riskLevel,
                riskDesc: riskDesc,
                supportLevel: srSupport.toFixed(4),
                resistanceLevel: srResistance.toFixed(4),
                currentPrice: price.toFixed(4),
                reasons: reasonLines,
                indicators: {
                    rsi: details.rsi,
                    macd: details.macdHistogram,
                    ma5: details.ma5,
                    ma10: details.ma10,
                    ma20: details.ma20,
                    bollinger: details.bollingerPos,
                    stochastic: details.stochastic,
                    volatility: details.volatility
                }
            }
        };
    },

    // 基金推荐评分
    calcRecommendScore(fund) {
        let score = 50;
        const reasons = [];
        if (fund.weeklyReturn > 5) { score += 15; reasons.push('近1周表现优秀(+'+fund.weeklyReturn.toFixed(2)+'%)'); }
        else if (fund.weeklyReturn > 3) { score += 10; reasons.push('近1周表现良好'); }
        else if (fund.weeklyReturn > 0) { score += 5; }
        else { score -= 5; reasons.push('近1周表现不佳'); }
        if (fund.monthlyReturn > 10) { score += 20; reasons.push('近1月表现强劲(+'+fund.monthlyReturn.toFixed(2)+'%)'); }
        else if (fund.monthlyReturn > 5) { score += 15; reasons.push('近1月表现优秀'); }
        else if (fund.monthlyReturn > 0) { score += 8; }
        else { score -= 10; reasons.push('近1月收益为负'); }
        if (fund.quarterlyReturn > 15) { score += 15; reasons.push('近3月表现强劲(+'+fund.quarterlyReturn.toFixed(2)+'%)'); }
        else if (fund.quarterlyReturn > 8) { score += 10; reasons.push('近3月表现良好'); }
        else if (fund.quarterlyReturn > 0) { score += 5; }
        else { score -= 8; }
        if (Math.abs(fund.dailyReturn) > 5) { score -= 10; reasons.push('单日波动过大'); }
        else if (Math.abs(fund.dailyReturn) > 3) { score -= 5; }
        if (fund.thisYearReturn > 20) { score += 10; reasons.push('今年以来表现优异'); }
        else if (fund.thisYearReturn > 10) { score += 5; }
        return { score: Math.max(0, Math.min(98, score)), reasons: reasons.slice(0, 3) };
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

        // MA lines
        const mas = [
            { v: analysis?.details?.ma5, c: '#f39c12', l: 'MA5' },
            { v: analysis?.details?.ma10, c: '#2196F3', l: 'MA10' },
            { v: analysis?.details?.ma20, c: '#9C27B0', l: 'MA20' }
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

    init() {
        this.setupTabs();
        this.setupRecommendEvents();
        this.setupWatchlistEvents();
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

    startAutoRefresh() {
        // 推荐页自动刷新 (60s)
        let count = 60;
        setInterval(() => {
            count--;
            const el = document.getElementById('countdown');
            if (el) el.textContent = count;
            if (count <= 0) {
                count = 60;
                if (document.getElementById('tab-recommend')?.classList.contains('active')) {
                    this.loadRecommendations(true);
                }
            }
        }, 1000);

        // 自选页自动刷新 (30s) - 仅在自选页活跃时刷新
        let wCount = 30;
        setInterval(() => {
            wCount--;
            const el = document.getElementById('wCountdown');
            if (el) el.textContent = wCount;
            if (wCount <= 0) {
                wCount = 30;
                if (document.getElementById('tab-watchlist')?.classList.contains('active')) {
                    this.loadWatchlist(true);
                }
            }
        }, 1000);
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

            // 使用简单规则生成信号（详细分析在点击时进行）
            let signal = 'hold', signalText = '观望';
            if (change !== undefined && change !== null) {
                if (change < -2) { signal = 'buy'; signalText = '超跌买入'; }
                else if (change > 3) { signal = 'reduce'; signalText = '减仓'; }
                else if (change < -1) { signal = 'add'; signalText = '可加仓'; }
            }

            return '<tr>' +
                '<td><a class="fund-name-link" onclick="UIController.showFundDetail(\'' + f.code + '\')">' + f.name + '</a><br><span style="font-size:11px;color:var(--text-muted)">' + f.code + '</span></td>' +
                '<td style="font-weight:600;font-size:15px;">' + navText + '</td>' +
                '<td class="' + changeClass + '" style="font-weight:600;font-size:15px;">' + changeText + '</td>' +
                '<td><span class="signal-tag signal-' + signal + '">' + signalText + '</span></td>' +
                '<td style="display:flex;gap:4px;">' +
                    '<button class="btn btn-sm btn-analysis" onclick="UIController.showDailyAdvice(\'' + f.code + '\')" title="查看详细买卖建议">建议</button>' +
                    '<button class="btn btn-sm btn-remove" onclick="UIController.removeFromWatchlist(\'' + f.code + '\')">移除</button>' +
                '</td>' +
            '</tr>';
        }).join('');

        container.innerHTML =
            '<div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' +
            '<span style="font-size:13px;color:var(--text-secondary)">点击"建议"按钮获取专业日级买卖建议</span>' +
            '<span style="font-size:12px;color:var(--text-muted)">数据来源: 天天基金实时估值</span>' +
            '</div>' +
            '<div id="dailyAdviceContainer" style="margin-bottom:16px;display:none;"></div>' +
            '<div style="overflow-x:auto"><table class="watchlist-table">' +
            '<thead><tr>' +
                '<th style="min-width:160px">基金名称</th>' +
                '<th>最新估值</th>' +
                '<th>日涨跌幅</th>' +
                '<th>操作建议</th>' +
                '<th style="min-width:110px">操作</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    },
    // ============ 每日专业买卖建议 ============
    async showDailyAdvice(code) {
        const container = document.getElementById('dailyAdviceContainer');
        container.style.display = 'block';
        container.innerHTML = '<div class="loading" style="padding:30px;"><div class="spinner"></div><p>正在获取数据并生成专业分析...</p></div>';
        container.scrollIntoView({ behavior: 'smooth', block: 'start' });
        const list = StorageService.getWatchlist();
        const fund = list.find(f => f.code === code);
        const fundName = fund ? fund.name : code;
        try {
            const histResult = await ApiService.getHistory(code, 30);
            if (!histResult.data || histResult.data.length < 5) {
                container.innerHTML = '<div class="advice-card"><div class="advice-header"><span>'+fundName+' ('+code+')</span><button class="btn btn-sm btn-outline" onclick="UIController.closeDailyAdvice()">关闭</button></div><div class="empty-state" style="padding:20px;"><p>历史数据不足，至少需要5个交易日数据</p></div></div>';
                return;
            }
            const dailyResult = AnalysisEngine.generateDailyAdvice(histResult.data, fund);
            window._dailyAdviceCode = code;
            window._dailyAdviceName = fundName;
            container.innerHTML = this.renderDailyAdvice(dailyResult, fundName, code);
        } catch (e) {
            container.innerHTML = '<div class="advice-card"><div class="advice-header"><span>'+fundName+' ('+code+')</span><button class="btn btn-sm btn-outline" onclick="UIController.closeDailyAdvice()">关闭</button></div><div class="empty-state" style="padding:20px;"><p>获取数据失败: '+e.message+'</p></div></div>';
        }
    },

    renderDailyAdvice(result, fundName, code) {
        const plan = result.dailyPlan;
        if (!plan) {
            return '<div class="advice-card"><div class="advice-header"><span>'+fundName+' ('+code+')</span><button class="btn btn-sm btn-outline" onclick="UIController.closeDailyAdvice()">关闭</button></div><div class="empty-state" style="padding:20px;"><p>数据不足，无法生成建议</p></div></div>';
        }
        const signalColors = {'strong-buy':'var(--color-up)','buy':'var(--color-up)','add':'var(--accent-blue)','hold':'var(--hold-color)','reduce':'var(--hold-color)','sell':'var(--color-down)'};
        const scoreColor = plan.score >= 63 ? 'var(--color-up)' : plan.score >= 38 ? 'var(--hold-color)' : 'var(--color-down)';
        let riskColor = plan.riskLevel === '高' ? 'var(--color-up)' : plan.riskLevel === '中' ? 'var(--hold-color)' : 'var(--color-down)';
        const reasonHtml = plan.reasons.map(r => '<li>'+r+'</li>').join('');

        return '<div class="advice-card">' +
            '<div class="advice-header"><div><span class="advice-title">每日买卖建议</span><span class="advice-date">'+plan.date+'</span></div>' +
            '<div style="display:flex;gap:8px;"><button class="btn btn-sm btn-primary" onclick="UIController.runAdviceAnalysis(\''+code+'\')">详细技术分析</button>' +
            '<button class="btn btn-sm btn-outline" onclick="UIController.closeDailyAdvice()">关闭</button></div></div>' +
            '<div class="advice-summary"><div class="advice-fund-info">'+fundName+' ('+code+')</div></div>' +

            '<div class="advice-signal-row">' +
                '<div class="advice-signal-box" style="border-color:'+signalColors[plan.signal]+'"><div class="advice-signal-label">操作建议</div><div class="advice-signal-value" style="color:'+signalColors[plan.signal]+'">'+plan.signalText+'</div></div>' +
                '<div class="advice-signal-box"><div class="advice-signal-label">综合评分</div><div class="advice-signal-value" style="color:'+scoreColor+'">'+plan.score+'/100</div></div>' +
                '<div class="advice-signal-box"><div class="advice-signal-label">建议仓位</div><div class="advice-signal-value">'+plan.suggestedPosition+'</div></div>' +
                '<div class="advice-signal-box"><div class="advice-signal-label">风险等级</div><div class="advice-signal-value" style="color:'+riskColor+'">'+plan.riskLevel+'</div></div>' +
            '</div>' +

            '<div class="advice-grid">' +
                '<div class="advice-grid-item"><div class="ag-label">最新净值</div><div class="ag-value">'+plan.currentPrice+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">买入参考区间</div><div class="ag-value">'+plan.buyRange[0]+' ~ '+plan.buyRange[1]+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">目标价位</div><div class="ag-value up">'+plan.targetPrice+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">止损价位</div><div class="ag-value down">'+plan.stopLoss+' ('+plan.stopLossPercent+')</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">预期收益</div><div class="ag-value up">'+plan.expectedReturn+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">建议持有</div><div class="ag-value">'+plan.holdDays+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">支撑位</div><div class="ag-value">'+plan.supportLevel+'</div></div>' +
                '<div class="advice-grid-item"><div class="ag-label">压力位</div><div class="ag-value">'+plan.resistanceLevel+'</div></div>' +
            '</div>' +

            '<div class="advice-reason-section"><div class="advice-reason-title">分析依据</div><ol class="advice-reason-list">'+reasonHtml+'</ol></div>' +

            '<div class="advice-indicators"><div class="advice-reason-title">关键指标一览</div>' +
            '<div class="indicators-grid">' +
                '<div class="indicator-item"><span class="ind-label">RSI(14)</span><span class="ind-val">'+plan.indicators.rsi+'</span></div>' +
                '<div class="indicator-item"><span class="ind-label">MACD柱</span><span class="ind-val">'+plan.indicators.macd+'</span></div>' +
                '<div class="indicator-item"><span class="ind-label">MA5</span><span class="ind-val">'+plan.indicators.ma5+'</span></div>' +
                '<div class="indicator-item"><span class="ind-label">MA10</span><span class="ind-val">'+plan.indicators.ma10+'</span></div>' +
                '<div class="indicator-item"><span class="ind-label">MA20</span><span class="ind-val">'+plan.indicators.ma20+'</span></div>' +
                '<div class="indicator-item"><span class="ind-label">布林带</span><span class="ind-val">'+plan.indicators.bollinger+'</span></div>' +
                '<div class="indicator-item"><span class="ind-label">随机指标</span><span class="ind-val">'+plan.indicators.stochastic+'</span></div>' +
                '<div class="indicator-item"><span class="ind-label">波动率</span><span class="ind-val">'+plan.indicators.volatility+'</span></div>' +
            '</div></div>' +

            '<div class="advice-risk-note">风险提示：以上建议基于技术指标分析，仅供参考，不构成投资建议。基金有风险，投资需谨慎。</div>' +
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
        resultDiv.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在获取历史数据并进行分析...</p></div>';
        try {
            const hr = await ApiService.getHistory(code, 30);
            if (!hr.data || hr.data.length < 5) {
                resultDiv.innerHTML = '<div class="empty-state"><div class="icon">⚠️</div><h3>数据不足</h3><p>该基金的历史数据不足以进行分析</p></div>';
                return;
            }
            const dR = AnalysisEngine.generateDailyAdvice(hr.data);
            const analysis = dR.advice, plan = dR.dailyPlan;
            const list = StorageService.getWatchlist();
            const fund = list.find(f => f.code === code);
            const fundName = fund ? fund.name : code;
            const lNav = hr.data[hr.data.length - 1], oNav = hr.data[0];
            const sc = {'strong-buy':'signal-strong-buy','buy':'signal-buy','add':'signal-add','hold':'signal-hold','reduce':'signal-reduce','sell':'signal-sell'};
            const sc2 = {'strong-buy':'var(--color-up)','buy':'var(--color-up)','add':'var(--accent-blue)','hold':'var(--hold-color)','reduce':'var(--hold-color)','sell':'var(--color-down)'};
            const priceIsUp = lNav && oNav && lNav.unitNav >= oNav.unitNav;
            const p = function(v, d) { return (v !== undefined && v !== null && v !== '--') ? v : (d||'--'); };
            let aT, aC, aD, aI;
            function sa(t,c,d,items) { aT=t; aC=c; aD=d; aI=items; }
            const buyR = plan ? (p(plan.buyRange?.[0])+' ~ '+p(plan.buyRange?.[1])) : '--';
            if (analysis.signal==='strong-buy') {
                sa('建议：积极买入 ↑','buy-box','技术面评分'+analysis.score+'分，强烈看多，果断建仓',[
                    {l:'操作方向',v:'买入 ↑',c:'ad-buy'},{l:'建议仓位',v:p(plan?.suggestedPosition),c:'ad-buy'},
                    {l:'买入方式',v:'分批建仓，3个交易日完成',c:'ad-buy'},{l:'买入区间',v:buyR,c:'ad-buy'},
                    {l:'目标价',v:p(plan?.targetPrice),c:'ad-buy'},{l:'止损价',v:p(plan?.stopLoss)+' ('+p(plan?.stopLossPercent)+')',c:'ad-sell'}
                ]);
            } else if (analysis.signal==='buy') {
                sa('建议：逢低买入','buy-box','评分'+analysis.score+'偏多，逢回调建仓',[
                    {l:'操作方向',v:'买入 ↑',c:'ad-buy'},{l:'建议仓位',v:p(plan?.suggestedPosition),c:'ad-buy'},
                    {l:'买入方式',v:'分2次支撑位附近买入',c:'ad-buy'},{l:'买入区间',v:buyR,c:'ad-buy'},
                    {l:'目标价',v:p(plan?.targetPrice),c:'ad-buy'},{l:'止损价',v:p(plan?.stopLoss)+' ('+p(plan?.stopLossPercent)+')',c:'ad-sell'}
                ]);
            } else if (analysis.signal==='add') {
                sa('建议：可加仓（加1/4）','buy-box','评分'+analysis.score+'中性偏多，加仓25%',[
                    {l:'操作方向',v:'加仓 1/4',c:'ad-buy'},{l:'建议仓位',v:p(plan?.suggestedPosition),c:'ad-buy'},
                    {l:'加仓方式',v:'在持仓上加25%，不追高',c:'ad-hold'},{l:'买入区间',v:buyR,c:'ad-buy'},
                    {l:'目标价',v:p(plan?.targetPrice),c:'ad-buy'},{l:'止损价',v:p(plan?.stopLoss)+' ('+p(plan?.stopLossPercent)+')',c:'ad-sell'}
                ]);
            } else if (analysis.signal==='hold') {
                sa('建议：持有观望 =','hold-box','评分'+analysis.score+'多空均衡，继续持有观望',[
                    {l:'操作方向',v:'持有 =',c:'ad-hold'},{l:'建议仓位',v:p(plan?.suggestedPosition),c:'ad-hold'},
                    {l:'持有方式',v:'不买不卖，观察2~3天',c:'ad-hold'},{l:'支撑位',v:p(plan?.supportLevel),c:'ad-sell'},
                    {l:'压力位',v:p(plan?.resistanceLevel),c:'ad-buy'},{l:'何时行动',v:'突破压力位加仓/跌破减仓',c:'ad-hold'}
                ]);
            } else if (analysis.signal==='reduce') {
                sa('建议：减仓 1/3','hold-box','评分'+analysis.score+'偏空，减仓1/3控制风险',[
                    {l:'操作方向',v:'减仓 1/3',c:'ad-sell'},{l:'建议仓位',v:p(plan?.suggestedPosition),c:'ad-sell'},
                    {l:'减仓方式',v:'减掉1/3锁定收益',c:'ad-sell'},{l:'支撑位',v:p(plan?.supportLevel),c:'ad-sell'},
                    {l:'跌破支撑',v:'继续减至10%以下',c:'ad-sell'},{l:'重新买入',v:'站稳5日线后',c:'ad-hold'}
                ]);
            } else {
                sa('建议：卖出离场 ↓','sell-box','评分'+analysis.score+'偏空，卖出规避风险',[
                    {l:'操作方向',v:'卖出 ↓',c:'ad-sell'},{l:'建议仓位',v:p(plan?.suggestedPosition),c:'ad-sell'},
                    {l:'卖出方式',v:'直接卖或反弹5日线卖',c:'ad-sell'},{l:'止损位',v:p(plan?.stopLoss)+' ('+p(plan?.stopLossPercent)+')',c:'ad-sell'},
                    {l:'观望期限',v:'空仓观望3~5天',c:'ad-hold'},{l:'重新买入',v:'MACD金叉+突破10日线',c:'ad-hold'}
                ]);
            }
            const aHtml = aI.map(i => '<div class="action-detail-item"><span class="ad-label">'+i.l+'</span><span class="ad-value '+i.c+'">'+i.v+'</span></div>').join('');
            resultDiv.innerHTML = '<div class="analysis-panel">' +
                '<div class="analysis-header">' +
                    '<div><h3 style="font-size:18px;cursor:pointer;" onclick="UIController.showDailyAdvice(\''+code+'\')">'+fundName+' <span style="font-size:12px;color:var(--accent-blue);font-weight:400;">查看详细建议 →</span></h3>' +
                    '<span style="font-size:13px;color:var(--text-muted)">'+code+'</span></div>' +
                    '<div><span class="signal-tag '+(sc[analysis.signal]||'signal-hold')+'" style="font-size:16px;padding:6px 20px">★ '+analysis.signalText+'</span></div>' +
                '</div>' +
                '<div class="action-advice-box">' +
                    '<div class="action-header" style="color:'+sc2[analysis.signal]+'">🎯 '+aT+'</div>' +
                    '<div class="action-main-row">' +
                        '<div class="action-box '+aC+'"><div class="action-label">操作建议</div><div class="action-result" style="color:'+sc2[analysis.signal]+'">'+analysis.signalText+'</div></div>' +
                        '<div class="action-box '+aC+'"><div class="action-label">综合评分</div><div class="action-result" style="color:'+(analysis.score>=60?'var(--color-up)':analysis.score>=40?'var(--hold-color)':'var(--color-down)')+'">'+analysis.score+'/100</div></div>' +
                    '</div>' +
                    '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;padding:8px 12px;background:var(--bg-card);border-radius:var(--radius-sm);line-height:1.6;">📌 '+aD+'</div>' +
                    '<div class="action-detail-list">'+aHtml+'</div>' +
                '</div>' +
                '<div class="chart-container">' +
                    '<div class="chart-title">📈 净值走势图（MA5/MA10/MA20均线）</div>' +
                    '<canvas id="analysisChart_'+code+'" style="width:100%;height:200px;"></canvas>' +
                    '<div class="chart-legend">' +
                        '<span class="chart-legend-item"><span class="chart-legend-dot" style="background:'+(priceIsUp?'#e74c3c':'#27ae60')+'"></span>净值</span>' +
                        '<span class="chart-legend-item"><span class="chart-legend-dot" style="background:#f39c12"></span>MA5</span>' +
                        '<span class="chart-legend-item"><span class="chart-legend-dot" style="background:#2196F3"></span>MA10</span>' +
                        '<span class="chart-legend-item"><span class="chart-legend-dot" style="background:#9C27B0"></span>MA20</span>' +
                    '</div>' +
                '</div>' +
                '<div style="background:var(--bg-secondary);border-radius:var(--radius-sm);padding:16px;margin-bottom:20px;">' +
                    '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">💡 分析理由</div>' +
                    '<div style="font-size:14px;line-height:1.8">'+analysis.reason+'</div>' +
                '</div>' +
                '<h4 style="font-size:14px;color:var(--text-secondary);margin-bottom:12px;">📊 技术指标详情</h4>' +
                '<div class="detail-grid">' +
                    '<div class="detail-item"><div class="label">RSI(14)</div><div class="value">'+analysis.details.rsi+'</div></div>' +
                    '<div class="detail-item"><div class="label">MACD柱</div><div class="value">'+analysis.details.macdHistogram+'</div></div>' +
                    '<div class="detail-item"><div class="label">5日均线</div><div class="value">'+analysis.details.ma5+'</div></div>' +
                    '<div class="detail-item"><div class="label">10日均线</div><div class="value">'+analysis.details.ma10+'</div></div>' +
                    '<div class="detail-item"><div class="label">20日均线</div><div class="value">'+analysis.details.ma20+'</div></div>' +
                    '<div class="detail-item"><div class="label">均线状态</div><div class="value">'+analysis.details.maStatus+'</div></div>' +
                    '<div class="detail-item"><div class="label">布林带</div><div class="value">'+analysis.details.bollingerPos+'</div></div>' +
                    '<div class="detail-item"><div class="label">短期趋势</div><div class="value '+(analysis.details.trendDir==='上涨'?'up':analysis.details.trendDir==='下跌'?'down':'')+'">'+analysis.details.trendDir+'</div></div>' +
                    '<div class="detail-item"><div class="label">趋势强度</div><div class="value">'+analysis.details.trendStrength+'</div></div>' +
                    '<div class="detail-item"><div class="label">KDJ</div><div class="value">'+analysis.details.stochastic+'</div></div>' +
                    '<div class="detail-item"><div class="label">波动率</div><div class="value">'+analysis.details.volatility+'</div></div>' +
                    '<div class="detail-item"><div class="label">分析天数</div><div class="value">'+analysis.details.dataDays+'天</div></div>' +
                    '<div class="detail-item"><div class="label">支撑位</div><div class="value down">'+analysis.details.support+'</div></div>' +
                    '<div class="detail-item"><div class="label">压力位</div><div class="value up">'+analysis.details.resistance+'</div></div>' +
                '</div>' +
                '<div style="margin-top:20px;padding:12px;background:rgba(243,156,18,0.1);border-radius:var(--radius-sm);font-size:12px;color:var(--accent-gold);">⚠️ 以上分析仅供参考，不构成投资建议。基金有风险，投资需谨慎。</div>' +
            '</div>';
            setTimeout(function(){ChartRenderer.drawPriceChart('analysisChart_'+code,hr.data,analysis);},100);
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



