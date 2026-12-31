import { useState } from 'preact/hooks';
import { JSX } from 'preact';
import { Alert, Field, Input } from '@virtueinitiative/shared-web';
import { EyeIcon, EyeSlashIcon } from './icons';
import './password-field.css';
import { t, tx } from '../generated/text';

type PasswordFieldProps = Omit<JSX.IntrinsicElements['input'], 'type' | 'id' | 'size'> & {
  label: string;
  id: string;
  error?: string;
  helpText?: string;
};

export function PasswordField({ label, id, error, helpText, ...inputProps }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);

  return (
    <Field label={label} id={id} error={error} helpText={helpText}>
      <div class="password-field">
        <Input id={id} type={visible ? 'text' : 'password'} error={!!error} {...inputProps} />
        <button
          type="button"
          class="password-field-toggle"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? t('web.password_field.hide') : t('web.password_field.show')}
          aria-pressed={visible}
        >
          {visible ? <EyeSlashIcon /> : <EyeIcon />}
        </button>
      </div>
    </Field>
  );
}

export function PwnedPasswordWarning({
  count,
  class: className,
  linkClass,
}: {
  count: number | null;
  class?: string;
  linkClass?: string;
}) {
  if (!count) return null;
  return (
    <Alert variant="warning" class={className}>
      {tx(
        'web.password.breached',
        {
          hibp: (words) => (
            <a
              class={linkClass}
              href="https://haveibeenpwned.com/Passwords"
              target="_blank"
              rel="noreferrer"
            >
              {words}
            </a>
          ),
        },
        { breaches: count.toLocaleString() },
      )}
    </Alert>
  );
}
