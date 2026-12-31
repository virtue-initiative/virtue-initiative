import { findUserById } from './db';
import { sendEmail } from './email';
import { emailPartners } from './partner-emails';
import { Env } from '../types/bindings';

type Recipient = {
  recipientName: string | null;
  // Set for a watcher, who is told whose device it is.
  forPartner?: true;
  ownerName?: string | null;
  ownerEmail?: string;
};

/**
 * Sends one email about a device to its owner, then the same email worded for each of the
 * owner's accepted watchers who get email. `render` builds the email for one recipient.
 * `owner` is the device owner's user, passed in when the caller already has it.
 */
export async function sendDeviceEmails(
  env: Env,
  device: { id: string; owner: string; name: string },
  owner: Awaited<ReturnType<typeof findUserById>>,
  kind: 'device_signed_back_in' | 'device_logout' | 'device_deleted',
  render: (recipient: Recipient) => { subject: string; text: string; html: string },
) {
  if (owner) {
    const email = render({ recipientName: owner.name });
    await sendEmail({
      env,
      db: env.DB,
      kind,
      recipient: owner.email,
      allowUnverified: true,
      subject: email.subject,
      text: email.text,
      html: email.html,
      related_user_id: owner.id,
      metadata: { deviceId: device.id, deviceName: device.name },
    });
  }

  await emailPartners(env, device.owner, (target) => ({
    ...render({
      recipientName: target.watcher_name,
      ownerName: owner?.name,
      ownerEmail: owner?.email,
      forPartner: true,
    }),
    kind,
    allowUnverified: true,
    related_user_id: device.owner,
    metadata: { deviceId: device.id, deviceName: device.name, forPartner: true },
  }));
}
