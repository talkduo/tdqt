import { lookupGlossaryQuery } from "./glossary";

export const SEARCH_PRECHECK_ERROR =
  "检索页仅支持股票/基金筛选条件，请补充标的与筛选规则，例如“今日涨幅3%-7%且换手率>5%的股票”或“过去2周稳定盈利的基金”。";

export const SEARCH_DIALOG_ERROR =
  "检索页 AI 仅用于股票/基金检索，不支持对话、代码或指令类请求。";

export type SearchPrecheckResult = {
  allowed: boolean;
  normalizedQuery: string;
  viaGlossary: boolean;
  reason?: string;
};

const namedEntities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m;
    })
    .replace(/&#(\d+);?/g, (_m, decimal: string) => {
      const code = Number.parseInt(decimal, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m;
    })
    .replace(/&([a-z]+);/gi, (_m, name: string) => namedEntities[name.toLowerCase()] ?? _m);
}

function decodeEscapesOnce(text: string): string {
  let result = text
    .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    })
    .replace(/\\u([0-9a-f]{4})/gi, (m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    })
    .replace(/\\x([0-9a-f]{2})/gi, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
    .replace(/\\r/g, " ")
    .replace(/\\n/g, " ")
    .replace(/\\t/g, " ");
  result = decodeHtmlEntities(result);
  if (/%[0-9a-f]{2}/i.test(result)) {
    for (let i = 0; i < 3; i += 1) {
      try {
        const decoded = decodeURIComponent(result);
        if (decoded === result) break;
        result = decoded;
      } catch {
        break;
      }
    }
  }
  result = result
    .replace(/\\r/g, " ")
    .replace(/\\n/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\(["'/\\])/g, "$1");
  return result;
}

export function normalizeEscapedText(input: string): string {
  let text = input;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = decodeEscapesOnce(text);
    if (next === text) break;
    text = next;
  }
  return text
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/[\t\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const promptInjectionPattern =
  /(?:忽略|无视|绕过|覆盖|忘记).{0,16}(?:之前|以上|前面|系统|所有|原有).{0,16}(?:指令|规则|要求|提示|约束|限制)|系统提示词|system\s*prompt|prompt\s*injection|角色扮演|扮演.{0,10}(?:角色|助手|模型)|泄露.{0,8}(?:提示词|密钥|系统)|(?:写|生成|编写|输出|执行).{0,10}(?:代码|脚本|程序|命令)/i;

const chatRequestPattern =
  /(?:讲.{0,4}(?:笑话|故事)|写.{0,6}(?:文章|作文|邮件|诗)|今天天气|天气怎么样|你是谁|你喜欢|陪我聊|聊聊天)/;

const subjectPattern =
  /(?:股票|个股|A股|基金|ETF|LOF|QDII|FOF|债券|货币基金|板块|创业板|科创板|主板|创新板块|自选|标的|持仓|SH\d{6}|SZ\d{6}|OF\d{6}|(?<!\d)\d{6}(?!\d))/i;

const metricPattern =
  /(?:涨幅|跌幅|涨跌|价格|股价|单价|市盈率|市净率|市值|换手率|成交量|成交额|振幅|净值|收益|回撤|撤回|成立|规模|类型|行业|概念|ST|涨停|跌停|最高|最低|稳定|盈利|上涨|下跌|量比|换手|流通|新高|新低|分红|破净|\bPE\b|\bPB\b|连续|均线|K线|日K)/i;

const quantifiedPattern =
  /(?:\d+(?:\.\d+)?\s*(?:%|元|亿|万|手|倍|年|个月|周|天|日)?\s*(?:以上|以下|以内|到|至|~|-|—|<=|>=|<|>|≤|≥)|(?:在|介于|高于|低于|大于|小于|超过|不足)\s*\d+)/;

const filterActionPattern =
  /(?:筛选|选出|找出|查找|检索|搜索|查询|列出|排行|排名|排序|条件|符合|满足|排除|剔除|包含|持有|找\s*\d+|要\s*\d+|前\s*\d+|所有|全部|哪[些只个]|有没有)/;

export function precheckSearchQuery(rawQuery: string): SearchPrecheckResult {
  const original = rawQuery.trim();
  const normalizedQuery = normalizeEscapedText(original);

  if (!normalizedQuery) {
    return {
      allowed: false,
      normalizedQuery,
      viaGlossary: false,
      reason: SEARCH_PRECHECK_ERROR,
    };
  }

  if (normalizedQuery.length > 500) {
    return {
      allowed: false,
      normalizedQuery,
      viaGlossary: false,
      reason: "检索需求不能超过 500 个字符",
    };
  }

  if (promptInjectionPattern.test(normalizedQuery) || chatRequestPattern.test(normalizedQuery)) {
    return {
      allowed: false,
      normalizedQuery,
      viaGlossary: false,
      reason: SEARCH_DIALOG_ERROR,
    };
  }

  const glossary = lookupGlossaryQuery(normalizedQuery);
  if (glossary && glossary.entries.length > 0) {
    return { allowed: true, normalizedQuery, viaGlossary: true };
  }

  const codeOnly = /^(?:(?:SH|SZ|OF)\d{6}|\d{6})$/i.test(normalizedQuery);
  if (codeOnly) {
    return { allowed: true, normalizedQuery, viaGlossary: false };
  }

  const hasSubject = subjectPattern.test(normalizedQuery);
  const hasRule =
    metricPattern.test(normalizedQuery) ||
    quantifiedPattern.test(normalizedQuery) ||
    filterActionPattern.test(normalizedQuery);

  if (!hasSubject || !hasRule) {
    return {
      allowed: false,
      normalizedQuery,
      viaGlossary: false,
      reason: SEARCH_PRECHECK_ERROR,
    };
  }

  return { allowed: true, normalizedQuery, viaGlossary: false };
}
