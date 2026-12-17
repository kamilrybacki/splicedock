export interface JudgeCriterion {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly severity: 'low' | 'medium' | 'high';
  readonly enabled: boolean;
}

export function scrubJudgeReason(text: string, key: string | undefined): string {
  return (key ? text.split(key).join('[redacted]') : text).replace(/\s+/gu, ' ').trim().slice(0, 200);
}
