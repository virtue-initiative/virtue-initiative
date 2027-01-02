import { render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import { DataLog } from '../../utils/api/api';
import {
  ConcernBadge,
  getLogCategory,
  getLogHelpAnchor,
  getLogHelpUrl,
  getLogMessage,
  LOG_TYPES,
  LogIcon,
} from './shared';

function log(type: string, data: Record<string, unknown> = {}): DataLog {
  return { id: 'x', device_id: 'd', ts: 0, created_at: 0, type, data };
}

describe('getLogCategory — titles (WEB-041)', () => {
  it('uses the improved, human-readable titles', () => {
    expect(getLogCategory(log('screenshot'))).toBe('Screenshot');
    expect(getLogCategory(log('system_login', { utc_ms: 0 }))).toBe('System Login');
    expect(getLogCategory(log('system_logout', { utc_ms: 0 }))).toBe('System Logout');
    expect(getLogCategory(log('user_stop'))).toBe('Monitoring Stopped by User');
    expect(getLogCategory(log('user_start'))).toBe('Monitoring Resumed by User');
    expect(getLogCategory(log('screenshot_missed'))).toBe('Screenshot Missed');
    expect(getLogCategory(log('repeated_restarts'))).toBe('Repeated Restarts');
    expect(getLogCategory(log('capture_failed'))).toBe('Capture Failed');
    expect(getLogCategory(log('screenshot_skipped'))).toBe('Screenshot Skipped');
    expect(getLogCategory(log('heartbeat'))).toBe('Daily Check-in');
  });

  it('still recognizes the pre-rewrite lifecycle/lifecycle_alert shapes for older stored logs', () => {
    expect(getLogCategory(log('lifecycle', { kind: 'system_login' }))).toBe('System Login');
    expect(getLogCategory(log('lifecycle', { kind: 'system_logout' }))).toBe('System Logout');
    expect(getLogCategory(log('lifecycle', { kind: 'suspend_detected' }))).toBe('Suspend Detected');
    expect(getLogCategory(log('lifecycle_alert', { reason: 'unexpected_gap' }))).toBe(
      'Unexpected Gap',
    );
    expect(getLogCategory(log('lifecycle_alert', { reason: 'user_stop' }))).toBe(
      'Monitoring Stopped by User',
    );
  });
});

describe('getLogMessage (WEB-041)', () => {
  it('builds device-specific messages per log kind', () => {
    expect(getLogMessage(log('heartbeat'), 'Bob’s PC')).toBe(
      'Once a day, your device sends a small update to confirm that monitoring is still active.',
    );
    expect(getLogMessage(log('system_login', { utc_ms: 0 }), 'Bob’s PC')).toBe(
      'Bob’s PC was logged into or started up',
    );
    expect(getLogMessage(log('system_logout', { utc_ms: 0 }), 'Bob’s PC')).toBe(
      'Bob’s PC was logged out of or shut down',
    );
    expect(getLogMessage(log('screenshot_missed'), 'Bob’s PC')).toBe(
      'Bob’s PC missed a scheduled screenshot',
    );
    expect(getLogMessage(log('repeated_restarts', { count: 20 }), 'Bob’s PC')).toBe(
      'Bob’s PC restarted 20 times in quick succession',
    );
    expect(
      getLogMessage(
        log('lifecycle', { kind: 'suspend_detected', duration_ms: 90_000 }),
        'Bob’s PC',
      ),
    ).toContain('2 min');
  });
});

describe('DNS filter events (WEB-041, CORE-029)', () => {
  it.each([
    [
      'dns_filter_inactive',
      'DNS Filter Off',
      'The DNS filter was turned off. The DNS check domain, example.net, on Laptop was no longer blocked.',
    ],
    [
      'dns_filter_active',
      'DNS Filter On',
      'The DNS filter was turned on. The DNS check domain, example.net, on Laptop is now blocked.',
    ],
    [
      'dns_filter_check_removed',
      'DNS Check Removed',
      'The DNS check domain example.net was removed from Laptop, so its DNS filter is no longer being checked.',
    ],
  ])('shows %s as "%s" with a message naming the device and domain', (type, category, message) => {
    const event = log(type, { domain: 'example.net' });
    expect(getLogCategory(event)).toBe(category);
    expect(getLogMessage(event, 'Laptop')).toBe(message);
  });

  it('links each DNS filter category to its help section', () => {
    expect(getLogHelpUrl(log('dns_filter_inactive', { domain: 'example.net' }))).toBe(
      'https://virtueinitiative.org/help/web/log-types#dns-filter-off',
    );
  });
});

describe('protected screens (WEB-041, CORE-038)', () => {
  it('names the device and the cause, and links to the help section', () => {
    const event = log('protected_screen');
    expect(getLogCategory(event)).toBe('Protected Screen');
    expect(getLogMessage(event, 'Pixel')).toBe(
      'An app on Pixel blocked screenshots, so this screen could not be captured.',
    );
    expect(getLogHelpUrl(event)).toBe(
      'https://virtueinitiative.org/help/web/log-types#protected-screen',
    );
  });
});

describe('getLogHelpAnchor / getLogHelpUrl (WEB-041)', () => {
  it('slugifies the category title into an anchor', () => {
    expect(getLogHelpAnchor(log('lifecycle_alert', { reason: 'unexpected_gap' }))).toBe(
      'unexpected-gap',
    );
    expect(getLogHelpAnchor(log('lifecycle_alert', { reason: 'unexpected_stop' }))).toBe(
      'process-stopped-unexpectedly',
    );
    expect(getLogHelpAnchor(log('screenshot'))).toBe('screenshot');
    expect(getLogHelpAnchor(log('screenshot_skipped'))).toBe('screenshot-skipped');
  });

  it('builds a full help URL with the anchor', () => {
    expect(getLogHelpUrl(log('capture_failed'))).toBe(
      'https://virtueinitiative.org/help/web/log-types#capture-failed',
    );
  });
});

describe('LogIcon (WEB-041)', () => {
  it('renders an SVG (not emoji text) for every log type', () => {
    for (const type of LOG_TYPES) {
      const { container, unmount } = render(<LogIcon log={log(type)} />);
      expect(container.querySelector('svg')).toBeTruthy();
      unmount();
    }
  });

  it('renders an SVG for every lifecycle kind and lifecycle_alert reason', () => {
    const samples: DataLog[] = [
      log('lifecycle', { kind: 'system_login' }),
      log('lifecycle', { kind: 'system_logout' }),
      log('lifecycle', { kind: 'suspend_detected' }),
      log('lifecycle_alert', { reason: 'unexpected_gap' }),
      log('lifecycle_alert', { reason: 'unexpected_stop' }),
      log('lifecycle_alert', { reason: 'unexpected_start' }),
      log('lifecycle_alert', { reason: 'user_stop' }),
      log('heartbeat'),
    ];
    for (const sample of samples) {
      const { container, unmount } = render(<LogIcon log={sample} />);
      expect(container.querySelector('svg')).toBeTruthy();
      unmount();
    }
  });
});

describe('log wording (WEB-041, text/)', () => {
  it('keeps the exact category titles', () => {
    expect(getLogCategory(log('screenshot'))).toBe('Screenshot');
    expect(getLogCategory(log('screenshot_skipped'))).toBe('Screenshot Skipped');
    expect(getLogCategory(log('screenshot_missed'))).toBe('Screenshot Missed');
    expect(getLogCategory(log('system_login'))).toBe('System Login');
    expect(getLogCategory(log('system_logout'))).toBe('System Logout');
    expect(getLogCategory(log('user_stop'))).toBe('Monitoring Stopped by User');
    expect(getLogCategory(log('user_start'))).toBe('Monitoring Resumed by User');
    expect(getLogCategory(log('repeated_restarts'))).toBe('Repeated Restarts');
    expect(getLogCategory(log('alert'))).toBe('Alert');
    expect(getLogCategory(log('capture_failed'))).toBe('Capture Failed');
    expect(getLogCategory(log('protected_screen'))).toBe('Protected Screen');
    expect(getLogCategory(log('dns_filter_inactive'))).toBe('DNS Filter Off');
    expect(getLogCategory(log('dns_filter_active'))).toBe('DNS Filter On');
    expect(getLogCategory(log('dns_filter_check_removed'))).toBe('DNS Check Removed');
    expect(getLogCategory(log('dev'))).toBe('Developer');
    expect(getLogCategory(log('heartbeat'))).toBe('Daily Check-in');
    expect(getLogCategory(log('lifecycle', { kind: 'suspend_detected' }))).toBe('Suspend Detected');
    expect(getLogCategory(log('lifecycle_alert', { reason: 'unexpected_gap' }))).toBe(
      'Unexpected Gap',
    );
    expect(getLogCategory(log('lifecycle_alert', { reason: 'unexpected_stop' }))).toBe(
      'Process Stopped Unexpectedly',
    );
    expect(getLogCategory(log('lifecycle_alert', { reason: 'unexpected_start' }))).toBe(
      'Unexpected Restart',
    );
  });

  it('keeps the exact messages', () => {
    expect(getLogMessage(log('screenshot'), 'Laptop')).toBe('Screenshot captured on Laptop');
    expect(getLogMessage(log('screenshot_missed'), 'Laptop')).toBe(
      'Laptop missed a scheduled screenshot',
    );
    expect(getLogMessage(log('screenshot_skipped', { reason: 'static_screen' }), 'Laptop')).toBe(
      'Duplicate screenshot skipped on Laptop',
    );
    expect(
      getLogMessage(log('screenshot_skipped', { reason: 'locked_or_screensaver' }), 'Laptop'),
    ).toBe('Screen locked, screenshot skipped on Laptop');
    expect(getLogMessage(log('screenshot_skipped'), 'Laptop')).toBe('Screenshot skipped on Laptop');
    expect(getLogMessage(log('system_login'), 'Laptop')).toBe(
      'Laptop was logged into or started up',
    );
    expect(getLogMessage(log('system_logout'), 'Laptop')).toBe(
      'Laptop was logged out of or shut down',
    );
    expect(getLogMessage(log('user_stop'), 'Laptop')).toBe('Monitoring stopped by user on Laptop');
    expect(getLogMessage(log('user_start'), 'Laptop')).toBe('Monitoring resumed by user on Laptop');
    expect(getLogMessage(log('repeated_restarts', { count: 3 }), 'Laptop')).toBe(
      'Laptop restarted 3 times in quick succession',
    );
    expect(getLogMessage(log('repeated_restarts'), 'Laptop')).toBe(
      'Laptop restarted repeatedly in quick succession',
    );
    expect(getLogMessage(log('alert'), 'Laptop')).toBe('Alert on Laptop');
    expect(getLogMessage(log('alert', { message: 'Hi' }), 'Laptop')).toBe('Hi');
    expect(getLogMessage(log('capture_failed'), 'Laptop')).toBe(
      'Capture failed repeatedly on Laptop',
    );
    expect(getLogMessage(log('protected_screen'), 'Laptop')).toBe(
      'An app on Laptop blocked screenshots, so this screen could not be captured.',
    );
    expect(getLogMessage(log('dev'), 'Laptop')).toBe('Developer log on Laptop');
    expect(getLogMessage(log('dev', { title: 'T', details: 'D' }), 'Laptop')).toBe('T: D');
    expect(getLogMessage(log('heartbeat'), 'Laptop')).toBe(
      'Once a day, your device sends a small update to confirm that monitoring is still active.',
    );
    expect(getLogMessage(log('lifecycle', { kind: 'suspend_detected' }), 'Laptop')).toBe(
      'Laptop was asleep for a while',
    );
    expect(getLogMessage(log('unknown_type'), 'Laptop')).toBe('This activity has no description yet.');
  });

  it('keeps the exact concern badge labels', () => {
    const { container, unmount } = render(<ConcernBadge level="alert" />);
    expect(container.textContent).toBe('⚠ Alert');
    unmount();
    const high = render(<ConcernBadge level="high" />);
    expect(high.container.textContent).toBe('⚠ High');
    high.unmount();
    const medium = render(<ConcernBadge level="medium" />);
    expect(medium.container.textContent).toBe('Med');
    medium.unmount();
  });
});
