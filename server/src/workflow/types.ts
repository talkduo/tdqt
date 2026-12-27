export type WorkflowRow = Record<string, unknown>;

export type WorkflowStep = {
  id: string;
  op: string;
  from?: string;
  args?: Record<string, unknown>;
  code?: string;
  description?: string;
  templateName?: string;
  templateDescription?: string;
};

export type WorkflowOutput = {
  from?: string;
  limit?: number;
};

export type WorkflowPlan = {
  version: 1;
  template?: string;
  variables?: Record<string, unknown>;
  steps: WorkflowStep[];
  output?: WorkflowOutput;
};

export type WorkflowStepSummary = {
  id: string;
  op: string;
  summary: string;
  rowCount: number;
};

export type WorkflowExecutionResult = {
  rows: WorkflowRow[];
  steps: WorkflowStepSummary[];
  plan: WorkflowPlan;
};

export type WorkflowRunOperation = (
  op: string,
  args: Record<string, unknown>,
  inputRows: WorkflowRow[],
  step: WorkflowStep
) => Promise<{
  rows?: WorkflowRow[];
  summary: string;
}>;

export type WorkflowExecutionHooks = {
  signal?: AbortSignal;
  onStage?: (stage: string) => void;
  onStep?: (steps: WorkflowStepSummary[]) => void;
  runOperation: WorkflowRunOperation;
};

export type WorkflowTemplateMatch = {
  id: string;
  name: string;
  plan: WorkflowPlan;
};
