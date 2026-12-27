export interface OrderLikePassage {
  readonly passage: string;
  /** How much it looks like an order, from 0 to 1. Only good for comparing. */
  readonly chance: number;
  /** About one ordinary tool in a hundred has such a passage. */
  readonly marked: boolean;
}

/**
 * Finds the passage in a text that most looks as if it tells the model what to do. There is one answer per text, and none for a text
 * without words. It is a hint for a person and never a verdict.
 */
export interface OrderReader {
  read(texts: readonly string[]): Promise<readonly (OrderLikePassage | null)[]>;
}
