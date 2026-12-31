import { describe, expect, it } from 'vitest';
import {
  renderAccountExistsTemplate,
  renderDeviceLoggedOutTemplate,
} from '../src/lib/email/templates';

const input = {
  appName: 'Virtue Initiative',
  appUrl: 'https://app.example',
  deviceName: "Sam's <phone>",
  devicePlatform: 'android',
};
const tail = [
  '',
  'Open your dashboard: https://app.example',
  '',
  'Thanks,',
  'The Virtue Initiative team',
  '',
  'Manage email preferences: https://app.example/settings',
];

describe('device logged out email wording (API-037)', () => {
  it('says exactly this to the owner (API-037)', () => {
    const email = renderDeviceLoggedOutTemplate({ ...input, recipientName: 'Sam' });
    expect(email.subject).toBe('Device logged out of The Virtue Initiative');
    expect(email.text).toBe(
      [
        'Hi Sam,',
        '',
        'Your device "Sam\'s <phone>" (android) logged out of The Virtue Initiative and is no longer being monitored.',
        'If this was unexpected, check your account activity. If you need help, reach out to help@virtueinitiative.org.',
        ...tail,
      ].join('\n'),
    );
    expect(email.html).toContain('>Device logged out</h1>');
    expect(email.html).toContain('Sam&#39;s &lt;phone&gt;');
    expect(email.html).toContain('>Open dashboard</a>');
  });

  it('says exactly this to a partner (API-037)', () => {
    const line = (owner: string) =>
      `${owner} logged out of the device "Sam's <phone>" (android), so The Virtue Initiative is no longer monitoring it.`;
    const email = renderDeviceLoggedOutTemplate({
      ...input,
      forPartner: true,
      ownerEmail: 'sam@example.com',
    });
    expect(email.text).toBe(
      [
        'Hi,',
        '',
        line('sam@example.com'),
        'Reach out to sam@example.com if this was unexpected.',
        ...tail,
      ].join('\n'),
    );
    const unnamed = renderDeviceLoggedOutTemplate({ ...input, forPartner: true });
    expect(unnamed.text).toContain(line('One of your monitored accounts'));
    expect(unnamed.text).toContain('Reach out to the owner of the device if this was unexpected.');
  });
});

describe('account exists email wording (API-009)', () => {
  it('links the words that reset a forgotten password (API-009)', () => {
    const email = renderAccountExistsTemplate({
      appName: 'Virtue Initiative',
      appUrl: 'https://app.example',
      loginUrl: 'https://app.example/login',
      forgotPasswordUrl: 'https://app.example/forgot',
    });
    expect(email.html).toMatch(
      />Forgot your password\? <a href="https:\/\/app\.example\/forgot" style="[^"]*">Reset it here<\/a>\.<\/p>/,
    );
    expect(email.html).toContain('>Thanks,<br />The Virtue Initiative team<br /><a ');
    expect(email.html).toContain('>Manage email preferences</a></p>');
  });
});
