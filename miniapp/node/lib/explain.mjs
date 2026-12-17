import { APP } from './config.mjs';

const MISSING_LABELS = {
  pe_pct: 'PE 分位', pb_pct: 'PB 分位', ps_pct: 'PS 分位', pcf_pct: 'PCF 分位', div_pct: '股息率分位',
  peg: 'PEG', inv_gap: '存货增速差 inv_gap', ar_gap: '应收增速差 ar_gap', inv_g: '存货同比', ar_g: '应收同比',
  ire_ratio: '投资性房地产/市值', ocf_np: '现金流质量 ocf_np', roe: 'ROE', roe_3y_mean: '近 3 年 ROE 均值',
  g_np_3y: '净利 3 年 CAGR', g_rev_3y: '营收 3 年 CAGR', g_np: '最新净利增速', g_rev: '最新营收增速',
  deduct_annual: '扣非归母净利润（近 2 年）', dividend_years: '近 5 年连续派息年数', payout_ratio: '分红率',
  ocf: '经营现金流', capex: '资本开支', fcf: '自由现金流', bps: 'BPS', bps_price: 'BPS/股价',
  cash_ratio: '现金/市值', fixed_ratio: '固定资产/市值', lte_ratio: '长期股权投资/市值', shares_growth_3y: '近 3 年股本变化',
  debt_prev: '上年同期资产负债率', gross_margin: '毛利率', gross_margin_change: '毛利率变化', current: '流动比率', debt: '资产负债率',
  ps: 'PS', pcf: 'PCF', pe: 'PE', pb: 'PB', div_yield: '股息率', ttm_revenue: 'TTM 营业收入', ttm_ocf: 'TTM 经营现金流',
  fx: 'HKD/CNY 汇率', priceRep: '折算后股价', marketCapRep: '折算后市值', reporting_currency: '报表币种'
};

function breakdownText(score) {
  const lines = [];
  lines.push(score.formulaText);
  for (const s of score.sections) {
    const items = s.items.map((i) => {
      if (!i.available) return i.label + ' N/A（' + (i.reason || '数据源不提供') + '，不计）';
      return i.label + ' ' + i.display + '（' + i.points + '/' + i.max + ' 分，档位 ' + i.bandLabel + '）';
    });
    const scoreTxt = s.score === null ? 'N/A' : Number(s.score).toFixed(1);
    lines.push('  ' + s.name + ' ' + scoreTxt + (s.weight ? '（权重 ' + Number(s.weight).toFixed(2) + '）' : '') + ' = ' + items.join(' + '));
  }
  return lines;
}

export function buildExplanation({ m, classification, score, signals, durationMs = 0, cached = false }) {
  const cat = classification.category;
  const isVeto = cat.key === 'VETO';
  const isUnclassified = cat.key === 'UNCLASSIFIED';
  const lines = [];
  const classificationText = '【分类】' + cat.name + '（命中规则 ' + cat.rule + '：' + cat.hits.join('；') + '）' + (cat.doubleAttribute ? ' ｜ ' + cat.doubleAttribute : '');
  lines.push(classificationText);

  let scoreLines = [];
  let conclusionText;
  if (isVeto) {
    scoreLines = ['命中 R0 前置否决项（' + classification.veto.triggered.map((c) => c.code).join('、') + '），不打分、不进入分类。'];
    conclusionText = '【结论】直接否决（命中 R0：' + classification.veto.triggered.map((c) => c.code + ' ' + c.label).join('；') + '）';
  } else if (isUnclassified) {
    scoreLines = breakdownText({ ...score, formulaText: '未分类：仅计算财务健康分，不给投资结论。' });
    conclusionText = '【结论】无法归类，建议人工判断（未分类只给健康分，不给投资结论）';
  } else {
    scoreLines = breakdownText(score);
    conclusionText = '【结论】' + score.conclusion + '（' + score.conclusionBand + '，总分 ' + score.total.toFixed(1) + '）';
  }
  lines.push('【总分】');
  lines.push(...scoreLines.map((l) => '  ' + l));
  if (isVeto) lines[lines.length - scoreLines.length - 1] = '【总分】不打分';
  lines.push(conclusionText);

  let buyText, sellText;
  if (!signals.applicable) {
    buyText = '【买入信号】不适用 —— ' + signals.buy.summary;
    sellText = '【卖出信号】不适用 —— ' + signals.sell.summary;
  } else {
    buyText = '【买入信号】' + signals.buy.summary;
    sellText = '【卖出信号】' + signals.sell.summary;
  }
  lines.push(buyText);
  lines.push(sellText);

  // 风险与数据口径
  const risks = [];
  if (isVeto) {
    for (const c of classification.veto.triggered) risks.push('命中 ' + c.code + '：' + c.label + '（' + c.evidence + '）；按规则直接否决，不打分。');
  }
  if (isUnclassified) risks.push('未命中 R1–R6 任一分类的全部条件，无法归类；仅展示财务健康分，不给出投资结论与买卖信号，建议人工判断。');
  if (cat.doubleAttribute) risks.push(cat.doubleAttribute + '：周期股深跌时可能触发困境反转规则，需人工区分周期位置与真实反转。');
  if (cat.note) risks.push(cat.note);

  // N/A 项汇总
  const naItems = [];
  const seen = new Set();
  for (const s of score.sections) {
    for (const i of s.items) {
      if (!i.available) {
        const k = s.key + ':' + i.key;
        if (!seen.has(k)) { seen.add(k); naItems.push(s.name + ' ' + i.label + '：' + (i.reason || '数据源不提供')); }
      }
    }
  }
  if (naItems.length) {
    risks.push('以下评分项为 N/A（数据源不提供/不适用），对应分数按剩余可得子项重归一化，未静默填 0：' + naItems.join('；') + '。');
  }
  // 其余显著缺失字段（不重复已在评分项中的）
  const extraMissing = [];
  for (const [k, reason] of Object.entries(m.na || {})) {
    if (['deduct_annual', 'capex', 'fcf', 'div_pct', 'ire_ratio', 'ar_gap', 'inv_gap', 'ocf_np', 'dividend_years', 'payout_ratio', 'roe_3y_mean', 'pe_pct', 'pb_pct', 'ps_pct', 'pcf_pct', 'shares_growth_3y'].includes(k)) continue;
    if (!MISSING_LABELS[k]) continue;
    extraMissing.push(MISSING_LABELS[k] + '（' + reason + '）');
  }
  if (extraMissing.length) risks.push('其他缺失/不适用项：' + extraMissing.join('；') + '。');

  if (m.market === 'HK') {
    risks.push('港股 5 年估值分位为自算口径：腾讯未复权日线 × HKD/CNY 日频汇率（报表币种为人民币时）÷ 东方财富港股 F10 财务指标（EPS_TTM / BPS / TTM 营收与经营现金流）；财报按公告日生效，亏损期（EPS_TTM ≤ 0）负 PE 已剔除；样本不足 250 个交易日按 N/A。腾讯行情 PE/PB 仅作交叉核对。');
    risks.push('港股无行业字段，周期股按 R2′（净利增速极差 > 60pp）判定；港股报表币种=' + (m.currency || '未知') + '，市值门槛以港元计，比率类指标已统一到报表币种。港股投资性房地产不提供（ire_ratio N/A）；应收账款来自通达信港股资产负债表，缺失时按“数据源不提供”处理。');
  } else {
    risks.push('A 股 5 年估值分位为公开源自算：东方财富 RPT_VALUEANALYSIS_DET 日频序列，窗口 5 年，PE_TTM/PB_MRQ/PS_TTM/PCF_OCF_TTM 分别计算；亏损或负值日剔除，当前值 ≤0 或有效样本不足 250 日按 N/A。非 Wind 直接分位。');
    risks.push('投资性房地产取自通达信资产负债表（Wind 摘要不提供）；应收/存货同比与上年同期对比；若缺失则按 N/A 并在健康分中重归一化。');
  }
  risks.push('分类与评分是彼得·林奇框架的量化代理：隐蔽资产是代理识别（PB + 现金/固定资产/长期股权投资），困境反转与周期股可能重叠，建议人工核实。');
  risks.push('估值分位窗口仅 5 年；阈值与权重为林奇理论先验值，未经回测校准；本结果不构成投资建议，也不构成对未来收益的保证。');
  risks.push('数据源：通达信（主源，财务字段/港股三大报表/分红/股本）；公开源：东方财富（A 股估值与业绩、港股 F10）、腾讯（实时与批量行情、港股日线）、新浪（港股股票池、汇率备用）、Frankfurter（HKD/CNY）；Wind 为备选增强，Tushare 为候选未启用。');
  for (const r of risks) lines.push('  - ' + r);

  const timestampText = '【数据时间戳】估值 ' + m.asOf + '；财报报告期 ' + m.latest_report_date + '（公告日 ' + m.latest_announce_date + '）；取数耗时 ' + (durationMs / 1000).toFixed(1) + 's' + (cached ? '；本次命中 7 天缓存' : '');
  const linesOut = [];
  linesOut.push(classificationText);
  linesOut.push('【总分】');
  for (const l of scoreLines) linesOut.push('  ' + l);
  linesOut.push(conclusionText);
  linesOut.push(buyText);
  linesOut.push(sellText);
  linesOut.push('【风险提示】');
  for (const r of risks) linesOut.push('  - ' + r);
  linesOut.push(timestampText);
  const fullText = linesOut.join('\n');

  const sources = m.market === 'HK'
    ? [
        '估值/分位：腾讯行情 + 东方财富港股 F10（自算 5 年分位）',
        '财务报表：通达信港股三大报表（万元已换算；币种 ' + (m.currency || '未知') + '）',
        '行情：腾讯行情 qt.gtimg.cn；历史日线：腾讯 kline/kline（未复权）',
        '汇率：Frankfurter（ECB HKD/CNY）',
        '分红/股本：东方财富港股 F10'
      ]
    : [
        '估值：东方财富 RPT_VALUEANALYSIS_DET（' + m.asOf + '）；5 年分位：东方财富日频估值自算',
        '财务报表：通达信 利润表/资产负债表/现金流量表（报告期 ' + m.latest_report_date + '）',
        'ROE/公告日：东方财富 RPT_LICO_FN_CPD',
        '股息率/分红：通达信分红概览；股本：通达信股本构成',
        '行情交叉核对：腾讯行情 qt.gtimg.cn'
      ];

  return {
    classificationText,
    scoreLines,
    conclusionText,
    buyText,
    sellText,
    risks,
    timestampText,
    sources,
    fullText,
    disclaimer: APP.disclaimer,
    thresholdNote: APP.thresholdNote
  };
}
