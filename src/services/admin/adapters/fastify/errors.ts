// Every error of the admin server is `{ error: { code, message } }`. The routes send their own;
// this gives the same shape to what Fastify answers by itself: an address it cannot read or does
// not know, a body that is not JSON, too many requests, or an exception. The answer to an
// exception does not say what failed inside, so that goes to the gateway's log.

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { logger } from '../../../../common/logger.js';

const CODES: Readonly<Record<number, string>> = { 413: 'too_large', 415: 'unsupported_media_type', 429: 'rate_limited' };

/** Every limit counts one minute. */
const TOO_MANY = 'Too many requests. Wait a minute.';

export function answerError(error: FastifyError, req: FastifyRequest, reply: FastifyReply): void {
  const status = error.statusCode ?? 500;
  if (status < 500) {
    reply.code(status).send({ error: { code: CODES[status] ?? 'bad_request', message: status === 429 ? TOO_MANY : error.message } });
    return;
  }
  // The pattern of the route, not the address, which can hold what a person typed.
  logger.error('admin request failed', { method: req.method, route: req.routeOptions.url, error: error.message, stack: error.stack });
  reply.code(status).send({ error: { code: 'internal_error', message: 'The gateway could not finish this. Its log has the reason.' } });
}

export function answerErrors(app: FastifyInstance): void {
  app.setErrorHandler(answerError);
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: { code: 'not_found', message: `There is no ${req.method} ${req.url.split('?')[0]}` } });
  });
}
