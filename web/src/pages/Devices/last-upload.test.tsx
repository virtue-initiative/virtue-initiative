import { screen, waitFor } from '@testing-library/preact';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server';
import { TEST_DEVICES } from '../../mocks/fixtures';
import { renderWithClient } from '../../test-utils';
import { Devices } from './index';

vi.mock('../../utils/cache', () => ({
  cacheClient: {
    setSession: vi.fn(),
    cacheQuery: vi.fn(),
    refetch: vi.fn(),
    clearCache: vi.fn().mockResolvedValue(undefined),
    deleteDeviceData: vi.fn().mockResolvedValue(undefined),
    getEventImage: vi.fn().mockResolvedValue(null),
  },
}));

describe('Devices — last upload (WEB-035)', () => {
  it("shows each device's last_batch_at as a relative time, and Never when it is null", async () => {
    server.use(
      http.get('*/device', () =>
        HttpResponse.json([
          { ...TEST_DEVICES[0], last_batch_at: Date.now() - 3 * 60 * 60 * 1000 },
          { ...TEST_DEVICES[1], last_batch_at: null },
        ]),
      ),
    );

    renderWithClient(<Devices />);

    await waitFor(() => expect(screen.getByText('3 hours ago')).toBeInTheDocument());
    expect(screen.getByText('Never')).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });
});
