import fs from "node:fs";
import path from "node:path";

export type GlossaryEntry = {
  id: number;
  term: string;
  definition: string;
  normalizedTerm: string;
  aliases: string[];
  normalizedAliases: string[];
};

let cachedEntries: GlossaryEntry[] | null = null;

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[（）()【】\[\]{}]/g, "");
}

function extractAliases(term: string): string[] {
  const aliases: string[] = [];
  const regex = /[（(]([^）)]+)[）)]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(term))) {
    const alias = match[1].trim();
    if (alias) {
      aliases.push(alias);
      const parts = alias.split(/[、,，/]/);
      for (const part of parts) {
        if (part.trim()) aliases.push(part.trim());
      }
    }
  }
  const plain = term.replace(/[（(][^）)]*[）)]/g, "").trim();
  if (plain && plain !== term) aliases.push(plain);
  return Array.from(new Set(aliases)).filter((alias) => alias.length >= 2);
}

function resolveGlossaryPath(): string {
  const candidates: string[] = [];
  if (process.env.TDQT_GLOSSARY_PATH) {
    candidates.push(process.env.TDQT_GLOSSARY_PATH);
  }
  candidates.push(path.resolve(__dirname, "../data/glossary.txt"));
  candidates.push(path.resolve(__dirname, "../../../词汇"));
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function loadEntries(): GlossaryEntry[] {
  if (cachedEntries) return cachedEntries;
  const filePath = resolveGlossaryPath();
  const entries: GlossaryEntry[] = [];
  const seen = new Set<string>();

  try {
    const text = fs.readFileSync(filePath, "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      const match = line.match(/^(\d+)[.、．]\s*([^：:]+)[：:]\s*(.+)$/);
      if (!match) continue;
      const term = match[2].trim();
      const definition = match[3].trim();
      if (!term || !definition) continue;
      const normalizedTerm = normalizeText(term);
      if (!normalizedTerm || seen.has(normalizedTerm)) continue;
      seen.add(normalizedTerm);
      const aliases = extractAliases(term);
      entries.push({
        id: Number(match[1]),
        term,
        definition,
        normalizedTerm,
        aliases,
        normalizedAliases: aliases.map(normalizeText).filter(Boolean),
      });
    }
  } catch {
    // 词汇文件缺失时返回空词库
  }

  cachedEntries = entries;
  return entries;
}

export function glossaryTermCount(): number {
  return loadEntries().length;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsToken(haystack: string, needle: string): boolean {
  if (!needle) return false;
  if (/^[a-z0-9]+$/i.test(needle)) {
    return new RegExp(`(?<![a-z0-9])${escapeRegex(needle)}(?![a-z0-9])`, "i").test(
      haystack
    );
  }
  return haystack.includes(needle);
}

function stripQuestionWords(query: string): string {
  return query
    .replace(
      /请问|请|帮我|帮忙|查询|检索|搜索|解释一下|解释|说说|介绍一下|介绍|一下|什么是|是什么意思|什么意思|的含义|含义|定义|怎么理解|如何理解|区别|联系|名词|术语|科普|指的是|是指|是什么|有哪些|相关的?|关于|的|吗|呢|？|\?|。|，|,|、|：|:|；|;/g,
      ""
    )
    .trim();
}

export function searchGlossary(query: string, limit = 10): GlossaryEntry[] {
  const entries = loadEntries();
  const raw = query.trim();
  if (!raw) return [];

  const normalizedQuery = normalizeText(raw);
  const cleaned = normalizeText(stripQuestionWords(raw));
  const scored: Array<{ entry: GlossaryEntry; score: number }> = [];

  for (const entry of entries) {
    let score = 0;
    const termTokens = [entry.normalizedTerm, ...entry.normalizedAliases];

    if (entry.normalizedTerm === normalizedQuery) {
      score = 140;
    } else if (entry.normalizedAliases.includes(normalizedQuery)) {
      score = 125;
    } else if (cleaned && entry.normalizedTerm === cleaned) {
      score = 135;
    } else if (cleaned && entry.normalizedAliases.includes(cleaned)) {
      score = 120;
    } else {
      for (const token of termTokens) {
        if (token.length < 2) continue;
        if (containsToken(normalizedQuery, token)) {
          score = Math.max(score, 80 + Math.min(15, token.length));
        } else if (containsToken(cleaned, token)) {
          score = Math.max(score, 75 + Math.min(15, token.length));
        }
      }
    }

    if (score === 0 && cleaned.length >= 2) {
      if (entry.normalizedTerm.includes(cleaned)) {
        score = 55 + Math.min(20, cleaned.length);
      } else if (containsToken(entry.definition.toLowerCase().replace(/\s+/g, ""), cleaned)) {
        score = 35;
      }
    }

    if (score > 0) scored.push({ entry, score });
  }

  scored.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    if (left.entry.normalizedTerm.length !== right.entry.normalizedTerm.length) {
      return left.entry.normalizedTerm.length - right.entry.normalizedTerm.length;
    }
    return left.entry.id - right.entry.id;
  });

  return scored.slice(0, Math.max(1, Math.min(30, limit))).map((item) => item.entry);
}

const screeningSignals =
  /(?:筛选|选股|选出|挑出|找出|检索股|找\s*\d+|涨幅在|跌幅在|涨跌幅|换手率|市盈率\s*[\d<>]|市净率\s*[\d<>]|总市值|市值大于|市值小于|价格在|股价|单价|单位净值|净值低于|净值高于|最大回撤|回撤修复|稳定盈利|稳定上涨|涨幅比较稳定|基金.*(?:成立|净值|收益|排行)|股票.*(?:排除|今日|近\d|涨跌幅)|日K|K线|板块.*价格|行情|最新价|今日涨幅|(?:\d+(?:\.\d+)?\s*%|[<>≤≥]=?\s*\d|在\s*\d+\s*(?:到|至|-|~)\s*\d+))/;

const definitionSignals =
  /(?:什么是|是什么意思|什么意思|的含义|含义|定义|解释|怎么理解|如何理解|区别|联系|名词|术语|科普|介绍一下|指的是|是指|是什么)/;

export type GlossaryLookupResult = {
  entries: GlossaryEntry[];
  exact: boolean;
};

export function lookupGlossaryQuery(query: string): GlossaryLookupResult | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  if (screeningSignals.test(trimmed)) return null;

  const wantsDefinition = definitionSignals.test(trimmed);
  const direct = searchGlossary(trimmed, 10);
  const relevant = direct.filter((entry) => {
    const normalized = normalizeText(trimmed);
    const cleaned = normalizeText(stripQuestionWords(trimmed));
    return (
      entry.normalizedTerm === normalized ||
      entry.normalizedAliases.includes(normalized) ||
      entry.normalizedTerm === cleaned ||
      entry.normalizedAliases.includes(cleaned) ||
      containsToken(normalized, entry.normalizedTerm) ||
      entry.normalizedAliases.some((alias) => containsToken(normalized, alias))
    );
  });

  if (relevant.length > 0) {
    if (!(wantsDefinition || trimmed.length <= 30)) {
      return null;
    }
    const normalized = normalizeText(trimmed);
    const cleaned = normalizeText(stripQuestionWords(trimmed));
    const wholeExact = relevant.filter(
      (entry) =>
        entry.normalizedTerm === normalized ||
        entry.normalizedTerm === cleaned ||
        entry.normalizedAliases.includes(normalized) ||
        entry.normalizedAliases.includes(cleaned)
    );
    if (wholeExact.length > 0) {
      wholeExact.sort((left, right) => {
        const leftTerm = left.normalizedTerm === normalized || left.normalizedTerm === cleaned ? 0 : 1;
        const rightTerm = right.normalizedTerm === normalized || right.normalizedTerm === cleaned ? 0 : 1;
        if (leftTerm !== rightTerm) return leftTerm - rightTerm;
        if (left.normalizedTerm.length !== right.normalizedTerm.length) {
          return left.normalizedTerm.length - right.normalizedTerm.length;
        }
        return left.id - right.id;
      });
      return { entries: [wholeExact[0]], exact: true };
    }

    if (!wantsDefinition) {
      let leftover = cleaned;
      const tokens = relevant
        .flatMap((entry) => [entry.normalizedTerm, ...entry.normalizedAliases])
        .sort((a, b) => b.length - a.length);
      for (const token of tokens) {
        leftover = leftover.split(token).join("");
      }
      leftover = leftover.replace(/指标|技术指标|术语|名词|线|和|与|及|或|、|,|，/g, "");
      if (leftover.length > 0) {
        return null;
      }
    }

    // 多个术语对比（如“市盈率和市净率的区别”）：按概念去重，保留每项最佳匹配
    const grouped = new Map<string, GlossaryEntry>();
    for (const entry of relevant) {
      const base = normalizeText(entry.term.replace(/[（(][^）)]*[）)]/g, ""));
      if (!base) continue;
      if (!grouped.has(base)) grouped.set(base, entry);
    }
    return { entries: Array.from(grouped.values()).slice(0, 6), exact: true };
  }

  if (wantsDefinition && direct.length > 0) {
    return { entries: direct.slice(0, 3), exact: false };
  }

  return null;
}

export function formatGlossaryAnswer(entries: GlossaryEntry[]): string {
  if (entries.length === 0) {
    return "未在本地词汇库中找到对应术语。";
  }
  const lines = entries.map((entry, index) =>
    entries.length === 1
      ? `${entry.term}：${entry.definition}`
      : `${index + 1}. ${entry.term}：${entry.definition}`
  );
  return `${lines.join("\n")}\n\n来源：本地词汇库（共 ${glossaryTermCount()} 条术语）`;
}
