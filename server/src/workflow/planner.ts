import { StockInputError } from "../stocks";
import { validateWorkflowPlan } from "./engine";
import type { SavedCodeTemplate } from "./codeTemplates";
import type { WorkflowPlan } from "./types";

export type PlannerMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type PlannerComplete = (
  messages: PlannerMessage[]
) => Promise<string>;

const plannerSystemPrompt = `你是 TDQT 的工作流规划器。你的任务是把用户的股票/基金检索需求转换成一个严格合法的 JSON 工作流，不输出解释文字。

工作流 JSON 结构：
{
  "version": 1,
  "variables": { "名称": 值 },
  "steps": [
    { "id": "step1", "op": "算子名", "args": { "参数": "值" }, "description": "说明" }
  ],
  "output": { "from": "step1", "limit": 5000 }
}

规则：
1. 只输出 JSON，不要 markdown 代码块，不要额外说明。
2. 只能使用已有算子，不能发明算子名：
   - screen_stocks：股票快照筛选（percentMin/percentMax、turnoverMin、peMin/peMax、marketCapMin 等，单位见提示）
   - search_glossary：检索本地金融词汇库，args: { query, limit }；返回术语原文定义
   - screen_stable_stocks：股票近N日/近1年涨幅稳定性分析（读取真实日K线计算 return1y/positiveMonthsRatio/upDaysRatio/maxDrawdown1y/volatility1y/stabilityScore，再按稳定评分排序）；用于“过去1年涨幅比较稳定/稳健上涨”；支持 board/priceMin/priceMax/excludeSt/lookbackDays/return1yMin/positiveMonthsRatioMin/maxDrawdown1yMax/sortBy/limit
   - match_price_levels：股票近N个月日K价格集合匹配（levels、matchMode、months、tolerance、maxCandidates 及股票过滤条件）
   - screen_funds：基金筛选（fundType、navBelow/navAbove/navMin/navMax、minAgeYears、return1mMin 等；稳定分析 stableDays；历史回撤 drawdownYears/histMaxDrawdownMin/unrepairedOnly/lowPositionMax/currentDrawdownMin；历史最高净值 highYears/high1yMin/high1yMax，由工具读取真实历史净值计算；limit 最大 5000）
   - get_fund_quote / get_stock_quote / get_stock_klines / get_watchlist：查询类
   - filter：对输入数据做字段过滤，args: { conditions: [{ field, op, value }] }，op 支持 eq/ne/gt/gte/lt/lte/contains/in/notIn/exists/truthy/falsey；默认输入为上一阶段数据
   - sort：args: { by, order: "asc"|"desc" }
   - limit：args: { limit }
   - select：args: { fields: ["..."] }
   - code：代码模板运算，步骤字段 code 是函数体源码，入参为 (rows, params)，必须 return 数组或对象数组；可传 args 作为 params；禁止 require/import/process/fs/fetch/网络请求；执行超时 1s；结果最多 10000 条
   - code_template：复用已保存代码模板，args: { name, ...params }
3. 优先直接用 screen_stocks / screen_funds / match_price_levels 的完整参数，再使用 filter/sort/limit 做后处理。
4. variables 可定义变量，步骤参数中用 "\${变量名}" 引用（整个字符串正好是 "\${变量名}" 时保留原始类型）。
5. 历史最高净值等需要历史数据的条件必须使用 screen_funds 的 highYears/high1yMin/high1yMax；股票涨幅稳定性必须使用 screen_stable_stocks。禁止用 code 步骤猜测行内不存在的字段（如 navHigh1y/yearHigh/return1y）导致结果为空或退化为按当日涨幅排序。
6. 只有现有算子和 filter 无法表达、且确实需要自定义计算时，才使用 code 步骤，并填写 description、templateName、templateDescription 便于复用。代码必须保持每行对象原有字段（如 code/name/nav/price/assetCode 等）不要破坏前端展示字段。
7. 数据完整性：宽泛条件或用户要求全部/完整清单时，limit 传 5000，不要默认只取 100 条；历史回撤不要传 stableDays。
8. 单位：涨跌幅/收益率/回撤百分比用数字（如 40 表示 40%）；市值单位是元（500亿 = 50000000000）；周期 months 单位为月。
9. 步骤数不超过 8 步，from 只能引用之前步骤 id，output.from 引用最后输出步骤 id。

示例 1（模板未覆盖的基金条件）：
{
  "version": 1,
  "variables": { "minAge": 3, "maxNav": 0.8 },
  "steps": [
    { "id": "funds", "op": "screen_funds", "args": { "minAgeYears": "\${minAge}", "navBelow": "\${maxNav}", "limit": 5000 } }
  ],
  "output": { "from": "funds", "limit": 5000 }
}

示例 2（自定义代码运算）：
{
  "version": 1,
  "steps": [
    { "id": "funds", "op": "screen_funds", "args": { "navBelow": 1, "limit": 5000 } },
    {
      "id": "custom",
      "op": "code",
      "from": "funds",
      "description": "计算自定义指标并排序",
      "templateName": "custom_fund_metric",
      "templateDescription": "按自定义指标过滤基金",
      "args": { "threshold": 10 },
      "code": "return rows.filter(r => Number(r.nav) > 0).map(r => ({ ...r }));"
    }
  ],
  "output": { "from": "custom", "limit": 5000 }
}`;

export function parsePlannerPlan(content: string): WorkflowPlan {
  let text = content.trim();

  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    text = fence[1].trim();
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new StockInputError("AI 未返回工作流 JSON");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    throw new StockInputError(
      `工作流 JSON 解析失败：${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StockInputError("工作流必须是 JSON 对象");
  }

  return parsed as WorkflowPlan;
}

export async function planWorkflowWithAi(
  query: string,
  marketContext: string,
  savedTemplates: SavedCodeTemplate[],
  allowedToolOps: string[],
  complete: PlannerComplete
): Promise<WorkflowPlan | null> {
  const templateText =
    savedTemplates.length > 0
      ? savedTemplates
          .slice(0, 8)
          .map(
            (item) =>
              `- ${item.name}：${item.description}\n  代码：${item.code.slice(0, 1200)}`
          )
          .join("\n")
      : "（暂无已保存代码模板）";

  const messages: PlannerMessage[] = [
    { role: "system", content: plannerSystemPrompt },
    {
      role: "user",
      content: `当前市场上下文：${marketContext}\n\n已保存代码模板：\n${templateText}\n\n用户需求：${query}`,
    },
  ];

  let lastError = "";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let content: string;
    try {
      content = await complete(messages);
    } catch (error) {
      if (attempt === 0) {
        lastError = error instanceof Error ? error.message : String(error);
        continue;
      }
      return null;
    }

    try {
      const rawPlan = parsePlannerPlan(content);
      return validateWorkflowPlan(rawPlan, allowedToolOps);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      messages.push({ role: "assistant", content });
      messages.push({
        role: "user",
        content: `上面的工作流不合法：${lastError}。请修正并只输出合法 JSON 工作流。`,
      });
    }
  }

  void lastError;
  return null;
}
