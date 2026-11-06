import type { ArgumentsHost } from '@nestjs/common';
import { ApiError } from '../db/pg-errors';
import { ApiExceptionFilter } from './api-exception.filter';

function run(error: unknown) {
  let status = 0;
  let body: unknown;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(b: unknown) {
      body = b;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ headers: {}, id: 'req-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new ApiExceptionFilter().catch(error, host);
  return { status, body: body as Record<string, unknown> };
}

describe('ApiExceptionFilter details', () => {
  it('returns the details an ApiError carries, beside the usual shape', () => {
    const { status, body } = run(
      new ApiError(409, 'CUSTOMER_LOCKED', 'Locked.', { details: { heldByName: 'Lena' } }),
    );
    expect(status).toBe(409);
    expect(body).toMatchObject({ code: 'CUSTOMER_LOCKED', details: { heldByName: 'Lena' } });
  });

  it('leaves details out when there are none', () => {
    const { body } = run(new ApiError(404, 'NOPE', 'No.'));
    expect(body).not.toHaveProperty('details');
  });
});
