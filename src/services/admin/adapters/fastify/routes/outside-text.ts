// What Splicedock knows about the tools of MCP servers, and what a person says about it (ADR 0024). An answer counts at once and
// needs no approval: it is a setting of the gateway, like a switch, and only an admin can give one.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

export interface OutsideTextTool {
  readonly name: string;
  readonly changes: boolean;
  /** A person has said so, or has approved the server with this answer. */
  readonly approved: boolean;
  /** How much it looks like a change to the network, from 0 to 1. */
  readonly chance?: number;
  /** What it says about itself. */
  readonly says?: 'reads' | 'changes';
  /** It says that it only reads, and looks very much like a change. */
  readonly contradicts: boolean;
}

export interface OutsideTextServer {
  readonly name: string;
  readonly subjectKey: string;
  /** The version that the tools belong to. */
  readonly subjectDigest: string;
  readonly tools: readonly OutsideTextTool[];
  /** Whether it returns text that others have written. Null while nobody has said. */
  readonly outsideText: boolean | null;
  /** The configuration says so, and no answer can change that. */
  readonly configured: boolean;
  readonly updatedAt: number;
  readonly updatedBy: string | null;
}

export interface OutsideTextCount {
  readonly source: string;
  readonly tool: string;
  readonly kind: 'counted' | 'held' | 'script';
  readonly calls: number;
}

export interface OutsideTextAnswers {
  readonly subjectKey: string;
  readonly subjectDigest: string;
  /** All tools that change something. The others only read. */
  readonly changing?: readonly string[];
  readonly outsideText?: boolean | null;
  readonly by: string;
}

/** What happens to a change after text from outside: nothing without MCP Guard, or it is only counted, or it waits for a person. */
export type OutsideTextMode = 'off' | 'counting' | 'holding';

/** Port supplied by the composition root so the admin layer never imports mcp-guard. */
export interface OutsideTextPort {
  mode(): Promise<OutsideTextMode>;
  servers(): Promise<readonly OutsideTextServer[]>;
  /** What came after such a text in the last days, the most frequent first. */
  counts(days: number): Promise<readonly OutsideTextCount[]>;
  answer(answers: OutsideTextAnswers): Promise<'saved' | 'stale' | 'unknown-tool' | 'not-found'>;
}

/** For the JSON API and the page. */
export const answersBody = z.object({
  subject_key: z.string().min(1).max(512),
  subject_digest: z.string().min(1).max(128),
  changing: z.array(z.string().min(1).max(200)).max(2_000).optional(),
  outside_text: z.boolean().nullable().optional(),
}).strict().refine(body => body.changing !== undefined || body.outside_text !== undefined);

export const toAnswers = (body: z.infer<typeof answersBody>, by: string): OutsideTextAnswers => ({
  subjectKey: body.subject_key, subjectDigest: body.subject_digest, by,
  ...(body.changing === undefined ? {} : { changing: body.changing }),
  ...(body.outside_text === undefined ? {} : { outsideText: body.outside_text }),
});

export const INVALID_ANSWERS = 'Expected subject_key, subject_digest and at least one of changing and outside_text.';

export const ANSWER_REFUSALS = {
  stale: { status: 409, message: 'The server has changed since its tools were listed. List them again.' },
  'unknown-tool': { status: 400, message: 'This server has no such tool.' },
  'not-found': { status: 404, message: 'Nothing is known about this server.' },
} as const;

const MOST_DAYS = 90;
const daysQuery = z.object({ days: z.coerce.number().int().min(1).max(MOST_DAYS).default(30) });

export function registerOutsideTextRoutes(app: FastifyInstance, port: OutsideTextPort): void {
  app.get('/api/v1/outside-text', async (req, reply) => {
    const query = daysQuery.safeParse(req.query);
    if (!query.success) {
      return reply.code(400).send({ error: { code: 'invalid_query', message: `days must be a whole number from 1 to ${MOST_DAYS}` } });
    }
    const [mode, servers, counts] = await Promise.all([port.mode(), port.servers(), port.counts(query.data.days)]);
    return reply.send({
      data: {
        mode,
        servers: servers.map(s => ({
          name: s.name, subject_key: s.subjectKey, subject_digest: s.subjectDigest, outside_text: s.outsideText, configured: s.configured,
          tools: s.tools, updated_at: s.updatedAt, updated_by: s.updatedBy,
        })),
        counts,
      },
    });
  });

  app.post('/api/v1/outside-text', async (req, reply) => {
    if (!req.adminIdentity) {
      return reply.code(401).send({ error: { code: 'unauthorized', message: 'No authenticated identity' } });
    }
    const body = answersBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: { code: 'invalid_body', message: INVALID_ANSWERS } });
    const outcome = await port.answer(toAnswers(body.data, req.adminIdentity));
    if (outcome !== 'saved') {
      const { status, message } = ANSWER_REFUSALS[outcome];
      return reply.code(status).send({ outcome, error: { code: outcome, message } });
    }
    return reply.send({ outcome });
  });
}
