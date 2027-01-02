import { t } from '../generated/text';

/** WEB-010: the message for a failure with no cause to name, with a code for support. */
export function genericError(code: string): string {
  return `${t('web.error.generic')} ${t('web.error.code', { code })}`;
}
