/** What a tool says about itself. */
export interface DescribedTool {
  readonly name: string;
  readonly text: string;
  readonly parameters: readonly string[];
  /** It says itself that it changes something. */
  readonly admits: boolean;
}

export interface ToolEffect {
  /** How much it looks like a tool that changes something, from 0 to 1. Only good for comparing. */
  readonly chance: number;
  /** It looks like one, or it can't be told. About one change in twenty is overlooked. */
  readonly changes: boolean;
  /** It looks so much like one that it is worth a look if it says that it only reads. */
  readonly surely: boolean;
}

/** Says which tools of a server change something. There is one answer per tool. It is a proposal, and a person decides. */
export interface ChangeReader {
  effects(tools: readonly DescribedTool[]): Promise<readonly ToolEffect[]>;
}
