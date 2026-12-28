import type { WorkflowPlan, WorkflowTemplateMatch } from "./types";

function num(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

function parsePercentRange(
  query: string,
  keywords: string[]
): { min?: number; max?: number } {
  const keywordPattern = keywords.join("|");
  const rangeRegex = new RegExp(
    `(?:${keywordPattern})[^，。；;]{0,12}?(?:在|介于)?\\s*(-?\\d+(?:\\.\\d+)?)\\s*%?\\s*(?:到|至|~|-|—)\\s*(-?\\d+(?:\\.\\d+)?)\\s*%`,
    "i"
  );
  const rangeMatch = query.match(rangeRegex);

  if (rangeMatch) {
    return { min: num(rangeMatch[1]), max: num(rangeMatch[2]) };
  }

  const result: { min?: number; max?: number } = {};
  const minRegex = new RegExp(
    `(?:${keywordPattern})[^，。；;]{0,10}?(?:大于|超过|高于|>=|>)\\s*(-?\\d+(?:\\.\\d+)?)\\s*%`,
    "i"
  );
  const maxRegex = new RegExp(
    `(?:${keywordPattern})[^，。；;]{0,10}?(?:小于|低于|不超过|<=|<)\\s*(-?\\d+(?:\\.\\d+)?)\\s*%`,
    "i"
  );
  const minMatch = query.match(minRegex);
  const maxMatch = query.match(maxRegex);
  if (minMatch) result.min = num(minMatch[1]);
  if (maxMatch) result.max = num(maxMatch[1]);
  return result;
}

function parseNavBounds(query: string, strict: boolean): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const rangeMatch = query.match(
    /(?:单位净值|净值|单位价格|价格)[^，。；;]{0,10}?(?:在|介于)?\s*(\d+(?:\.\d+)?)\s*元?\s*(?:到|至|~|-|—)\s*(\d+(?:\.\d+)?)\s*元/
  );
  if (rangeMatch) {
    args.navMin = num(rangeMatch[1]);
    args.navMax = num(rangeMatch[2]);
    return args;
  }

  const prefix = "(?:单位净值|单位价格|单位单价|净值|单价|价格)";
  const leMatch = query.match(
    new RegExp(`${prefix}[^，。；;]{0,12}?(?:<=|≤|不超过|不高于|不大于|低于|小于|不足|少于)\\s*(\\d+(?:\\.\\d+)?)\\s*元?`)
  );
  if (leMatch && /(?:<=|≤|不超过|不高于|不大于)/.test(leMatch[0])) {
    args.navMax = num(leMatch[1]);
    return args;
  }
  const geMatch = query.match(
    new RegExp(`${prefix}[^，。；;]{0,12}?(?:>=|≥|不低于|不少于|高于|大于|超过)\\s*(\\d+(?:\\.\\d+)?)\\s*元?`)
  );
  if (geMatch && /(?:>=|≥|不低于|不少于)/.test(geMatch[0])) {
    args.navMin = num(geMatch[1]);
    return args;
  }

  const belowRegexes = [
    /(?:单位净值|单位价格|单位单价|净值|单价|价格)[^，。；;]{0,12}?(?:低于|小于|不足|少于|<(?!=))\s*(\d+(?:\.\d+)?)\s*元?/,
    /(?:低于|小于|不足|少于)\s*(\d+(?:\.\d+)?)\s*元/,
  ];
  const aboveRegexes = [
    /(?:单位净值|单位价格|单位单价|净值|单价|价格)[^，。；;]{0,12}?(?:高于|大于|超过|>(?!=))\s*(\d+(?:\.\d+)?)\s*元?/,
    /(?:高于|大于|超过)\s*(\d+(?:\.\d+)?)\s*元/,
  ];

  for (const regex of belowRegexes) {
    const match = query.match(regex);
    if (match) {
      if (strict) args.navBelow = num(match[1]);
      else args.navMax = num(match[1]);
      break;
    }
  }

  for (const regex of aboveRegexes) {
    const match = query.match(regex);
    if (match) {
      if (strict) args.navAbove = num(match[1]);
      else args.navMin = num(match[1]);
      break;
    }
  }

  return args;
}

function parseFundType(query: string): string | undefined {
  if (/货币基金|货币型/.test(query)) return "货币型";
  if (/股票型/.test(query)) return "股票型";
  if (/混合型/.test(query)) return "混合型";
  if (/债券型|债券基金/.test(query)) return "债券型";
  if (/指数型|指数基金/.test(query)) return "指数型";
  if (/QDII/i.test(query)) return "QDII";
  if (/FOF/i.test(query)) return "FOF";
  return undefined;
}

function parseMinAgeYears(query: string): number | undefined {
  const match = query.match(
    /(?:成立满|成立|存在|运作满|满)\s*(\d+)\s*(?:年|年以上)/
  );
  return match ? num(match[1]) : undefined;
}

function parseOutputLimit(query: string): number | undefined {
  const rangeThenList = query.match(
    /(?:超出|超过|多于|大于)\s*\d+\s*条[^，。；;]{0,20}?(?:列[出出]+|显示|展示|返回|给出|保留|取)[^0-9]{0,8}?(\d+)\s*条/
  );
  if (rangeThenList) {
    const value = num(rangeThenList[2] ?? rangeThenList[1]);
    if (value !== undefined) return Math.min(5000, Math.max(1, Math.floor(value)));
  }

  const direct = query.match(
    /(?:只列[出出]*|仅列[出出]*|最多|至多|只显示|只展示|只返回|仅显示|仅展示)[^0-9]{0,8}?(\d+)\s*条/
  );
  if (direct) {
    const value = num(direct[1]);
    if (value !== undefined) return Math.min(5000, Math.max(1, Math.floor(value)));
  }

  const leadingCount = query.match(
    /(?:^|[，,。；;\s])(?:找|要|给我找|帮我找|列出?|选出?|筛选出?)\s*(\d+)\s*(?:个|只|条)/
  );
  if (leadingCount) {
    const value = num(leadingCount[1]);
    if (value !== undefined) return Math.min(5000, Math.max(1, Math.floor(value)));
  }

  return undefined;
}

function matchFundDrawdownPlan(query: string): WorkflowTemplateMatch | null {
  if (
    !/(?:最大回撤|回撤修复|回撤后|低位区间|回撤尚未|修复未)/.test(query) ||
    !/(?:基金|净值)/.test(query)
  ) {
    return null;
  }

  const requestedLimit = parseOutputLimit(query);
  const args: Record<string, unknown> = {
    limit: requestedLimit ?? 5000,
    sortBy: "histMaxDrawdown",
    sortOrder: "desc",
  };
  const template = parseFundType(query);
  if (template) args.fundType = template;
  const minAge = parseMinAgeYears(query);
  if (minAge !== undefined) args.minAgeYears = minAge;
  const nav = parseNavBounds(query, true);
  Object.assign(args, nav);

  const ddPatterns = [
    /(?:最大)?(?:回撤|撤回)(?:指数|幅度|率)?[^，。；;]{0,12}?(?:超过|大于|高于|不低于|>=|>|达到|达)\s*(\d+(?:\.\d+)?)\s*%(?:朝上|以上|及以上|\+)?/,
    /(?:最大)?(?:回撤|撤回)(?:指数|幅度|率)?[^，。；;]{0,8}?(\d+(?:\.\d+)?)\s*%(?:朝上|以上|及以上|\+)/,
  ];
  for (const pattern of ddPatterns) {
    const ddMatch = query.match(pattern);
    if (ddMatch) {
      args.histMaxDrawdownMin = num(ddMatch[1]);
      break;
    }
  }

  if (/修复尚未完成|修复未完成|尚未修复|未修复|没有修复|仍未修复|未爬升|尚未爬升|未回升|尚未回升|未恢复|尚未恢复/.test(query)) {
    args.unrepairedOnly = true;
  }

  if (/低位区间|低位|回撤后/.test(query)) {
    args.lowPositionMax = 20;
  }
  const lowMatch = query.match(/反弹(?:幅度)?(?:不超过|小于|低于|<=|<)\s*(\d+(?:\.\d+)?)\s*%/);
  if (lowMatch) {
    args.lowPositionMax = num(lowMatch[1]);
  }
  const currentDdMatch = query.match(
    /(?:距|距离)(?:前高|峰值|高点)[^，。；;]{0,12}?(?:回撤|下跌)[^，。；;]{0,8}?(?:超过|大于|高于)\s*(\d+(?:\.\d+)?)\s*%/
  );
  if (currentDdMatch) {
    args.currentDrawdownMin = num(currentDdMatch[1]);
  }

  if (/成立以来|历史以来|上市以来/.test(query)) {
    args.drawdownYears = 0;
  } else {
    const yearsMatch = query.match(/近\s*(\d+)\s*年/);
    args.drawdownYears = yearsMatch ? num(yearsMatch[1]) : 3;
  }

  return {
    id: "fund_drawdown",
    name: "基金历史回撤与修复筛选",
    plan: {
      version: 1,
      template: "fund_drawdown",
      variables: {},
      steps: [
        {
          id: "funds",
          op: "screen_funds",
          description: "基金历史最大回撤与修复分析",
          args,
        },
      ],
      output: { from: "funds", limit: requestedLimit ?? 5000 },
    },
  };
}

function matchFundStablePlan(query: string): WorkflowTemplateMatch | null {
  if (
    !/基金/.test(query) ||
    !/(?:稳定盈利|稳定|回撤.{0,4}(?:小|低)|上涨天数|正收益)/.test(query) ||
    /(?:最大回撤|回撤修复|回撤后|低位区间)/.test(query)
  ) {
    return null;
  }

  let stableDays = 10;
  const dayMatch = query.match(/(?:过去|近|最近)\s*(\d+)\s*个?\s*交易日/);
  const weekMatch = query.match(/(?:过去|近|最近)\s*(\d+)\s*周/);
  const monthMatch = query.match(/(?:过去|近|最近)\s*(\d+)\s*个?\s*月/);

  if (dayMatch) stableDays = num(dayMatch[1]) ?? 10;
  else if (weekMatch) stableDays = (num(weekMatch[1]) ?? 1) * 5;
  else if (monthMatch) stableDays = (num(monthMatch[1]) ?? 1) * 20;

  const requestedLimit = parseOutputLimit(query);
  const args: Record<string, unknown> = {
    stableDays: Math.min(60, Math.max(1, stableDays)),
    stableReturnMin: 0,
    positiveRatioMin: 0.7,
    maxDrawdownMax: 2,
    limit: requestedLimit ?? 5000,
    sortBy: "stableReturn",
    sortOrder: "desc",
  };
  const fundType = parseFundType(query);
  if (fundType) args.fundType = fundType;
  const maxDd = query.match(
    /最大回撤[^，。；;]{0,8}?(?:不超过|小于|低于|<=|<)\s*(\d+(?:\.\d+)?)\s*%/
  );
  if (maxDd) args.maxDrawdownMax = num(maxDd[1]);
  const positiveMatch = query.match(
    /上涨天数(?:占比)?[^，。；;]{0,8}?(?:不低于|大于|>=|>)\s*(\d+(?:\.\d+)?)\s*%/
  );
  if (positiveMatch) {
    const value = num(positiveMatch[1]) ?? 70;
    args.positiveRatioMin = value > 1 ? value / 100 : value;
  }

  return {
    id: "fund_stable",
    name: "基金近期稳定盈利筛选",
    plan: {
      version: 1,
      template: "fund_stable",
      variables: {},
      steps: [
        {
          id: "funds",
          op: "screen_funds",
          description: `基金近 ${String(args.stableDays)} 个交易日稳定盈利分析`,
          args,
        },
      ],
      output: { from: "funds", limit: requestedLimit ?? 5000 },
    },
  };
}

function matchFundYearHighPlan(query: string): WorkflowTemplateMatch | null {
  if (!/基金/.test(query) || !/(?:一年|近一年|近1年|过去一年|1年)/.test(query)) {
    return null;
  }
  if (!/(?:最高|曾达到|曾到|达到|超过|高于|不低于|高点)/.test(query)) {
    return null;
  }

  const thresholdPatterns = [
    /(?:过去|近)?\s*(?:一|1)\s*年[^，。；;]{0,14}?(?:最高(?:值|净值)?|高点|曾达到|曾到|达到|超过|大于|高于|不低于|>=)[^0-9]{0,8}?(\d+(?:\.\d+)?)\s*元?(?:以上|朝上|及以上|\+)?/,
    /(?:过去|近)?\s*(?:一|1)\s*年[^，。；;]{0,14}?(\d+(?:\.\d+)?)\s*元?\s*(?:以上|朝上|及以上|\+)/,
  ];
  let threshold: number | undefined;
  for (const pattern of thresholdPatterns) {
    const match = query.match(pattern);
    if (match) {
      threshold = num(match[1]);
      if (threshold !== undefined) break;
    }
  }
  if (threshold === undefined) {
    return null;
  }

  const requestedLimit = parseOutputLimit(query);
  const conditionalLimit = /(?:超出|超过|多于)\s*\d+\s*条/.test(query);
  const args: Record<string, unknown> = {
    highYears: 1,
    high1yMin: threshold,
    limit: requestedLimit ?? 5000,
    sortBy: "high1y",
    sortOrder: "desc",
    ...(requestedLimit !== undefined && !conditionalLimit
      ? { earlyStopAtLimit: true }
      : {}),
  };
  const fundType = parseFundType(query);
  if (fundType) args.fundType = fundType;
  const minAge = parseMinAgeYears(query);
  if (minAge !== undefined) args.minAgeYears = minAge;
  Object.assign(args, parseNavBounds(query, true));

  return {
    id: "fund_year_high",
    name: "基金基于历史最高净值条件筛选",
    plan: {
      version: 1,
      template: "fund_year_high",
      variables: {},
      steps: [
        {
          id: "funds",
          op: "screen_funds",
          description: "按最新净值与近一年最高净值筛选",
          args,
        },
      ],
      output: { from: "funds", limit: requestedLimit ?? 5000 },
    },
  };
}

function matchFundBroadPlan(query: string): WorkflowTemplateMatch | null {
  if (!/(?:基金|净值)/.test(query)) {
    return null;
  }

  const requestedLimit = parseOutputLimit(query);
  const args: Record<string, unknown> = { limit: requestedLimit ?? 5000 };
  const fundType = parseFundType(query);
  if (fundType) args.fundType = fundType;
  const minAge = parseMinAgeYears(query);
  if (minAge !== undefined) args.minAgeYears = minAge;
  const nav = parseNavBounds(query, true);
  Object.assign(args, nav);

  const returnRange = parsePercentRange(query, ["近1周", "近一周", "近1个月", "近1月", "近一月", "近3个月", "近3月", "近6个月", "近6月", "近1年", "近一年", "收益率", "收益"]);
  let hasFilter = Boolean(fundType || minAge !== undefined || Object.keys(nav).length > 0);

  if (returnRange.min !== undefined || returnRange.max !== undefined) {
    if (/近1周|近一周/.test(query)) {
      args.return1wMin = returnRange.min;
      args.return1wMax = returnRange.max;
    } else if (/近3个月|近3月/.test(query)) {
      args.return3mMin = returnRange.min;
      args.return3mMax = returnRange.max;
    } else if (/近6个月|近6月/.test(query)) {
      args.return6mMin = returnRange.min;
      args.return6mMax = returnRange.max;
    } else if (/近1年|近一年/.test(query)) {
      args.return1yMin = returnRange.min;
      args.return1yMax = returnRange.max;
    } else {
      args.return1mMin = returnRange.min;
      args.return1mMax = returnRange.max;
    }
    hasFilter = true;
  }

  if (!hasFilter) {
    return null;
  }

  // 模板无法解析的附加条件/自定义计算交给 AI 工作流规划器，避免漏掉条件
  if (/(?:计算|自定义|指标|夏普|波动率|排名|前\s*\d+|回撤|上涨天数)/.test(query)) {
    return null;
  }
  if (/(?:收益|收益率|涨幅|涨跌幅)/.test(query) && returnRange.min === undefined && returnRange.max === undefined) {
    return null;
  }

  if (/(?:净值|价格)/.test(query) && (nav.navBelow !== undefined || nav.navMax !== undefined || nav.navMin !== undefined)) {
    args.sortBy = "nav";
    args.sortOrder = "asc";
  } else if (!/排序|收益从高到低|涨幅/.test(query)) {
    args.sortBy = "return1m";
    args.sortOrder = "desc";
  }

  return {
    id: "fund_broad",
    name: "基金条件筛选",
    plan: {
      version: 1,
      template: "fund_broad",
      variables: {},
      steps: [
        {
          id: "funds",
          op: "screen_funds",
          description: "按基金类型/净值/年限/收益条件筛选",
          args,
        },
      ],
      output: { from: "funds", limit: requestedLimit ?? 5000 },
    },
  };
}

function matchStockStablePlan(query: string): WorkflowTemplateMatch | null {
  if (/基金/.test(query)) return null;
  if (!/(?:股票|板块)/.test(query)) return null;
  if (!/(?:稳定|稳健)/.test(query)) return null;
  if (!/(?:涨幅|上涨|增长|收益)/.test(query)) return null;
  if (!/(?:过去|近|最近|一年|1年|半年|个月)/.test(query)) return null;

  const requestedLimit = parseOutputLimit(query);
  const limit = Math.min(200, Math.max(1, requestedLimit ?? 20));
  const args: Record<string, unknown> = {
    excludeSt: !/(?:包含|包括|不排除)\s*ST/i.test(query),
    lookbackDays: 365,
    return1yMin: 0,
    positiveMonthsRatioMin: 0.5,
    sortBy: "stabilityScore",
    sortOrder: "desc",
    limit,
  };

  if (/创新板块|创新板/.test(query)) args.board = "chinext,star";
  else if (/创业板/.test(query)) args.board = "chinext";
  else if (/科创板/.test(query)) args.board = "star";
  else if (/主板/.test(query)) args.board = "main";

  const priceRange = query.match(
    /(?:价格|股价|单价|价位)(?:在|处于|介于)?\s*(\d+(?:\.\d+)?)\s*(?:元)?\s*(?:到|至|~|-|—)\s*(\d+(?:\.\d+)?)\s*元?/
  );
  if (priceRange) {
    args.priceMin = num(priceRange[1]);
    args.priceMax = num(priceRange[2]);
  }

  const yearMatch = query.match(/(?:过去|近|最近)\s*(\d+)\s*年/);
  const monthMatch = query.match(/(?:过去|近|最近)\s*(\d+)\s*个?月/);
  if (/半年/.test(query)) args.lookbackDays = 183;
  else if (yearMatch) args.lookbackDays = Math.min(1095, Math.max(30, (num(yearMatch[1]) ?? 1) * 365));
  else if (monthMatch) args.lookbackDays = Math.min(1095, Math.max(30, (num(monthMatch[1]) ?? 6) * 30));

  const ddMatch = query.match(/最大回撤[^，。；;]{0,8}?(?:不超过|小于|低于|<=|<)\s*(\d+(?:\.\d+)?)\s*%/);
  if (ddMatch) args.maxDrawdown1yMax = num(ddMatch[1]);
  const volMatch = query.match(/(?:波动率|年化波动)[^，。；;]{0,8}?(?:不超过|小于|低于|<=|<)\s*(\d+(?:\.\d+)?)\s*%/);
  if (volMatch) args.volatility1yMax = num(volMatch[1]);
  const posMonthsMatch = query.match(/上涨月份(?:占比)?[^，。；;]{0,8}?(?:不低于|大于|>=|>)\s*(\d+(?:\.\d+)?)\s*%/);
  if (posMonthsMatch) {
    const value = num(posMonthsMatch[1]) ?? 50;
    args.positiveMonthsRatioMin = value > 1 ? value / 100 : value;
  }

  return {
    id: "stock_stable",
    name: "股票近1年涨幅稳定性筛选",
    plan: {
      version: 1,
      template: "stock_stable",
      variables: {},
      steps: [
        {
          id: "stocks",
          op: "screen_stable_stocks",
          description: "读取近1年日K线计算涨幅稳定性并排序",
          args,
        },
      ],
      output: { from: "stocks", limit },
    },
  };
}

function matchStockPriceLevelsPlan(query: string): WorkflowTemplateMatch | null {
  if (!/(?:日K|日k|日K线|历史价格|K线)/.test(query)) {
    return null;
  }

  const tailIndex = Math.max(
    query.lastIndexOf("存在"),
    query.lastIndexOf("包含"),
    query.lastIndexOf("出现"),
    query.lastIndexOf("价位")
  );
  const tail = tailIndex >= 0 ? query.slice(tailIndex) : query;
  const priceMatches = Array.from(
    tail.matchAll(/(?<![%\d.])(\d+\.\d{2,4})(?!\d|%)/g)
  );
  const levels = Array.from(
    new Set(
      priceMatches
        .map((item) => Number(item[1]))
        .filter((value) => Number.isFinite(value) && value > 0)
    )
  ).slice(0, 10);

  if (levels.length === 0) {
    return null;
  }

  const requestedLimit = parseOutputLimit(query);
  const args: Record<string, unknown> = {
    levels,
    matchMode: "all",
    months: 2,
  };
  const monthsMatch = query.match(/近\s*(\d+)\s*个?\s*月[^，。]{0,8}(?:日K|K线)/);
  if (monthsMatch) {
    args.months = num(monthsMatch[1]) ?? 2;
  }
  const change60d = parsePercentRange(query, ["涨跌幅", "涨幅"]);
  if (change60d.min !== undefined) args.change60dMin = change60d.min;
  if (change60d.max !== undefined) args.change60dMax = change60d.max;
  if (/排除\s*ST|剔除\s*ST|非\s*ST/i.test(query)) args.excludeSt = true;

  return {
    id: "stock_price_levels",
    name: "股票历史价格集合匹配",
    plan: {
      version: 1,
      template: "stock_price_levels",
      variables: {},
      steps: [
        {
          id: "matches",
          op: "match_price_levels",
          description: "按涨跌幅条件筛选并检查历史日K价位集合",
          args,
        },
      ],
      output: { from: "matches", limit: requestedLimit ?? 5000 },
    },
  };
}

function matchStockScreenPlan(query: string): WorkflowTemplateMatch | null {
  if (!/股票/.test(query) || /基金/.test(query)) {
    return null;
  }

  const requestedLimit = parseOutputLimit(query);
  const outputLimit = Math.min(100, Math.max(1, requestedLimit ?? 100));
  const args: Record<string, unknown> = { limit: outputLimit, sortBy: "percent", sortOrder: "desc" };
  let hasFilter = false;

  const percent = parsePercentRange(query, ["今日涨幅", "当日涨幅", "涨幅", "涨跌幅", "今日涨跌幅"]);
  if (percent.min !== undefined) {
    args.percentMin = percent.min;
    hasFilter = true;
  }
  if (percent.max !== undefined) {
    args.percentMax = percent.max;
    hasFilter = true;
  }

  const turnoverMinMatch = query.match(/换手率[^，。；;]{0,8}?(?:大于|超过|高于|>=|>)\s*(\d+(?:\.\d+)?)\s*%/);
  const turnoverMaxMatch = query.match(/换手率[^，。；;]{0,8}?(?:小于|低于|不超过|<=|<)\s*(\d+(?:\.\d+)?)\s*%/);
  if (turnoverMinMatch) {
    args.turnoverMin = num(turnoverMinMatch[1]);
    hasFilter = true;
  }
  if (turnoverMaxMatch) {
    args.turnoverMax = num(turnoverMaxMatch[1]);
    hasFilter = true;
  }

  const peRange = query.match(/市盈率[^，。；;]{0,10}?(\d+(?:\.\d+)?)\s*(?:到|至|-|~)\s*(\d+(?:\.\d+)?)/);
  if (peRange) {
    args.peMin = num(peRange[1]);
    args.peMax = num(peRange[2]);
    hasFilter = true;
  } else {
    const peMin = query.match(/市盈率[^，。；;]{0,8}?(?:大于|超过|高于|>=|>)\s*(\d+(?:\.\d+)?)/);
    const peMax = query.match(/市盈率[^，。；;]{0,8}?(?:小于|低于|<=|<)\s*(\d+(?:\.\d+)?)/);
    if (peMin) {
      args.peMin = num(peMin[1]);
      hasFilter = true;
    }
    if (peMax) {
      args.peMax = num(peMax[1]);
      hasFilter = true;
    }
  }

  const capMatch = query.match(/总市值[^，。；;]{0,10}?(?:大于|超过|高于|>=|>)\s*(\d+(?:\.\d+)?)\s*(亿|亿元)?/);
  if (capMatch) {
    const value = num(capMatch[1]);
    if (value !== undefined) {
      args.marketCapMin = /亿/.test(capMatch[0]) ? value * 100000000 : value;
      hasFilter = true;
    }
  }
  const capMaxMatch = query.match(/总市值[^，。；;]{0,10}?(?:小于|低于|<=|<)\s*(\d+(?:\.\d+)?)\s*(亿|亿元)?/);
  if (capMaxMatch) {
    const value = num(capMaxMatch[1]);
    if (value !== undefined) {
      args.marketCapMax = /亿/.test(capMaxMatch[0]) ? value * 100000000 : value;
      hasFilter = true;
    }
  }

  if (/排除\s*ST|剔除\s*ST|非\s*ST/i.test(query)) {
    args.excludeSt = true;
    hasFilter = true;
  }
  if (/创业板/.test(query)) {
    args.board = "chinext";
    hasFilter = true;
  } else if (/科创板/.test(query)) {
    args.board = "star";
    hasFilter = true;
  }

  if (!hasFilter) {
    return null;
  }

  if (/(?:计算|自定义|指标|夏普|波动率|排名)/.test(query)) {
    return null;
  }
  if (/(?:市净率|振幅|成交量|成交额)/.test(query)) {
    return null;
  }

  return {
    id: "stock_screen",
    name: "股票快照条件筛选",
    plan: {
      version: 1,
      template: "stock_screen",
      variables: {},
      steps: [
        {
          id: "stocks",
          op: "screen_stocks",
          description: "按行情快照条件筛选股票",
          args,
        },
      ],
      output: { from: "stocks", limit: outputLimit },
    },
  };
}

export function matchWorkflowTemplate(query: string): WorkflowTemplateMatch | null {
  const text = query.trim();

  if (!text) {
    return null;
  }

  return (
    matchFundDrawdownPlan(text) ??
    matchFundStablePlan(text) ??
    matchFundYearHighPlan(text) ??
    matchFundBroadPlan(text) ??
    matchStockStablePlan(text) ??
    matchStockPriceLevelsPlan(text) ??
    matchStockScreenPlan(text)
  );
}

export const workflowTemplateCatalog = [
  "fund_drawdown：基金最大回撤、回撤修复、低位、低净值、成立年限等条件筛选",
  "fund_stable：基金过去N周/月稳定盈利、上涨天数、近期最大回撤筛选",
  "fund_year_high：按最新净值与过去N年历史最高净值筛选基金",
  "fund_broad：基金类型/净值/成立年限/收益范围条件筛选",
  "stock_stable：股票近1年涨幅稳定性筛选（基于真实日K线计算涨幅、上涨月份、回撤、波动率、稳定评分）",
  "stock_price_levels：股票近N个月日K历史价格集合匹配",
  "stock_screen：股票涨幅/换手率/市盈率/市值/ST等快照筛选",
];
