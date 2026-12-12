import { describe, expect, it, jest } from '@jest/globals';

import { reportingThatNeverThrows } from '../../services/report-safely';

describe('reportingThatNeverThrows', () => {
  it('hands every error to the reporter, unchanged', () => {
    const reportError = jest.fn<(error: unknown) => void>();
    const report = reportingThatNeverThrows(reportError);
    const error = new Error('boom');

    report(error);
    report('not an error');

    expect(reportError.mock.calls).toEqual([[error], ['not an error']]);
  });

  it('drops what a throwing reporter throws', () => {
    const reportError = jest.fn<(error: unknown) => void>(() => {
      throw new Error('logger');
    });
    const report = reportingThatNeverThrows(reportError);

    expect(() => report(new Error('boom'))).not.toThrow();
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('drops a non-error a reporter throws as well', () => {
    const report = reportingThatNeverThrows(() => {
      throw 'a string';
    });

    expect(() => report(new Error('boom'))).not.toThrow();
  });
});
