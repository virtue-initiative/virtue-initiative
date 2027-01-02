import { t, tx } from '../../generated/text';
import { DigestFrequency, TamperSeverity } from '../email-domain';
import { oneLine } from '../../../../shared-web/text';

// Mirrors the app's warm institutional palette (shared-web/tokens.css) so
// transactional emails match the product's actual branding.
const EMAIL_COLORS = {
  text: '#1b1a16', // --text
  textMuted: '#6a6655', // --text-muted
  textOnAccent: '#fbf7ea', // --paper-3 (matches .vi-btn--primary's text color)
  accent: '#1e3a2e', // --accent / --forest
  pageBg: '#f4efe3', // --bg / --paper
  surface: '#fbf7ea', // --surface / --paper-3
  border: '#d9d1bc', // --border
  danger: '#9b2c2c',
  dangerBg: '#f6e3df',
  warning: '#7a5200',
  warningBg: '#f5ebd0',
} as const;

// Mirrors --font / --font-serif in shared-web/tokens.css. Custom web fonts
// aren't loaded in most email clients, so these fall back to the same
// generic stacks the app itself falls back to.
const EMAIL_FONTS = {
  sans: "'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  serif: "'Source Serif 4', Georgia, serif",
} as const;

// API-077: a long name must not push what happened out of a subject.
function inSubject(value: string) {
  return oneLine(value, 60);
}

// Bold, italics and line breaks arrive as private use characters (see docs/text.md).
const FORMAT_HTML = ['<strong>', '</strong>', '<b>', '</b>', '<em>', '</em>', '<br />'];
const FORMAT_MARKS = /[\uE000-\uE006]/g;
const formatHtml = (html: string) =>
  html.replace(FORMAT_MARKS, (mark) => FORMAT_HTML[mark.charCodeAt(0) - 0xe000]);
const formatText = (text: string) =>
  text.replace(FORMAT_MARKS, (mark) => (mark === '\uE006' ? '\n' : ''));

function inlineStyle(rules: Record<string, string>) {
  return Object.entries(rules)
    .map(([key, value]) => `${key}:${value}`)
    .join(';');
}

function themedLink(url: string, label: string) {
  return `<a href="${escapeHtml(url)}" style="${inlineStyle({
    color: EMAIL_COLORS.accent,
    'text-decoration': 'none',
  })}">${escapeHtml(label)}</a>`;
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const HELP_EMAIL = 'help@virtueinitiative.org';
const HELP_LINE = t('api.email.help_line', { email: HELP_EMAIL });

function paragraph(text: string) {
  return `<p style="${inlineStyle({
    margin: '0 0 16px 0',
    color: EMAIL_COLORS.text,
    'font-size': '16px',
    'line-height': '1.5',
  })}">${escapeHtml(text)}</p>`;
}

// Mirrors .vi-btn--primary in shared-web/components/Button/Button.css.
// `compact` is a smaller button for the repeated links inside a list of sections.
function actionButton(url: string, label: string, options: { compact?: boolean } = {}) {
  const compact = options.compact ?? false;
  return `<p style="${inlineStyle({ margin: compact ? '0' : '0 0 16px 0' })}"><a href="${escapeHtml(url)}" style="${inlineStyle(
    {
      display: 'inline-block',
      background: EMAIL_COLORS.accent,
      color: EMAIL_COLORS.textOnAccent,
      'text-decoration': 'none',
      'font-weight': '500',
      'font-size': compact ? '13px' : '14px',
      'letter-spacing': '0.005em',
      'line-height': '1',
      padding: compact ? '9px 12px' : '11px 13px',
      'border-radius': '2px',
    },
  )}">${escapeHtml(label)}</a></p>`;
}

function listItem(text: string) {
  return `<li style="${inlineStyle({
    margin: '0 0 8px 0',
    color: EMAIL_COLORS.text,
    'font-size': '14px',
    'line-height': '1.5',
  })}">${escapeHtml(text)}</li>`;
}

function normalizeAppName(appName: string) {
  const trimmed = appName.trim().replace(/^the\s+/i, '');
  return `The ${trimmed}`;
}

function renderEmailDocument(input: {
  appName: string;
  headline: string;
  contentHtml: string;
  appUrl: string;
}) {
  return formatHtml(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(input.headline)}</title>
  </head>
  <body style="${inlineStyle({
    margin: '0',
    padding: '24px',
    background: EMAIL_COLORS.pageBg,
    'font-family': EMAIL_FONTS.sans,
    color: EMAIL_COLORS.text,
  })}">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="${inlineStyle({ 'border-collapse': 'collapse' })}">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="${inlineStyle(
            {
              'max-width': '640px',
              'border-collapse': 'collapse',
            },
          )}">
            <tr>
              <td style="${inlineStyle({ padding: '0 0 16px 0' })}">
                <p style="${inlineStyle({
                  margin: '0',
                  color: EMAIL_COLORS.textMuted,
                  'font-size': '12px',
                  'font-weight': '600',
                })}">${escapeHtml(input.appName)}</p>
              </td>
            </tr>
            <tr>
              <td style="${inlineStyle({
                background: EMAIL_COLORS.surface,
                border: `1px solid ${EMAIL_COLORS.border}`,
                'border-radius': '4px',
                padding: '20px',
              })}">
                <h1 style="${inlineStyle({
                  margin: '0 0 16px 0',
                  'font-family': EMAIL_FONTS.serif,
                  'font-size': '28px',
                  'font-weight': '400',
                  'line-height': '1.15',
                  'letter-spacing': '-0.01em',
                  color: EMAIL_COLORS.text,
                })}">${escapeHtml(input.headline)}</h1>
                ${input.contentHtml}
              </td>
            </tr>
            <tr>
              <td style="${inlineStyle({ padding: '14px 2px 0 2px' })}">
                <p style="${inlineStyle({
                  margin: '0',
                  color: EMAIL_COLORS.textMuted,
                  'font-size': '12px',
                  'line-height': '1.5',
                })}">
                  ${themedLink(input.appUrl, t('api.email.open_app', { app: input.appName }))}
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`);
}

function getSettingsUrl(appUrl: string) {
  const baseUrl = appUrl.endsWith('/') ? appUrl : `${appUrl}/`;
  return new URL('settings', baseUrl).toString();
}

function withFooter(input: {
  textLines: string[];
  htmlSections: string[];
  appName: string;
  appUrl: string;
  headline: string;
}) {
  const settingsUrl = getSettingsUrl(input.appUrl);
  const contentHtml = [
    ...input.htmlSections,
    `<p style="${inlineStyle({
      margin: '8px 0 0 0',
      padding: '16px 0 0 0',
      'border-top': `1px solid ${EMAIL_COLORS.border}`,
      color: EMAIL_COLORS.textMuted,
      'font-size': '12px',
      'line-height': '1.6',
    })}">${escapeHtml(t('api.email.thanks'))}<br />${escapeHtml(t('api.email.team', { app: input.appName }))}<br />${themedLink(settingsUrl, t('api.email.preferences'))}</p>`,
  ].join('');

  return {
    text: formatText(
      [
        ...input.textLines,
        '',
        t('api.email.thanks'),
        t('api.email.team', { app: input.appName }),
        '',
        t('api.email.preferences_line', { url: settingsUrl }),
      ].join('\n'),
    ),
    html: renderEmailDocument({
      appName: input.appName,
      headline: input.headline,
      appUrl: input.appUrl,
      contentHtml,
    }),
  };
}

export function renderEmailVerificationTemplate(input: {
  appName: string;
  recipientName?: string | null;
  verifyUrl: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.verify_headline'),
    textLines: [greeting, '', t('api.email.verify_text_intro', { app: appName }), input.verifyUrl],
    htmlSections: [
      paragraph(greeting),
      paragraph(t('api.email.verify_html_intro', { app: appName })),
      actionButton(input.verifyUrl, t('api.email.verify_button')),
      `<p style="${inlineStyle({
        margin: '0 0 16px 0',
        color: EMAIL_COLORS.textMuted,
        'font-size': '13px',
        'line-height': '1.5',
      })}">${t('api.email.verify_html_fallback')} ${themedLink(input.verifyUrl, input.verifyUrl)}</p>`,
    ],
  });

  return {
    subject: t('api.email.verify_subject', { app: appName.replace('The', '').trim() }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderPasswordResetTemplate(input: {
  appName: string;
  recipientName?: string | null;
  resetUrl: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.reset_headline'),
    textLines: [
      greeting,
      '',
      t('api.email.reset_text_intro'),
      input.resetUrl,
      '',
      t('api.email.reset_ignore'),
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(t('api.email.reset_html_intro')),
      actionButton(input.resetUrl, t('api.email.common.reset_password_button')),
      paragraph(t('api.email.reset_ignore')),
    ],
  });

  return {
    subject: t('api.email.reset_subject', { app: appName.replace('The', '').trim() }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderPasswordChangedTemplate(input: {
  appName: string;
  recipientName?: string | null;
  forgotPasswordUrl: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const summary = t('api.email.changed_summary');
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.changed_headline'),
    textLines: [
      greeting,
      '',
      summary,
      '',
      t('api.email.changed_text_reset', { url: input.forgotPasswordUrl }),
      HELP_LINE,
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(summary),
      paragraph(`${t('api.email.changed_html_reset')} ${HELP_LINE}`),
      actionButton(input.forgotPasswordUrl, t('api.email.common.reset_password_button')),
    ],
  });

  return {
    subject: t('api.email.changed_subject', { app: appName.replace('The', '').trim() }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderEmailChangeRequestedTemplate(input: {
  appName: string;
  recipientName?: string | null;
  newEmail: string;
  forgotPasswordUrl: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const summary = t('api.email.change_summary', { email: input.newEmail });
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.change_headline'),
    textLines: [
      greeting,
      '',
      summary,
      '',
      t('api.email.change_did_this'),
      t('api.email.change_text_did_not', { url: input.forgotPasswordUrl }),
      HELP_LINE,
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(summary),
      paragraph(
        `${t('api.email.change_did_this')} ${t('api.email.change_html_did_not')} ${HELP_LINE}`,
      ),
      actionButton(input.forgotPasswordUrl, t('api.email.common.reset_password_button')),
    ],
  });

  return {
    subject: t('api.email.change_subject', { app: appName.replace('The', '').trim() }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderAccountExistsTemplate(input: {
  appName: string;
  recipientName?: string | null;
  loginUrl: string;
  forgotPasswordUrl: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const intro = t('api.email.exists_intro', { app: appName });
  const ignore = `${t('api.email.common.ignore_unexpected')} ${HELP_LINE}`;
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.exists_headline'),
    textLines: [
      greeting,
      '',
      intro,
      '',
      t('api.email.exists_text_login', { url: input.loginUrl }),
      t('api.email.exists_text_forgot', { url: input.forgotPasswordUrl }),
      '',
      ignore,
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(intro),
      actionButton(input.loginUrl, t('api.email.exists_button')),
      `<p style="${inlineStyle({
        margin: '0 0 16px 0',
        color: EMAIL_COLORS.textMuted,
        'font-size': '13px',
        'line-height': '1.5',
      })}">${tx('api.email.exists_forgot_line', {
        reset: (words) => themedLink(input.forgotPasswordUrl, words),
      }).join('')}</p>`,
      paragraph(ignore),
    ],
  });

  return {
    subject: t('api.email.exists_subject', { app: appName.replace('The', '').trim() }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderEmailInUseTemplate(input: {
  appName: string;
  recipientName?: string | null;
  forgotPasswordUrl: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const intro = t('api.email.in_use_intro', { app: appName });
  const ignore = `${t('api.email.common.ignore_unexpected')} ${HELP_LINE}`;
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.in_use_headline'),
    textLines: [
      greeting,
      '',
      intro,
      '',
      t('api.email.in_use_text_forgot', { url: input.forgotPasswordUrl }),
      '',
      ignore,
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(intro),
      actionButton(input.forgotPasswordUrl, t('api.email.common.reset_password_button')),
      paragraph(ignore),
    ],
  });

  return {
    subject: t('api.email.in_use_subject', { app: appName.replace('The', '').trim() }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderPartnerInviteTemplate(input: {
  ownerName?: string | null;
  ownerEmail: string;
  appName: string;
  inviteUrl: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const inviter = input.ownerName?.trim() || input.ownerEmail;
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.invite_headline', { inviter }),
    textLines: [
      t('api.email.invite_text_intro', { inviter, app: appName }),
      '',
      t('api.email.invite_text_open', { url: input.inviteUrl }),
    ],
    htmlSections: [
      paragraph(t('api.email.invite_html_intro', { inviter, app: appName })),
      actionButton(input.inviteUrl, t('api.email.invite_button')),
    ],
  });

  return {
    subject: t('api.email.invite_subject', { inviter: inSubject(inviter), app: appName }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderPartnerAcceptedTemplate(input: {
  partnerName?: string | null;
  partnerEmail: string;
  appName: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const partner = input.partnerName?.trim() || input.partnerEmail;
  const summary = t('api.email.accepted_summary', { partner: inSubject(partner) });
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.accepted_headline'),
    textLines: [summary, '', t('api.email.accepted_text_dashboard', { url: input.appUrl })],
    htmlSections: [
      paragraph(summary),
      actionButton(input.appUrl, t('api.email.common.open_dashboard_button')),
    ],
  });

  return {
    subject: t('api.email.accepted_subject', {
      partner: inSubject(partner),
      app: appName.replace('The', '').trim(),
    }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderPartnerRemovedTemplate(input: {
  recipientName?: string | null;
  otherName?: string | null;
  otherEmail: string;
  /** True when the recipient is the monitored account that the partner left. */
  forOwner: boolean;
  appName: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const other = input.otherName?.trim() || input.otherEmail;
  const summary = input.forOwner
    ? t('api.email.removed_owner_summary', { other, app: appName })
    : t('api.email.removed_partner_summary', { other, app: appName });
  const followup = input.forOwner
    ? `${t('api.email.common.reach_out_unexpected', { name: other })} ${HELP_LINE}`
    : t('api.email.common.reach_out_questions', { name: other });
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.removed_headline'),
    textLines: [
      greeting,
      '',
      summary,
      followup,
      '',
      t('api.email.common.open_dashboard_line', { url: input.appUrl }),
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(summary),
      paragraph(followup),
      actionButton(input.appUrl, t('api.email.common.open_dashboard_button')),
    ],
  });

  return {
    subject: t('api.email.removed_subject', { other: inSubject(other) }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderAccountDeletedTemplate(input: {
  recipientName?: string | null;
  ownerName?: string | null;
  ownerEmail: string;
  appName: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const owner = input.ownerName?.trim() || input.ownerEmail;
  const summary = t('api.email.account_deleted_summary', { owner, app: appName });
  const followup = t('api.email.common.reach_out_questions', { name: owner });
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.account_deleted_headline'),
    textLines: [
      greeting,
      '',
      summary,
      followup,
      '',
      t('api.email.common.open_dashboard_line', { url: input.appUrl }),
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(summary),
      paragraph(followup),
      actionButton(input.appUrl, t('api.email.common.open_dashboard_button')),
    ],
  });

  return {
    subject: t('api.email.account_deleted_subject', { owner }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderDeviceDeletedTemplate(input: {
  appName: string;
  appUrl: string;
  recipientName?: string | null;
  deviceName: string;
  devicePlatform: string;
  ownerName?: string | null;
  ownerEmail?: string;
  forPartner?: boolean;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const owner = input.ownerName?.trim() || input.ownerEmail;
  const device = { device: input.deviceName, platform: input.devicePlatform, app: appName };
  const deviceLine = input.forPartner
    ? owner != null
      ? t('api.email.deleted_partner_line', { ...device, owner })
      : t('api.email.deleted_partner_unnamed_line', device)
    : t('api.email.deleted_yours_line', device);
  const followup = input.forPartner
    ? owner != null
      ? t('api.email.common.reach_out_unexpected', { name: owner })
      : t('api.email.common.reach_out_owner_unexpected')
    : `${t('api.email.common.check_activity')} ${HELP_LINE}`;
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.deleted_headline'),
    textLines: [
      greeting,
      '',
      deviceLine,
      followup,
      '',
      t('api.email.common.open_dashboard_line', { url: input.appUrl }),
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(deviceLine),
      paragraph(followup),
      actionButton(input.appUrl, t('api.email.common.open_dashboard_button')),
    ],
  });

  return {
    subject: t('api.email.deleted_subject', { app: appName }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderDeviceLoggedOutTemplate(input: {
  appName: string;
  appUrl: string;
  recipientName?: string | null;
  deviceName: string;
  devicePlatform: string;
  ownerName?: string | null;
  ownerEmail?: string;
  forPartner?: boolean;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const owner = input.ownerName?.trim() || input.ownerEmail;
  const device = { device: input.deviceName, platform: input.devicePlatform, app: appName };
  const deviceLine = !input.forPartner
    ? t('api.email.logged_out_yours', device)
    : owner === undefined
      ? t('api.email.logged_out_partner_unnamed', device)
      : t('api.email.logged_out_partner', { ...device, owner });
  const followup = !input.forPartner
    ? `${t('api.email.common.check_activity')} ${HELP_LINE}`
    : owner === undefined
      ? t('api.email.common.reach_out_owner_unexpected')
      : t('api.email.common.reach_out_unexpected', { name: owner });
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.logged_out_headline'),
    textLines: [
      greeting,
      '',
      deviceLine,
      followup,
      '',
      t('api.email.common.open_dashboard_line', { url: input.appUrl }),
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(deviceLine),
      paragraph(followup),
      actionButton(input.appUrl, t('api.email.common.open_dashboard_button')),
    ],
  });

  return {
    subject: t('api.email.logged_out_subject', { app: appName }),
    text: footer.text,
    html: footer.html,
  };
}

function formatEmailTime(ms: number) {
  const date = new Date(ms);
  const day = date.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const time = date.toLocaleTimeString('en-US', {
    timeZone: 'UTC',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${day} at ${time} UTC`;
}

export function renderDeviceSignedBackInTemplate(input: {
  appName: string;
  appUrl: string;
  recipientName?: string | null;
  deviceName: string;
  devicePlatform: string;
  /** When the device signed out, or last uploaded if it never signed out. */
  awaySince?: number | null;
  /** True when awaySince is the sign-out time, false when it is the last upload. */
  signedOut?: boolean;
  ownerName?: string | null;
  ownerEmail?: string;
  forPartner?: boolean;
}) {
  const appName = normalizeAppName(input.appName);
  const greeting = input.recipientName
    ? t('api.email.greeting_name', { name: input.recipientName })
    : t('api.email.common.greeting');
  const owner = input.ownerName?.trim() || input.ownerEmail;
  const device = { device: input.deviceName, platform: input.devicePlatform, app: appName };
  const signedBackInLine = input.forPartner
    ? owner != null
      ? t('api.email.signed_back_partner_line', { ...device, owner })
      : t('api.email.signed_back_partner_unnamed_line', device)
    : t('api.email.signed_back_yours_line', device);
  const gapLine =
    input.awaySince == null
      ? t('api.email.signed_back_gap_none')
      : input.signedOut
        ? t('api.email.signed_back_gap_signed_out', { time: formatEmailTime(input.awaySince) })
        : t('api.email.signed_back_gap_last_report', {
            app: appName,
            time: formatEmailTime(input.awaySince),
          });
  const followup = input.forPartner
    ? owner != null
      ? t('api.email.signed_back_partner_followup', { owner })
      : t('api.email.signed_back_partner_unnamed_followup')
    : `${t('api.email.signed_back_yours_followup')} ${HELP_LINE}`;
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.signed_back_headline'),
    textLines: [
      greeting,
      '',
      signedBackInLine,
      gapLine,
      followup,
      '',
      t('api.email.common.open_dashboard_line', { url: input.appUrl }),
    ],
    htmlSections: [
      paragraph(greeting),
      paragraph(signedBackInLine),
      paragraph(gapLine),
      paragraph(followup),
      actionButton(input.appUrl, t('api.email.common.open_dashboard_button')),
    ],
  });

  return {
    subject: t('api.email.signed_back_subject', { app: appName }),
    text: footer.text,
    html: footer.html,
  };
}

// The alert, locked password and DNS filter emails. Each place keeps its own keys.
const ALERT_KEYS = {
  critical: {
    headline: 'api.email.alert_headline_critical',
    subject: 'api.email.alert_subject_critical',
    line: 'api.email.alert_line_critical',
  },
  warning: {
    headline: 'api.email.alert_headline_warning',
    subject: 'api.email.alert_subject_warning',
    line: 'api.email.alert_line_warning',
  },
  info: {
    headline: 'api.email.alert_headline_info',
    subject: 'api.email.alert_subject_info',
    line: 'api.email.alert_line_info',
  },
} as const;

export function renderTamperAlertTemplate(input: {
  type: string;
  severity: TamperSeverity;
  ownerName?: string | null;
  ownerEmail: string;
  deviceName: string;
  title: string;
  details?: string | null;
  appName: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const owner = input.ownerName?.trim() || input.ownerEmail;
  // API-038
  const limitNote = input.type === 'screenshot' ? t('api.email.alert_limit_note') : null;
  const detailText = input.details?.trim();
  const keys = ALERT_KEYS[input.severity];
  const headline = t(keys.headline);
  const line = t(keys.line, { owner });
  const deviceLine = t('api.email.alert_device_line', { device: input.deviceName });
  // API-038: nothing was found on a protected screen, so its alert must not say so.
  const note = t(
    input.type === 'protected_screen'
      ? 'api.email.alert_note_screen'
      : 'api.email.alert_note_check',
  );
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline,
    textLines: [
      line,
      deviceLine,
      input.title,
      ...(detailText ? ['', detailText] : []),
      '',
      note,
      '',
      t('api.email.alert_text_review', { url: input.appUrl }),
      ...(limitNote ? ['', limitNote] : []),
    ],
    htmlSections: [
      paragraph(line),
      paragraph(deviceLine),
      paragraph(input.title),
      ...(detailText ? [paragraph(detailText)] : []),
      paragraph(note),
      actionButton(input.appUrl, t('api.email.alert_button')),
      ...(limitNote ? [paragraph(limitNote)] : []),
    ],
  });
  return {
    subject: t(keys.subject, { owner: inSubject(owner), title: input.title }),
    text: footer.text,
    html: footer.html,
  };
}

export function renderLockedPasswordAccessedTemplate(input: {
  ownerName?: string | null;
  ownerEmail: string;
  label: string;
  appName: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const owner = input.ownerName?.trim() || input.ownerEmail;
  const line = t('api.email.locked_line', { owner, label: input.label });
  const encouragement = t('api.email.common.encouragement');
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.locked_headline'),
    textLines: [
      line,
      '',
      encouragement,
      '',
      t('api.email.common.review_account_line', { url: input.appUrl }),
    ],
    htmlSections: [
      paragraph(line),
      paragraph(encouragement),
      actionButton(input.appUrl, t('api.email.common.review_account_button')),
    ],
  });
  return {
    subject: t('api.email.locked_subject', { owner: inSubject(owner) }),
    text: footer.text,
    html: footer.html,
  };
}

export type DnsFilterCheckChange =
  | { kind: 'cleared'; domain: string }
  | { kind: 'changed'; domain: string; newDomain: string }
  | { kind: 'device_off'; domain: string; deviceName: string };

// API-020, API-030: sent the moment the owner weakens their DNS filter check, so a
// quick off-and-on between two device checks still reaches the partner.
export function renderDnsFilterCheckChangedTemplate(input: {
  ownerName?: string | null;
  ownerEmail: string;
  change: DnsFilterCheckChange;
  appName: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const owner = input.ownerName?.trim() || input.ownerEmail;
  const { change } = input;
  const line =
    change.kind === 'cleared'
      ? t('api.email.dns_line_cleared', { owner, domain: change.domain, app: appName })
      : change.kind === 'changed'
        ? t('api.email.dns_line_changed', {
            owner,
            domain: change.domain,
            new_domain: change.newDomain,
          })
        : t('api.email.dns_line_device_off', { owner, device: change.deviceName, app: appName });
  const followup = t('api.email.dns_followup');
  const encouragement = t('api.email.common.encouragement');
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.dns_headline'),
    textLines: [
      line,
      followup,
      '',
      encouragement,
      '',
      t('api.email.common.review_account_line', { url: input.appUrl }),
    ],
    htmlSections: [
      paragraph(line),
      paragraph(followup),
      paragraph(encouragement),
      actionButton(input.appUrl, t('api.email.common.review_account_button')),
    ],
  });
  return {
    subject:
      change.kind === 'changed'
        ? t('api.email.dns_subject_changed', { owner })
        : t('api.email.dns_subject_off', { owner }),
    text: footer.text,
    html: footer.html,
  };
}

type StatTone = 'danger' | 'warning';

// A row of equal tiles, each a big number over a label. A toned tile is tinted
// only when its number is above zero, so an all-clear report stays quiet and a
// problem is the first thing the eye lands on.
function statRow(stats: Array<{ value: number; label: string; tone?: StatTone }>) {
  const cells = stats
    .map(({ value, label, tone }) => {
      const active = tone !== undefined && value > 0;
      const color = !active
        ? EMAIL_COLORS.text
        : tone === 'danger'
          ? EMAIL_COLORS.danger
          : EMAIL_COLORS.warning;
      const background = !active
        ? EMAIL_COLORS.pageBg
        : tone === 'danger'
          ? EMAIL_COLORS.dangerBg
          : EMAIL_COLORS.warningBg;
      return `<td width="${Math.floor(100 / stats.length)}%" style="${inlineStyle({
        background,
        'border-radius': '4px',
        padding: '12px 14px',
        'vertical-align': 'top',
      })}">
        <div style="${inlineStyle({
          'font-family': EMAIL_FONTS.serif,
          'font-size': '28px',
          'line-height': '1.1',
          color,
        })}">${escapeHtml(value.toLocaleString('en-US'))}</div>
        <div style="${inlineStyle({
          'margin-top': '4px',
          'font-size': '12px',
          'line-height': '1.3',
          color: active ? color : EMAIL_COLORS.textMuted,
        })}">${escapeHtml(label)}</div>
      </td>`;
    })
    .join('');

  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="${inlineStyle(
    {
      'border-collapse': 'separate',
      'border-spacing': '6px 0',
      margin: '0 -6px 16px -6px',
      width: 'calc(100% + 12px)',
    },
  )}"><tr>${cells}</tr></table>`;
}

function missingLogsCallout(heading: string, entries: Array<{ name: string; detail?: string }>) {
  const items = entries
    .map(
      ({ name, detail }) =>
        `<li style="${inlineStyle({
          margin: '0 0 4px 0',
          color: EMAIL_COLORS.text,
          'font-size': '14px',
          'line-height': '1.5',
        })}">${escapeHtml(name)}${
          detail
            ? ` <span style="${inlineStyle({ color: EMAIL_COLORS.textMuted })}">${escapeHtml(detail)}</span>`
            : ''
        }</li>`,
    )
    .join('');

  return `<div style="${inlineStyle({
    margin: '0 0 16px 0',
    padding: '12px 14px',
    background: EMAIL_COLORS.warningBg,
    'border-left': `3px solid ${EMAIL_COLORS.warning}`,
    'border-radius': '2px',
  })}">
    <p style="${inlineStyle({
      margin: '0 0 8px 0',
      color: EMAIL_COLORS.warning,
      'font-size': '13px',
      'font-weight': '600',
      'line-height': '1.4',
    })}">${escapeHtml(heading)}</p>
    <ul style="${inlineStyle({ margin: '0', padding: '0 0 0 18px' })}">${items}</ul>
  </div>`;
}

const DIGEST_KEYS = {
  weekly: {
    summary: 'api.email.digest_weekly_summary',
    intro: 'api.email.digest_weekly_intro',
    headline: 'api.email.digest_weekly_headline',
    subject: 'api.email.digest_weekly_subject',
    missingHeading: 'api.email.digest_weekly_missing_heading',
  },
  daily: {
    summary: 'api.email.digest_daily_summary',
    intro: 'api.email.digest_daily_intro',
    headline: 'api.email.digest_daily_headline',
    subject: 'api.email.digest_daily_subject',
    missingHeading: 'api.email.digest_daily_missing_heading',
  },
} as const;

export function renderPartnerDigestTemplate(input: {
  cadence: DigestFrequency;
  partnerSummaries: Array<{
    ownerName?: string | null;
    ownerEmail: string;
    approxScreenshotCount: number;
    tamperCounts: Record<TamperSeverity, number>;
    /**
     * Devices with no logs in the period. `days` lists the days missing, for a weekly digest;
     * it is empty for a daily one, where the whole period is missing.
     */
    missingLogs: Array<{ deviceName: string; days: string[] }>;
    /** Web app report covering this digest's day or week for this person. */
    reportUrl: string;
  }>;
  appName: string;
  appUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const keys = DIGEST_KEYS[input.cadence === 'weekly' ? 'weekly' : 'daily'];
  const accountCount = input.partnerSummaries.length;
  const ownerLabel = (summary: (typeof input.partnerSummaries)[number]) =>
    summary.ownerName?.trim() || summary.ownerEmail;
  const summaryTarget =
    accountCount === 1
      ? ownerLabel(input.partnerSummaries[0]!)
      : t('api.email.digest_accounts', { count: accountCount });
  const missingLogHeading = t(keys.missingHeading);
  const missingLogLine = (log: { deviceName: string; days: string[] }) =>
    log.days.length > 0
      ? t('api.email.digest_missing_days', { device: log.deviceName, days: log.days.join(', ') })
      : t('api.email.digest_missing_yesterday', { device: log.deviceName });
  const partnerSections = input.partnerSummaries.flatMap((summary) => {
    const owner = ownerLabel(summary);
    return [
      '',
      owner,
      t('api.email.digest_text_screenshots', { count: summary.approxScreenshotCount }),
      t('api.email.digest_text_high', { count: summary.tamperCounts.critical }),
      t('api.email.digest_text_medium', { count: summary.tamperCounts.warning }),
      ...(summary.missingLogs.length > 0
        ? [missingLogHeading, ...summary.missingLogs.map((log) => `- ${missingLogLine(log)}`)]
        : []),
      t('api.email.digest_text_read', { owner, url: summary.reportUrl }),
    ];
  });
  // One person: a single call to action. Several: each section links its own report.
  const singleSummary = accountCount === 1 ? input.partnerSummaries[0] : undefined;
  const lines = [
    t(keys.summary, { target: summaryTarget }),
    ...partnerSections,
    '',
    t('api.email.digest_note'),
  ];
  const personBlock = (summary: (typeof input.partnerSummaries)[number], index: number) => {
    const owner = ownerLabel(summary);
    return `<div style="${inlineStyle({
      margin: '0 0 16px 0',
      padding: index === 0 ? '0' : '16px 0 0 0',
      'border-top': index === 0 ? 'none' : `1px solid ${EMAIL_COLORS.border}`,
    })}">
      <p style="${inlineStyle({
        margin: '0 0 10px 0',
        color: EMAIL_COLORS.text,
        'font-size': '16px',
        'font-weight': '600',
      })}">${escapeHtml(owner)}</p>
      ${personStats(summary)}
      ${actionButton(summary.reportUrl, t('api.email.digest_button_read', { owner }), { compact: true })}
    </div>`;
  };
  const personStats = (summary: (typeof input.partnerSummaries)[number]) =>
    statRow([
      { value: summary.approxScreenshotCount, label: t('api.email.digest_stat_screenshots') },
      {
        value: summary.tamperCounts.critical,
        label: t('api.email.digest_stat_high'),
        tone: 'danger',
      },
      {
        value: summary.tamperCounts.warning,
        label: t('api.email.digest_stat_medium'),
        tone: 'warning',
      },
    ]) +
    (summary.missingLogs.length > 0
      ? missingLogsCallout(
          missingLogHeading,
          summary.missingLogs.map((log) => ({
            name: log.deviceName,
            detail: log.days.length > 0 ? log.days.join(', ') : undefined,
          })),
        )
      : '');
  // One person's numbers sit directly under the intro. Several people each get a section.
  // Counts are never summed across people.
  const bodySections = singleSummary
    ? [personStats(singleSummary)]
    : [input.partnerSummaries.map(personBlock).join('')];
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t(keys.headline),
    textLines: lines,
    htmlSections: [
      paragraph(t(keys.intro, { target: summaryTarget })),
      ...bodySections,
      paragraph(t('api.email.digest_note')),
      ...(singleSummary
        ? [
            actionButton(
              singleSummary.reportUrl,
              t('api.email.digest_button_read', { owner: ownerLabel(singleSummary) }),
            ),
          ]
        : []),
    ],
  });
  return {
    subject: t(keys.subject, { target: inSubject(summaryTarget) }),
    text: footer.text,
    html: footer.html,
  };
}

// Internal-only notification (not sent to an app user), so this deliberately
// skips renderEmailDocument's branded card/footer and just outputs plain text
// wrapped in <pre> — there is no reader here to design for.
export function renderBugReportTemplate(input: {
  message: string;
  contactEmail?: string | null;
  reporter?: string | null;
  platform?: string | null;
  appVersion?: string | null;
  platformDetails?: string | null;
  page?: string | null;
  hasLogAttachment?: boolean;
}) {
  const details: string[] = [];
  if (input.reporter)
    details.push(t('api.email.bug_report_reporter', { reporter: input.reporter }));
  if (input.contactEmail)
    details.push(t('api.email.bug_report_contact', { email: input.contactEmail }));
  if (input.platform)
    details.push(t('api.email.bug_report_platform', { platform: input.platform }));
  if (input.appVersion)
    details.push(t('api.email.bug_report_app_version', { version: input.appVersion }));
  if (input.platformDetails)
    details.push(t('api.email.bug_report_platform_details', { details: input.platformDetails }));
  if (input.page) details.push(t('api.email.bug_report_page', { page: input.page }));
  if (input.hasLogAttachment) details.push(t('api.email.bug_report_attached'));
  const text = [...details, '', input.message].join('\n');
  // SES rejects subjects with line breaks or other control characters, so the
  // summary collapses each run of them to one space and counts whole code points.
  const summary = Array.from(input.message.replace(/[\s\p{Cc}]+/gu, ' ').trim())
    .slice(0, 80)
    .join('');
  return {
    subject: t('api.email.bug_report_subject', { summary }),
    text,
    html: `<pre>${escapeHtml(text)}</pre>`,
  };
}

// Sent to the reporter. The address may be an unverified contact_email typed
// into an anonymous form, so this deliberately echoes none of the report's
// text (API-042); otherwise the endpoint would relay arbitrary content.
export function renderBugReportConfirmationTemplate(input: { appName: string; appUrl: string }) {
  const appName = normalizeAppName(input.appName);
  const greeting = t('api.email.common.greeting');
  const received = t('api.email.bug_confirm_received');
  const addMore = t('api.email.bug_confirm_add_more');
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.bug_confirm_headline'),
    textLines: [greeting, '', received, '', addMore],
    htmlSections: [paragraph(greeting), paragraph(received), paragraph(addMore)],
  });
  return {
    subject: t('api.email.bug_confirm_subject'),
    text: footer.text,
    html: footer.html,
  };
}

// Sent to an address typed into the landing site's newsletter form (API-058).
export function renderNewsletterConfirmationTemplate(input: {
  appName: string;
  appUrl: string;
  confirmUrl: string;
}) {
  const appName = normalizeAppName(input.appName);
  const asked = t('api.email.newsletter_asked', { app: appName });
  const confirmLine = t('api.email.newsletter_confirm_line', { url: input.confirmUrl });
  const ignore = t('api.email.newsletter_ignore');
  const footer = withFooter({
    appName,
    appUrl: input.appUrl,
    headline: t('api.email.newsletter_headline'),
    textLines: [asked, '', confirmLine, '', ignore],
    htmlSections: [
      paragraph(asked),
      actionButton(input.confirmUrl, t('api.email.newsletter_confirm_button')),
      paragraph(ignore),
    ],
  });

  return {
    subject: t('api.email.newsletter_subject', { app: appName }),
    text: footer.text,
    html: footer.html,
  };
}
